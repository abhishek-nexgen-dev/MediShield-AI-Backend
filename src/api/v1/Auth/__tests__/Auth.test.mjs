import { jest } from '@jest/globals';
import request from 'supertest';

const mockPoolQuery = jest.fn();
const mockClientQuery = jest.fn();
const mockClientRelease = jest.fn();
const mockEnsureAuthSchema = jest.fn(async () => {});
const mockSendMail = jest.fn(async () => ({ sent: true, messageId: '<reset-1@smtp.gmail.com>' }));

jest.unstable_mockModule('../../../../config/db.config.mjs', () => ({
  pool: {
    query: mockPoolQuery,
    connect: jest.fn(async () => ({
      query: mockClientQuery,
      release: mockClientRelease,
    })),
    on: jest.fn(),
    end: jest.fn(async () => {}),
  },
  query: mockPoolQuery,
  withTransaction: async (callback) => {
    const client = { query: mockClientQuery, release: mockClientRelease };
    await mockClientQuery('BEGIN');
    try {
      const res = await callback(client);
      await mockClientQuery('COMMIT');
      return res;
    } catch (err) {
      await mockClientQuery('ROLLBACK');
      throw err;
    }
  },
  checkDbHealth: jest.fn(async () => ({ status: 'up', latencyMs: 1 })),
  closeDbPool: jest.fn(async () => {}),
  default: { query: mockPoolQuery },
}));

jest.unstable_mockModule('../Auth.model.mjs', () => ({
  ensureAuthSchema: mockEnsureAuthSchema,
  default: mockEnsureAuthSchema,
}));

jest.unstable_mockModule('../../Email/Email.service.mjs', () => ({
  sendMail: mockSendMail,
  default: mockSendMail,
}));

const { createApp } = await import('../../../../index.mjs');
const { hashPassword } = await import('../../../../utils/password.mjs');
const { signAccessToken, signRefreshToken } = await import('../../../../utils/jwt.utils.mjs');

const app = createApp();

const USER_ID = '22222222-2222-4222-8222-222222222222';
const HOSPITAL_ID = '11111111-1111-4111-8111-111111111111';
const MEMBERSHIP_ID = '44444444-4444-4444-8444-444444444444';
const OTHER_HOSPITAL_ID = '55555555-5555-4555-8555-555555555555';
const OTHER_MEMBERSHIP_ID = '66666666-6666-4666-8666-666666666666';
const SESSION_ID = '77777777-7777-4777-8777-777777777777';

const staffContext = {
  sub: USER_ID,
  email: 'doctor@apexcare.local',
  role: 'DOCTOR',
  contextType: 'STAFF',
  hospitalId: HOSPITAL_ID,
  membershipId: MEMBERSHIP_ID,
  accessVersion: 1,
  sid: SESSION_ID,
  sessionVersion: 1,
};

const staffMembership = {
  membership_id: MEMBERSHIP_ID,
  membership_access_version: 1,
  hospital_id: HOSPITAL_ID,
  hospital_code: 'APEX',
  hospital_name: 'Apex',
  hospital_access_version: 1,
  role_code: 'DOCTOR',
};
const nextMembership = {
  ...staffMembership,
  membership_id: OTHER_MEMBERSHIP_ID,
  hospital_id: OTHER_HOSPITAL_ID,
  role_code: 'NURSE',
};

describe('Auth API — Universal Login & Forgot/Reset Password (All Roles)', () => {
  let validHash;

  beforeAll(async () => {
    validHash = await hashPassword('StrongPassword!123');
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('POST /api/v1/auth/login', () => {
    it('logs in PLATFORM_ADMIN and returns access/refresh tokens', async () => {
      mockPoolQuery.mockImplementation(async (sql) => {
        const text = String(sql);
        if (text.includes('FROM users')) {
          return {
            rowCount: 1,
            rows: [
              {
                id: USER_ID,
                email: 'superadmin@medishield.local',
                display_name: 'Super Admin',
                password_hash: validHash,
                status: 'ACTIVE',
                access_version: 1,
              },
            ],
          };
        }
        if (text.includes('FROM platform_role_assignments')) {
          return { rowCount: 1, rows: [{ role_code: 'PLATFORM_ADMIN' }] };
        }
        return { rowCount: 0, rows: [] };
      });
      mockClientQuery.mockResolvedValue({ rowCount: 1, rows: [] });

      const res = await request(app).post('/api/v1/auth/login').send({
        email: 'superadmin@medishield.local',
        password: 'StrongPassword!123',
      });

      expect(res.status).toBe(200);
      expect(res.body.data.accessToken).toBeTruthy();
      expect(res.body.data.refreshToken).toBeTruthy();
      expect(res.body.data.context.contextType).toBe('PLATFORM');
      expect(res.body.data.context.role).toBe('PLATFORM_ADMIN');
    });

    it('logs in hospital staff (e.g. DOCTOR / HOSPITAL_ADMIN) with hospital context', async () => {
      mockPoolQuery.mockImplementation(async (sql) => {
        const text = String(sql);
        if (text.includes('FROM users')) {
          return {
            rowCount: 1,
            rows: [
              {
                id: USER_ID,
                email: 'doctor@apexcare.local',
                display_name: 'Dr. Arjun',
                password_hash: validHash,
                status: 'ACTIVE',
                access_version: 1,
              },
            ],
          };
        }
        if (text.includes('FROM platform_role_assignments')) {
          return { rowCount: 0, rows: [] };
        }
        if (text.includes('FROM memberships')) {
          return {
            rowCount: 1,
            rows: [
              {
                membership_id: MEMBERSHIP_ID,
                membership_access_version: 1,
                hospital_id: HOSPITAL_ID,
                hospital_code: 'HOSP-4F9A1C',
                hospital_name: 'Apex Care Hospital',
                hospital_access_version: 1,
                role_code: 'DOCTOR',
              },
            ],
          };
        }
        return { rowCount: 0, rows: [] };
      });
      mockClientQuery.mockResolvedValue({ rowCount: 1, rows: [] });

      const res = await request(app).post('/api/v1/auth/login').send({
        email: 'doctor@apexcare.local',
        password: 'StrongPassword!123',
      });

      expect(res.status).toBe(200);
      expect(res.body.data.context.contextType).toBe('STAFF');
      expect(res.body.data.context.role).toBe('DOCTOR');
      expect(res.body.data.context.hospitalId).toBe(HOSPITAL_ID);
    });

    it('returns 403 ACCOUNT_PENDING when user is not yet approved', async () => {
      mockPoolQuery.mockResolvedValueOnce({
        rowCount: 1,
        rows: [
          {
            id: USER_ID,
            email: 'pending@apexcare.local',
            password_hash: validHash,
            status: 'PENDING',
            access_version: 1,
          },
        ],
      });

      const res = await request(app).post('/api/v1/auth/login').send({
        email: 'pending@apexcare.local',
        password: 'StrongPassword!123',
      });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('ACCOUNT_PENDING');
    });

    it('returns 401 INVALID_CREDENTIALS on wrong password', async () => {
      mockPoolQuery.mockResolvedValueOnce({
        rowCount: 1,
        rows: [
          {
            id: USER_ID,
            email: 'doctor@apexcare.local',
            password_hash: validHash,
            status: 'ACTIVE',
            access_version: 1,
          },
        ],
      });

      const res = await request(app).post('/api/v1/auth/login').send({
        email: 'doctor@apexcare.local',
        password: 'WrongPassword!123',
      });

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
    });
  });

  describe('POST /api/v1/auth/refresh & /logout & GET /me', () => {
    it.each([
      { hospitalId: undefined, allowed: true, expected: HOSPITAL_ID },
      { hospitalId: OTHER_HOSPITAL_ID, allowed: true, expected: OTHER_HOSPITAL_ID },
      { hospitalId: OTHER_HOSPITAL_ID, allowed: false, expected: null },
    ])(
      'rotates only to an authorized hospital ($hospitalId, $allowed)',
      async ({ hospitalId, allowed, expected }) => {
        const refreshToken = signRefreshToken(staffContext);

        mockClientQuery.mockImplementation(async (sql, params) => {
          const text = String(sql);
          if (text.includes('FROM sessions')) {
            return {
              rowCount: 1,
              rows: [
                {
                  id: SESSION_ID,
                  user_id: USER_ID,
                  hospital_id: HOSPITAL_ID,
                  membership_id: MEMBERSHIP_ID,
                  context_type: 'STAFF',
                  token_family_id: 'fam-1',
                  user_access_version: 1,
                  hospital_access_version: 1,
                  membership_access_version: 1,
                  expires_at: new Date(Date.now() + 3600_000).toISOString(),
                  revoked_at: null,
                  version: 1,
                  email: 'doctor@apexcare.local',
                  display_name: 'Dr. Arjun',
                  status: 'ACTIVE',
                  access_version: 1,
                },
              ],
            };
          }
          if (text.includes('FROM memberships')) {
            if (params[1] === HOSPITAL_ID) return { rowCount: 1, rows: [staffMembership] };
            return allowed ? { rowCount: 1, rows: [nextMembership] } : { rowCount: 0, rows: [] };
          }
          return { rowCount: 1, rows: [] };
        });

        const res = await request(app)
          .post('/api/v1/auth/refresh')
          .send({ refreshToken, hospitalId });

        if (!expected) {
          expect(res.status).toBe(403);
          expect(
            mockClientQuery.mock.calls.some(([sql]) => String(sql).includes('UPDATE sessions'))
          ).toBe(false);
          expect(res.headers['set-cookie']).toBeUndefined();
          return;
        }
        expect(res.status).toBe(200);
        expect(res.body.data.refreshToken).not.toBe(refreshToken);
        const jwt = await import('../../../../utils/jwt.utils.mjs');
        expect(jwt.verifyAccessToken(res.body.data.accessToken)).toMatchObject({
          hospitalId: expected,
          role: hospitalId ? 'NURSE' : 'DOCTOR',
          sid: SESSION_ID,
          sessionVersion: 2,
        });
      }
    );

    it.each([true, false])('restores only an active staff session (active: %s)', async (active) => {
      mockPoolQuery.mockImplementation(async (sql) => {
        const text = String(sql);
        if (text.includes('FROM users')) {
          return { rowCount: 1, rows: [{ id: USER_ID, status: 'ACTIVE', access_version: 1 }] };
        }
        if (text.includes('FROM sessions')) {
          return active
            ? {
                rowCount: 1,
                rows: [{ hospitalId: HOSPITAL_ID, membershipId: MEMBERSHIP_ID, role: 'DOCTOR' }],
              }
            : { rowCount: 0, rows: [] };
        }
        return { rowCount: 1, rows: [staffMembership] };
      });
      const res = await request(app)
        .get('/api/v1/auth/me')
        .set('Cookie', `accessToken=${signAccessToken(staffContext)}`);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.status).toBe(active ? 200 : 401);
      if (active) {
        expect(res.body.data.context).toMatchObject({
          contextType: 'STAFF',
          hospitalId: HOSPITAL_ID,
          role: 'DOCTOR',
        });
        expect(res.body.data.platformRoles).toEqual([]);
      }
    });

    it('rejects cookie session changes from untrusted browser origins', async () => {
      const res = await request(app)
        .post('/api/v1/auth/refresh')
        .set('Origin', 'https://untrusted.example')
        .type('form')
        .send({ hospitalId: HOSPITAL_ID });
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('UNTRUSTED_ORIGIN');
      expect(mockClientQuery).not.toHaveBeenCalled();
    });

    it('logs out authenticated user on POST /api/v1/auth/logout', async () => {
      const accessToken = signAccessToken({
        sub: USER_ID,
        email: 'doctor@apexcare.local',
        accessVersion: 1,
      });

      mockPoolQuery.mockImplementation(async (sql) => {
        const text = String(sql);
        if (text.includes('FROM users')) {
          return {
            rowCount: 1,
            rows: [
              {
                id: USER_ID,
                email: 'doctor@apexcare.local',
                display_name: 'Dr. Arjun',
                status: 'ACTIVE',
                access_version: 1,
              },
            ],
          };
        }
        return { rowCount: 1, rows: [] };
      });

      const res = await request(app)
        .post('/api/v1/auth/logout')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({});

      expect(res.status).toBe(200);
      expect(res.body.data.loggedOut).toBe(true);
    });
  });

  describe('POST /api/v1/auth/password/forgot & /reset', () => {
    it('returns generic 200 acknowledgement without disclosing missing accounts', async () => {
      mockPoolQuery.mockResolvedValueOnce({ rowCount: 0, rows: [] });

      const res = await request(app)
        .post('/api/v1/auth/password/forgot')
        .send({ email: 'unknown@medishield.local' });

      expect(res.status).toBe(200);
      expect(res.body.data.message).toContain('If an account exists');
      expect(mockSendMail).not.toHaveBeenCalled();
    });

    it('creates reset token and sends email when user exists', async () => {
      mockPoolQuery.mockResolvedValueOnce({
        rowCount: 1,
        rows: [
          {
            id: USER_ID,
            email: 'doctor@apexcare.local',
            display_name: 'Dr. Arjun',
            status: 'ACTIVE',
          },
        ],
      });
      mockClientQuery.mockResolvedValue({ rowCount: 1, rows: [] });

      const res = await request(app)
        .post('/api/v1/auth/password/forgot')
        .send({ email: 'doctor@apexcare.local' });

      expect(res.status).toBe(200);
      expect(mockSendMail).toHaveBeenCalledTimes(1);
      expect(mockSendMail.mock.calls[0][0].to).toBe('doctor@apexcare.local');
    });

    it('returns 422 when confirmPassword does not match newPassword on reset', async () => {
      const res = await request(app)
        .post('/api/v1/auth/password/reset')
        .send({
          token: 'a'.repeat(32),
          newPassword: 'NewStrongPassword!123',
          confirmPassword: 'MismatchPassword!123',
        });

      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('returns 400 when reset token is expired or already consumed', async () => {
      mockClientQuery.mockImplementation(async (sql) => {
        const text = String(sql);
        if (text.includes('FROM password_reset_tokens')) {
          return {
            rowCount: 1,
            rows: [
              {
                id: 'prt-1',
                user_id: USER_ID,
                expires_at: new Date(Date.now() - 60_000).toISOString(),
                consumed_at: null,
                revoked_at: null,
                user_status: 'ACTIVE',
              },
            ],
          };
        }
        return { rowCount: 0, rows: [] };
      });

      const res = await request(app)
        .post('/api/v1/auth/password/reset')
        .send({
          token: 'a'.repeat(32),
          newPassword: 'NewStrongPassword!123',
          confirmPassword: 'NewStrongPassword!123',
        });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_OR_EXPIRED_TOKEN');
    });

    it('resets password with Argon2id, consumes token, and revokes sessions', async () => {
      mockClientQuery.mockImplementation(async (sql) => {
        const text = String(sql);
        if (text.includes('FROM password_reset_tokens')) {
          return {
            rowCount: 1,
            rows: [
              {
                id: 'prt-1',
                user_id: USER_ID,
                expires_at: new Date(Date.now() + 600_000).toISOString(),
                consumed_at: null,
                revoked_at: null,
                user_status: 'ACTIVE',
              },
            ],
          };
        }
        return { rowCount: 1, rows: [] };
      });

      const res = await request(app)
        .post('/api/v1/auth/password/reset')
        .send({
          token: 'a'.repeat(32),
          newPassword: 'NewStrongPassword!123',
          confirmPassword: 'NewStrongPassword!123',
        });

      expect(res.status).toBe(200);
      expect(res.body.data.message).toContain('reset successfully');
    });
  });
});
