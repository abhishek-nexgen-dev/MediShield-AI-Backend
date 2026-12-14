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
