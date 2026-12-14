import { createHash } from 'node:crypto';
import { jest } from '@jest/globals';
import request from 'supertest';

const resolveAuth = jest.fn();
const transactionQuery = jest.fn();
const withTransaction = jest.fn(async (action) => action({ query: transactionQuery }));
jest.unstable_mockModule('../../../../config/db.config.mjs', () => ({
  pool: { query: resolveAuth },
  query: resolveAuth,
  withTransaction,
  checkDbHealth: jest.fn(),
  closeDbPool: jest.fn(),
}));

process.env.WRISTBAND_TOKEN_KEY ||= 'synthetic-wristband-key-for-test-only';
const { createApp } = await import('../../../../index.mjs');
const { signAccessToken } = await import('../../../../utils/jwt.utils.mjs');
const app = createApp();
const hospitalId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const user = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const membership = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const key = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const payload = {
  patientId: '00000000-0000-4000-8000-000000000001',
  admissionDecisionId: '00000000-0000-4000-8000-000000000002',
  bedId: '00000000-0000-4000-8000-000000000003',
};

function bearer(role) {
  return `Bearer ${signAccessToken({
    sub: user,
    sid: '00000000-0000-4000-8000-000000000004',
    hospitalId,
    role,
    membershipId: membership,
    contextType: 'STAFF',
    accessVersion: 1,
    sessionVersion: 1,
  })}`;
}

function admit(body = payload, token = bearer('RECEPTIONIST')) {
  return request(app)
    .post('/api/v1/admissions')
    .set('Authorization', token)
    .set('Idempotency-Key', key)
    .send(body);
}

function fixture({ approved = true, occupied = false, readiness = 'READY', replay = false } = {}) {
  transactionQuery.mockImplementation(async (sql, args) => {
    if (sql.includes('original.bed_id')) {
      return {
        rows: replay
          ? [
              {
                id: args[1],
                patientId: payload.patientId,
                decision_id: payload.admissionDecisionId,
                bedId: payload.bedId,
              },
            ]
          : [],
      };
    }
    if (sql.includes('FOR UPDATE OF l, p')) return { rows: [{ status: 'ACTIVE' }] };
    if (sql.includes('encounter_type IN')) return { rows: [] };
    if (sql.includes('FROM admission_decisions d')) {
      return {
        rows: approved
          ? [
              {
                usable: true,
                ward_id: 'ward',
                queue_id: 'queue',
                doctor_id: 'doctor',
                department_id: 'department',
              },
            ]
          : [],
      };
    }
    if (sql.includes('SELECT readiness FROM beds')) return { rows: [{ readiness }] };
    if (sql.includes('SELECT 1 FROM bed_assignments')) return { rowCount: occupied ? 1 : 0 };
    if (sql.includes('INSERT INTO admissions AS a')) {
      return { rows: [{ id: args[0], patientId: payload.patientId, status: 'ACTIVE' }] };
    }
    return { rows: [] };
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  resolveAuth.mockImplementation(async (sql, params) => {
    if (sql.includes('FROM sessions'))
      return { rowCount: 1, rows: [{ hospitalId, role: params[5], membershipId: membership }] };
    return { rowCount: 1, rows: [{ id: user, status: 'ACTIVE', access_version: 1 }] };
  });
});

it('requires reception access and a UUID key before opening a transaction', async () => {
  const denied = await admit(payload, bearer('HOSPITAL_ADMIN'));
  const noKey = await request(app)
    .post('/api/v1/admissions')
    .set('Authorization', bearer('RECEPTIONIST'))
    .send(payload);
  expect(denied.status).toBe(403);
  expect(noKey.status).toBe(422);
  expect(withTransaction).not.toHaveBeenCalled();
});

it('creates the admission and bed assignment before consuming the decision', async () => {
  fixture();
  const res = await admit();
  expect(res.status).toBe(201);
  expect(res.body.data).toMatchObject({
    patientId: payload.patientId,
    hospitalId,
    bedId: payload.bedId,
    status: 'ACTIVE',
  });
  const queries = transactionQuery.mock.calls.map(([sql]) => sql);
  const insertBed = queries.findIndex((sql) => sql.includes('INSERT INTO bed_assignments'));
  expect(insertBed).toBeGreaterThan(
    queries.findIndex((sql) => sql.includes('INSERT INTO admissions AS a'))
  );
  expect(queries.findIndex((sql) => sql.includes('SET consumed_at'))).toBeGreaterThan(insertBed);
  expect(transactionQuery).toHaveBeenCalledWith(
    "SELECT set_config('medishield.hospital_id', $1, true)",
    [hospitalId]
  );
});

it.each([
  [{ approved: false }, 422, 'ADMISSION_AUTHORIZATION_REQUIRED'],
  [{ occupied: true }, 409, 'BED_OCCUPIED'],
  [{ readiness: 'CLEANING' }, 409, 'BED_UNAVAILABLE'],
])(
  'blocks invalid approvals and unavailable beds before any insert (%#)',
  async (state, status, code) => {
    fixture(state);
    const res = await admit();
    expect(res.status).toBe(status);
    expect(res.body.error.code).toBe(code);
    expect(
      transactionQuery.mock.calls.some(([sql]) => sql.includes('INSERT INTO admissions'))
    ).toBe(false);
  }
);

it('replays the same admission key and rejects a different bed on that key', async () => {
  fixture({ replay: true });
  expect((await admit()).status).toBe(200);
  const changed = await admit({ ...payload, bedId: '00000000-0000-4000-8000-000000000005' });
  expect(changed.status).toBe(409);
  expect(changed.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
  expect(transactionQuery.mock.calls.some(([sql]) => sql.includes('INSERT INTO admissions'))).toBe(
    false
  );
});

it('requires explicit patient confirmation and clinician role for the queue actions', async () => {
  const wardId = '00000000-0000-4000-8000-000000000006';
  const unconfirmed = await request(app)
    .post('/api/v1/reception/queue')
    .set('Authorization', bearer('RECEPTIONIST'))
    .send({ patientId: payload.patientId, wardId, identityConfirmed: false });
  const denied = await request(app)
    .post(`/api/v1/reception/queue/${payload.admissionDecisionId}/admission-decisions`)
    .set('Authorization', bearer('RECEPTIONIST'))
    .send({ wardId, expectedVersion: 1, decision: 'APPROVE_ADMISSION' });
  expect(unconfirmed.status).toBe(422);
  expect(denied.status).toBe(403);
  expect(withTransaction).not.toHaveBeenCalled();
});

describe('Admission wristbands', () => {
  const admissionId = '00000000-0000-4000-8000-000000000051';
  const path = `/api/v1/admissions/${admissionId}/wristbands`;
  const expiresAt = '2099-01-01T00:00:00.000Z';

  it('stores a digest and reprints the same code for the same admission', async () => {
    let band;
    transactionQuery.mockImplementation(async (sql, args) => {
      if (sql.includes('FOR UPDATE OF a FOR SHARE')) {
        return { rows: [{ status: 'ACTIVE', patientEligible: true }] };
      }
      if (sql.includes('FROM wristbands WHERE')) return { rows: band ? [band] : [] };
      if (sql.includes('INSERT INTO wristbands')) {
        band = { id: args[0], token_digest: args[3], expiresAt, expired: false };
        return { rows: [{ id: band.id, expiresAt }] };
      }
      return { rows: [] };
    });
    const issue = await request(app)
      .post(path)
      .set('Authorization', bearer('RECEPTIONIST'))
      .send({});
    expect(issue.status).toBe(201);
    expect(issue.body.data).toMatchObject({ hospitalId, admissionId, expiresAt });
    expect(issue.body.data.qrPayload).toMatch(/^ms:wristband:[A-Za-z0-9_-]{43}$/);
    expect(band.token_digest).toEqual(
      createHash('sha256').update(issue.body.data.qrPayload).digest()
    );
    const reprint = await request(app)
      .post(`${path}/reprint`)
      .set('Authorization', bearer('RECEPTIONIST'))
      .send({ wristbandId: band.id });
    expect(reprint.status).toBe(200);
    expect(reprint.body.data).toEqual(issue.body.data);
    expect(
      transactionQuery.mock.calls.filter(([sql]) => sql.includes('INSERT INTO wristbands'))
    ).toHaveLength(1);
  });

  it('checks the expected wristband before replacement and rejects an expired reprint', async () => {
    const saved = '11111111-1111-4111-8111-111111111111';
    transactionQuery.mockImplementation(async (sql) => {
      if (sql.includes('FOR UPDATE OF a FOR SHARE'))
        return { rows: [{ status: 'ACTIVE', patientEligible: true }] };
      if (sql.includes('FROM wristbands WHERE')) return { rows: [{ id: saved, expired: true }] };
      return { rows: [] };
    });
    const conflict = await request(app)
      .post(path)
      .set('Authorization', bearer('RECEPTIONIST'))
      .send({ replaceExisting: true, expectedWristbandId: admissionId });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe('WRISTBAND_CHANGED');
    const expired = await request(app)
      .post(`${path}/reprint`)
      .set('Authorization', bearer('RECEPTIONIST'))
      .send({ wristbandId: saved });
    expect(expired.status).toBe(410);
    expect(transactionQuery.mock.calls.some(([sql]) => sql.includes('UPDATE wristbands'))).toBe(
      false
    );
  });

  it('rejects invalid or unauthorized scans without reading wristband records', async () => {
    const fake = 'private input outside the wristband format';
    const invalid = await request(app)
      .post('/api/v1/wristbands/resolve')
      .set('Authorization', bearer('RECEPTIONIST'))
      .send({ qrPayload: fake });
    expect(invalid.status).toBe(422);
    expect(invalid.text).not.toContain(fake);
    const forbidden = await request(app)
      .post('/api/v1/wristbands/resolve')
      .set('Authorization', bearer('HOSPITAL_ADMIN'))
      .send({ qrPayload: `ms:wristband:${'A'.repeat(43)}` });
    expect(forbidden.status).toBe(403);
    expect(withTransaction).not.toHaveBeenCalled();
  });
});

describe('Admission lifecycle', () => {
  const admissionId = '00000000-0000-4000-8000-000000000051';
  const summaryId = '00000000-0000-4000-8000-000000000052';
  const wardId = '00000000-0000-4000-8000-000000000053';
  const path = '/api/v1/admissions/' + admissionId;
  const transfer = {
    targetWardId: wardId,
    targetBedId: payload.bedId,
    reason: 'Synthetic transfer',
    expectedVersion: 1,
  };

  it('denies discharge and summary release to reception and rejects an unassigned doctor', async () => {
    transactionQuery.mockImplementation(async (sql) => {
      if (sql.includes('FROM admissions a') && sql.includes('FOR UPDATE'))
        return { rows: [{ id: admissionId, status: 'ACTIVE', version: 1 }] };
      return { rows: [], rowCount: 0 };
    });
    const body = { summaryId, expectedVersion: 1 };
    const receptionist = await request(app)
      .post(path + '/discharge')
      .set('Authorization', bearer('RECEPTIONIST'))
      .set('Idempotency-Key', key)
      .send(body);
    expect(receptionist.status).toBe(403);
    const release = await request(app)
      .post('/api/v1/patients/' + payload.patientId + '/record-releases')
      .set('Authorization', bearer('RECEPTIONIST'))
      .send({
        sourceType: 'DISCHARGE_SUMMARY',
        sourceId: summaryId,
        sourceVersion: 1,
        audience: 'PATIENT',
        reason: 'Reviewed patient copy',
      });
    expect(release.status).toBe(403);
    expect(withTransaction).not.toHaveBeenCalled();
    const unassigned = await request(app)
      .post(path + '/discharge')
      .set('Authorization', bearer('DOCTOR'))
      .set('Idempotency-Key', key)
      .send(body);
    expect(unassigned.status).toBe(404);
    expect(transactionQuery.mock.calls.some(([sql]) => sql.includes('UPDATE admissions'))).toBe(
      false
    );
  });

  it('rejects stale transfer decisions before touching assignments or beds', async () => {
    transactionQuery.mockImplementation(async (sql) => ({
      rows: sql.includes('FROM admissions a')
        ? [{ id: admissionId, version: 2, status: 'ACTIVE' }]
        : [],
    }));
    const result = await request(app)
      .post(path + '/transfer')
      .set('Authorization', bearer('RECEPTIONIST'))
      .send(transfer);
    expect(result.status).toBe(409);
    expect(result.body.error.code).toBe('VERSION_CONFLICT');
    expect(transactionQuery.mock.calls.some(([sql]) => sql.includes('bed_assignments'))).toBe(
      false
    );
  });

  it('does not close bed, device, or wristband assignments while an unresolved dose remains', async () => {
    transactionQuery.mockImplementation(async (sql) => {
      if (sql.includes('FROM admissions a') && sql.includes('FOR UPDATE'))
        return { rows: [{ id: admissionId, version: 1, status: 'ACTIVE' }] };
      if (sql.includes('JOIN care_assignments')) return { rows: [], rowCount: 1 };
      if (sql.includes('FROM discharge_summaries'))
        return { rows: [{ id: summaryId, status: 'SIGNED' }] };
      if (sql.includes('FROM medication_dose_events')) return { rowCount: 1 };
      return { rows: [], rowCount: 0 };
    });
    const result = await request(app)
      .post(path + '/discharge')
      .set('Authorization', bearer('DOCTOR'))
      .set('Idempotency-Key', key)
      .send({ summaryId, expectedVersion: 1 });
    expect(result.status).toBe(409);
    expect(result.body.error.code).toBe('ACTIVE_DOSE_REVIEW_REQUIRED');
    expect(
      transactionQuery.mock.calls.some(([sql]) =>
        /UPDATE (bed_assignments|device_assignments|wristbands|admissions)/.test(sql)
      )
    ).toBe(false);
  });

  it('does not allow a ward worker to make an occupied bed ready', async () => {
    transactionQuery.mockImplementation(async (sql) => {
      if (sql.includes('FROM beds b JOIN wards'))
        return { rows: [{ readiness: 'CLEANING', version: 2 }] };
      if (sql.includes('FROM bed_assignments')) return { rowCount: 1 };
      return { rows: [], rowCount: 0 };
    });
    const result = await request(app)
      .post('/api/v1/beds/' + payload.bedId + '/readiness')
      .set('Authorization', bearer('WARD_STAFF'))
      .send({ status: 'READY', expectedVersion: 2, reason: 'Cleaning completed' });
    expect(result.status).toBe(409);
    expect(result.body.error.code).toBe('BED_OCCUPIED');
    expect(transactionQuery.mock.calls.some(([sql]) => sql.includes('UPDATE beds'))).toBe(false);
  });
});
