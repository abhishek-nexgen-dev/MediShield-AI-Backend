import { createHash } from 'node:crypto';
import { jest } from '@jest/globals';
import request from 'supertest';

const query = jest.fn();
const sql = jest.fn();
const withTransaction = jest.fn(async (callback) => callback({ query: sql }));
const sendMail = jest.fn(async () => ({ sent: true }));
jest.unstable_mockModule('../../../../config/db.config.mjs', () => ({
  pool: { query },
  query,
  withTransaction,
  checkDbHealth: jest.fn(),
  closeDbPool: jest.fn(),
}));
jest.unstable_mockModule('../../../../config/mail.config.mjs', () => ({ mailTransporter: {} }));
jest.unstable_mockModule('../../Email/Email.service.mjs', () => ({ sendMail, default: sendMail }));

const { createApp } = await import('../../../../index.mjs');
const { signAccessToken } = await import('../../../../utils/jwt.utils.mjs');
const app = createApp();
const base = '/api/v1/patient-portal';
const email = 'fictional-patient@example.test';
const userId = '11111111-1111-4111-8111-111111111111';
const hospitalId = '22222222-2222-4222-8222-222222222222';
const sessionId = '33333333-3333-4333-8333-333333333333';
const target = '44444444-4444-4444-8444-444444444444';

beforeEach(() => {
  jest.clearAllMocks();
  query.mockResolvedValue({ rows: [], rowCount: 0 });
  sql.mockResolvedValue({ rows: [], rowCount: 0 });
});

function accessToken(contextType = 'PATIENT') {
  return signAccessToken({
    sub: userId,
    contextType,
    role: contextType === 'PATIENT' ? 'PATIENT' : 'RECEPTIONIST',
    sid: sessionId,
    membershipId: sessionId,
    hospitalId,
    sessionVersion: 1,
    accessVersion: 1,
  });
}

it('sends a digest-backed challenge without creating a login or exposing the code in the response', async () => {
  sql.mockImplementation(async (statement) => {
    if (statement.includes('count(*)::int AS count')) return { rows: [{ count: 0 }] };
    if (statement.includes('AS registered')) return { rows: [{ registered: false, sent: 0 }] };
    return { rows: [], rowCount: 0 };
  });
  const response = await request(app)
    .post(base + '/accounts')
    .send({ email });
  expect(response.status).toBe(202);
  const [{ to, text }] = sendMail.mock.calls[0];
  const code = text.match(/[A-Za-z0-9_-]{43}/)[0];
  expect(to).toBe(email);
  expect(response.text).not.toContain(code);
  expect(
    sql.mock.calls.find(([statement]) => statement.includes('INSERT INTO auth_challenges'))[1]
  ).toEqual([createHash('sha256').update(code).digest(), email]);
  expect(sql.mock.calls.some(([statement]) => statement.includes('INSERT INTO users'))).toBe(false);
});

it('rejects cross-origin account mutations and does not verify an expired challenge', async () => {
  const crossOrigin = await request(app)
    .post(base + '/accounts')
    .set('Origin', 'https://untrusted.example.test')
    .send({ email });
  expect(crossOrigin.status).toBe(403);
  expect(withTransaction).not.toHaveBeenCalled();
  sql.mockImplementation(async (statement) => ({
    rows: statement.includes('count(*)::int AS count') ? [{ count: 0 }] : [],
  }));
  const expired = await request(app)
    .post(base + '/accounts/verify')
    .send({
      token: 'A'.repeat(43),
      password: 'ExamplePass!120',
      confirmPassword: 'ExamplePass!120',
    });
  expect(expired.status).toBe(410);
  expect(expired.body.error.code).toBe('CHALLENGE_EXPIRED');
  expect(sql.mock.calls.some(([statement]) => statement.includes('INSERT INTO users'))).toBe(false);
});

it('uses patient session cookies and scopes record reads to the signed-in user', async () => {
  const denied = await request(app)
    .get(base + '/links/' + target)
    .set('Authorization', 'Bearer ' + accessToken('STAFF'));
  expect(denied.status).toBe(401);
  query.mockResolvedValue({ rows: [{ id: userId, email }] });
  const foreign = await request(app)
    .get(base + '/links/' + target)
    .set('Cookie', 'patientAccessToken=' + accessToken());
  expect(foreign.status).toBe(404);
  expect(sql).toHaveBeenCalledWith("SELECT set_config('medishield.portal_user_id', $1, true)", [
    userId,
  ]);
  expect(sql).toHaveBeenCalledWith(expect.stringContaining('WHERE pl.user_id = $1'), [
    userId,
    target,
  ]);
});

it('requires the per-membership review permission before reading a local patient', async () => {
  query.mockImplementation(async (statement) => ({
    rowCount: 1,
    rows: statement.includes('FROM sessions')
      ? [{ hospitalId, membershipId: sessionId, role: 'RECEPTIONIST' }]
      : [{ id: userId, email, status: 'ACTIVE', access_version: 1 }],
  }));
  const denied = await request(app)
    .get('/api/v1/patients/' + target + '/portal-linking')
    .set('Authorization', 'Bearer ' + accessToken('STAFF'));
  expect(denied.status).toBe(403);
  expect(denied.body.error.code).toBe('PORTAL_REVIEW_DENIED');
  expect(
    sql.mock.calls.some(([statement]) => statement.includes('FROM hospital_patient_links'))
  ).toBe(false);
});
