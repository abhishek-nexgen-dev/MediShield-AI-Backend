import { jest } from '@jest/globals';
import request from 'supertest';

const poolQuery = jest.fn();
const transactionQuery = jest.fn();
const withTransaction = jest.fn(async (callback) => callback({ query: transactionQuery }));

jest.unstable_mockModule('../../../../config/db.config.mjs', () => ({
  pool: { query: poolQuery },
  query: poolQuery,
  withTransaction,
  checkDbHealth: jest.fn(),
  closeDbPool: jest.fn(),
}));

const { createApp } = await import('../../../../index.mjs');
const { signAccessToken } = await import('../../../../utils/jwt.utils.mjs');
const app = createApp();
const path = '/api/v1/patients';
const hospital = '10000000-0000-4000-8000-000000000001';
const otherHospital = '10000000-0000-4000-8000-000000000002';
const user = '20000000-0000-4000-8000-000000000001';
const membership = '30000000-0000-4000-8000-000000000001';
const patient = {
  id: '40000000-0000-4000-8000-000000000001',
  mrn: 'MRN-DEMO-A1',
  displayName: 'Synthetic Patient A',
  identityStatus: 'PROVISIONAL',
};

function staff(role = 'RECEPTIONIST') {
  poolQuery.mockImplementation(async (sql) => {
    if (String(sql).includes('FROM sessions')) {
      return { rowCount: 1, rows: [{ hospitalId: hospital, membershipId: membership, role }] };
    }
    return { rowCount: 1, rows: [{ id: user, status: 'ACTIVE', access_version: 1 }] };
  });
  return `Bearer ${signAccessToken({
    sub: user,
    sid: '50000000-0000-4000-8000-000000000001',
    hospitalId: hospital,
    membershipId: membership,
    role,
    contextType: 'STAFF',
    accessVersion: 1,
    sessionVersion: 1,
  })}`;
}

function setupRows(rows, total = 0) {
  transactionQuery.mockImplementation(async (sql) => {
    const query = String(sql);
    if (query.includes('SELECT count(*)')) return { rows: [{ total }] };
    if (query.includes('FROM hospital_patient_links')) return { rows };
    return { rows: [] };
  });
}

beforeEach(() => jest.clearAllMocks());

describe('Reception patient endpoints', () => {
  it.each([
    ['MRN', 'mrn-demo-a1', 'lower(l.mrn) = lower($2)'],
    ['PATIENT_ID', patient.id, 'l.id = $2'],
  ])(
    'returns a candidate for an exact %s and audits without storing the search value',
    async (identifierType, identifier, filter) => {
      setupRows([patient]);
      const response = await request(app)
        .post(`${path}/lookup`)
        .set('Authorization', staff())
        .set('X-Hospital-Context', hospital)
        .set('X-Request-Id', identifier)
        .send({ identifierType, identifier, hospitalId: otherHospital });

      expect(response.status).toBe(200);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.body.data).toEqual({
        hospitalId: hospital,
        matchStatus: 'CANDIDATE',
        candidates: [patient],
      });
      expect(transactionQuery).toHaveBeenCalledWith(
        "SELECT set_config('medishield.hospital_id', $1, true)",
        [hospital]
      );
      expect(transactionQuery).toHaveBeenCalledWith(expect.stringContaining(filter), [
        hospital,
        identifier,
      ]);
      const insert = transactionQuery.mock.calls.find(([sql]) =>
        sql.includes('INSERT INTO audit_events')
      );
      expect(insert[1]).toEqual([
        hospital,
        user,
        membership,
        'PATIENT_LOOKUP',
        patient.id,
        null,
        'CANDIDATE',
      ]);
    }
  );

  it.each([
    [[], 'NO_MATCH'],
    [[patient, { ...patient, id: '40000000-0000-4000-8000-000000000002' }], 'AMBIGUOUS'],
  ])(
    'returns no details when the lookup does not identify one record (%#)',
    async (rows, matchStatus) => {
      setupRows(rows);
      const response = await request(app)
        .post(`${path}/lookup`)
        .set('Authorization', staff())
        .send({ identifierType: 'MRN', identifier: patient.mrn });
      expect(response.status).toBe(200);
      expect(response.body.data).toEqual({ hospitalId: hospital, matchStatus, candidates: [] });
      expect(transactionQuery).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO audit_events'),
        [hospital, user, membership, 'PATIENT_LOOKUP', null, expect.any(String), matchStatus]
      );
    }
  );

  it('returns reception demographics and audits access to the hospital link', async () => {
    const details = {
      ...patient,
      dateOfBirth: '1980-01-01',
      birthDateEstimated: false,
      patientStatus: 'ACTIVE',
      phone: null,
      email: null,
    };
    setupRows([details]);
    const response = await request(app).get(`${path}/${patient.id}`).set('Authorization', staff());

    expect(response.status).toBe(200);
    expect(response.body.data).toEqual({ hospitalId: hospital, ...details });
    expect(transactionQuery).toHaveBeenCalledWith(expect.stringContaining('l.hospital_id = $1'), [
      hospital,
      patient.id,
    ]);
    expect(transactionQuery).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO audit_events'),
      [hospital, user, membership, 'PATIENT_DETAIL_READ', patient.id, expect.any(String), 'FOUND']
    );
  });

  it('returns the same 404 for a hidden or missing record and audits no foreign ID', async () => {
    setupRows([]);
    const response = await request(app).get(`${path}/${patient.id}`).set('Authorization', staff());

    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('PATIENT_NOT_FOUND');
    expect(transactionQuery).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO audit_events'),
      [hospital, user, membership, 'PATIENT_DETAIL_READ', null, expect.any(String), 'NO_MATCH']
    );
  });

  it('requires cookie or bearer authentication and an active reception role', async () => {
    const guest = await request(app).get(`${path}/${patient.id}`);
    const doctor = await request(app)
      .get(`${path}/${patient.id}`)
      .set('Authorization', staff('DOCTOR'));

    expect(guest.status).toBe(401);
    expect(doctor.status).toBe(403);
    expect(withTransaction).not.toHaveBeenCalled();
  });

  it('rejects a stale screen after switching hospitals', async () => {
    const response = await request(app)
      .get(`${path}/${patient.id}`)
      .set('Authorization', staff())
      .set('X-Hospital-Context', otherHospital);
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('HOSPITAL_CONTEXT_CHANGED');
    expect(withTransaction).not.toHaveBeenCalled();
  });

  it('validates input without touching patient data', async () => {
    const token = staff();
    const badSearch = await request(app)
      .post(`${path}/lookup`)
      .set('Authorization', token)
      .send({ identifierType: 'PATIENT_ID', identifier: 'no-id' });
    const badDetails = await request(app).get(`${path}/no-id`).set('Authorization', token);
    const form = await request(app)
      .post(`${path}/lookup`)
      .set('Authorization', token)
      .type('form')
      .send({ identifierType: 'MRN', identifier: 'DEMO' });

    expect(badSearch.status).toBe(422);
    expect(badDetails.status).toBe(422);
    expect(form.status).toBe(415);
    expect(withTransaction).not.toHaveBeenCalled();
  });

  it('rejects reads above the rate limit before selecting patient records', async () => {
    setupRows([], 60);
    const response = await request(app).get(`${path}/${patient.id}`).set('Authorization', staff());

    expect(response.status).toBe(429);
    expect(response.body.error).toMatchObject({ code: 'RATE_LIMITED', retryable: true });
    expect(
      transactionQuery.mock.calls.some(([sql]) => sql.includes('hospital_patient_links'))
    ).toBe(false);
  });
});

describe('POST /api/v1/patients', () => {
  const key = '88888888-8888-4888-8888-888888888888';
  const profile = {
    givenName: 'Synthetic Registration',
    familyName: 'Example',
    dateOfBirth: '1988-03-15',
  };
  const persistedProfile = {
    ...profile,
    birthDateEstimated: false,
    sexAtBirth: null,
    phone: null,
    email: null,
  };

  function createRequest(role) {
    return request(app)
      .post(path)
      .set('Authorization', staff(role))
      .set('Idempotency-Key', key)
      .set('X-Hospital-Context', hospital);
  }

  function mockRegistration({ prior, candidates = [], mrnCollision = false } = {}) {
    let firstLink = true;
    transactionQuery.mockImplementation(async (sql, args) => {
      const query = String(sql);
      if (query.includes('SELECT count(*)')) return { rows: [{ total: 0 }] };
      if (query.includes('AS profile')) return { rows: prior ? [{ id: args[1], ...prior }] : [] };
      if (query.includes('ORDER BY l.id LIMIT 6')) return { rows: candidates };
      if (query.includes('INSERT INTO patients (')) return { rows: [{ id: 'global-patient' }] };
      if (query.includes('INSERT INTO hospital_patient_links')) {
        if (mrnCollision && firstLink) {
          firstLink = false;
          return { rows: [] };
        }
        return {
          rows: [{ id: args[0], mrn: args[3], identityStatus: 'PROVISIONAL', version: 1 }],
        };
      }
      return { rows: [] };
    });
  }

  it('returns a local patient ID and retries an MRN collision within the registration', async () => {
    mockRegistration({ mrnCollision: true });
    const response = await createRequest().send(profile);
    expect(response.status).toBe(201);
    expect(response.body.data).toEqual({
      hospitalId: hospital,
      id: expect.stringMatching(/^[a-f0-9]{8}-[a-f0-9]{4}-8/),
      mrn: expect.stringMatching(/^MRN-[0-9A-F]{16}$/),
      identityStatus: 'PROVISIONAL',
      version: 1,
    });
    const linkWrites = transactionQuery.mock.calls.filter(([sql]) =>
      sql.includes('INSERT INTO hospital_patient_links')
    );
    expect(linkWrites).toHaveLength(2);
    expect(linkWrites[0][1][3]).not.toBe(linkWrites[1][1][3]);
    expect(linkWrites[1][1].slice(0, 3)).toEqual([
      response.body.data.id,
      hospital,
      'global-patient',
    ]);
  });

  it('returns a possible duplicate for review without writing either patient row', async () => {
    mockRegistration({ candidates: [{ ...patient, dateOfBirth: profile.dateOfBirth }] });
    const response = await createRequest().send(profile);
    expect(response.status).toBe(409);
    expect(response.body.error).toMatchObject({
      code: 'POSSIBLE_DUPLICATE',
      details: { candidates: [{ id: patient.id }], moreCandidates: false },
    });
    expect(
      transactionQuery.mock.calls.some(([sql]) =>
        /INSERT INTO (patients|hospital_patient_links)/.test(sql)
      )
    ).toBe(false);
    expect(transactionQuery).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO audit_events'),
      [hospital, user, membership, 'PATIENT_CREATE', null, expect.any(String), 'POSSIBLE_DUPLICATE']
    );
  });

  it('replays the same key and profile and rejects changed demographics for that key', async () => {
    mockRegistration({
      prior: {
        registeredBy: user,
        visible: true,
        profile: persistedProfile,
        mrn: patient.mrn,
        identityStatus: 'PROVISIONAL',
        version: 1,
      },
    });
    const replay = await createRequest().send(profile);
    const changed = await createRequest().send({ ...profile, phone: '+12025550110' });
    expect(replay.status).toBe(200);
    expect(replay.body.data).toMatchObject({ hospitalId: hospital, mrn: patient.mrn, version: 1 });
    expect(changed.status).toBe(409);
    expect(changed.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    expect(transactionQuery.mock.calls.some(([sql]) => sql.includes('INSERT INTO patients'))).toBe(
      false
    );
  });

  it.each([
    { dateOfBirth: '2024-02-30' },
    { dateOfBirth: '9999-01-01' },
    { dateOfBirth: null },
    { dateOfBirth: undefined, birthDateEstimated: true },
    { phone: '12345' },
  ])(
    'rejects invalid demographics before touching patient data ($dateOfBirth, $phone)',
    async (changes) => {
      const response = await createRequest().send({ ...profile, ...changes });
      expect(response.status).toBe(422);
      expect(withTransaction).not.toHaveBeenCalled();
    }
  );

  it('requires a registration key, a current hospital context, and reception access', async () => {
    const noKey = await request(app).post(path).set('Authorization', staff()).send(profile);
    const moved = await createRequest().set('X-Hospital-Context', otherHospital).send(profile);
    const doctor = await createRequest('DOCTOR').send(profile);
    expect(noKey.status).toBe(422);
    expect(noKey.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect(moved.status).toBe(409);
    expect(doctor.status).toBe(403);
    expect(withTransaction).not.toHaveBeenCalled();
  });
});
