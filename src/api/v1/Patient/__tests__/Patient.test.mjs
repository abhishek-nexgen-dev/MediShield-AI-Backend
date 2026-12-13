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
