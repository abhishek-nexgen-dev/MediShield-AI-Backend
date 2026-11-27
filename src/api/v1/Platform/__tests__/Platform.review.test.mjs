import { jest } from '@jest/globals';
import request from 'supertest';

const mockPoolQuery = jest.fn();
const mockClientQuery = jest.fn();
const mockClientRelease = jest.fn();
const mockEnsureHospitalSchema = jest.fn(async () => {});
const mockSendMail = jest.fn(async () => ({ sent: true, messageId: '<msg-1@smtp.gmail.com>' }));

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

jest.unstable_mockModule('../../Hospital/Hospital.model.mjs', () => ({
  ensureHospitalSchema: mockEnsureHospitalSchema,
  default: mockEnsureHospitalSchema,
}));

jest.unstable_mockModule('../../Email/Email.service.mjs', () => ({
  sendMail: mockSendMail,
  default: mockSendMail,
}));

const { createApp } = await import('../../../../index.mjs');
const { signAccessToken } = await import('../../../../utils/jwt.utils.mjs');

const app = createApp();

const SUPER_ADMIN_ID = '99999999-9999-4999-8999-999999999999';
const APPLICANT_ID = '22222222-2222-4222-8222-222222222222';
const APP_ID = '33333333-3333-4333-8333-333333333333';
const HOSPITAL_ID = '11111111-1111-4111-8111-111111111111';

function makeSuperAdminToken() {
  return signAccessToken({
    sub: SUPER_ADMIN_ID,
    email: 'superadmin@medishield.local',
    role: 'PLATFORM_ADMIN',
    accessVersion: 1,
  });
}

function mockSuperAdminAuth() {
  mockPoolQuery.mockImplementation(async (sql) => {
    const text = String(sql);
    if (text.includes('FROM users')) {
      return {
        rowCount: 1,
        rows: [
          {
            id: SUPER_ADMIN_ID,
            email: 'superadmin@medishield.local',
            display_name: 'Super Admin',
            status: 'ACTIVE',
            access_version: 1,
          },
        ],
      };
    }
    if (text.includes('FROM platform_role_assignments')) {
      return { rowCount: 1, rows: [{ code: 'PLATFORM_ADMIN' }] };
    }
    return { rowCount: 0, rows: [] };
  });
}

describe('Platform Super Admin — Approve & Reject Hospital Applications', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('returns 401 when unauthenticated', async () => {
    const res = await request(app)
      .post(`/api/v1/platform/hospital-applications/${APP_ID}/review`)
      .send({ decision: 'APPROVED', reason: 'Verified', expectedVersion: 1 });

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('approves application, provisions hospital, activates user & HOSPITAL_ADMIN role, and sends email', async () => {
    mockSuperAdminAuth();
    mockClientQuery.mockImplementation(async (sql) => {
      const text = String(sql);
      if (text.includes('SELECT * FROM hospital_applications')) {
        return {
          rowCount: 1,
          rows: [
            {
              id: APP_ID,
              legal_name: 'Apex Care Hospital Pvt Ltd',
              display_name: 'Apex Care Hospital',
              contact_name: 'Dr. Priya',
              contact_email: 'admin@apexcare.local',
              requested_role: 'HOSPITAL_ADMIN',
              city: 'Pune',
              country_code: 'IN',
              timezone: 'Asia/Kolkata',
              status: 'SUBMITTED',
              version: 1,
              created_by: APPLICANT_ID,
            },
          ],
        };
      }
      if (text.includes('INSERT INTO hospitals')) {
        return {
          rowCount: 1,
          rows: [
            {
              id: HOSPITAL_ID,
              code: 'HOSP-AABBCC',
              legal_name: 'Apex Care Hospital Pvt Ltd',
              display_name: 'Apex Care Hospital',
              status: 'ACTIVE',
              version: 1,
            },
          ],
        };
      }
      if (text.includes('SELECT id FROM roles')) {
        return { rowCount: 1, rows: [{ id: 'role-hospital-admin' }] };
      }
      if (text.includes('INSERT INTO memberships')) {
        return {
          rowCount: 1,
          rows: [
            {
              id: 'mem-1',
              hospital_id: HOSPITAL_ID,
              user_id: APPLICANT_ID,
              status: 'ACTIVE',
            },
          ],
        };
      }
      if (text.includes('UPDATE hospital_applications')) {
        return {
          rowCount: 1,
          rows: [
            {
              id: APP_ID,
              legal_name: 'Apex Care Hospital Pvt Ltd',
              status: 'PROVISIONED',
              requested_role: 'HOSPITAL_ADMIN',
              version: 2,
            },
          ],
        };
      }
      return { rowCount: 1, rows: [] };
    });

    const res = await request(app)
      .post(`/api/v1/platform/hospital-applications/${APP_ID}/review`)
      .set('Authorization', `Bearer ${makeSuperAdminToken()}`)
      .send({
        decision: 'APPROVED',
        reason: 'All registration documents verified',
        expectedVersion: 1,
      });

    expect(res.status).toBe(200);
    expect(res.body.data.application.status).toBe('PROVISIONED');
    expect(res.body.data.hospital.code).toBe('HOSP-AABBCC');
    expect(res.body.data.membership.role).toBe('HOSPITAL_ADMIN');
    expect(res.body.data.emailNotification.sent).toBe(true);
    expect(mockSendMail).toHaveBeenCalledTimes(1);
    expect(mockSendMail.mock.calls[0][0].to).toBe('admin@apexcare.local');
    expect(mockSendMail.mock.calls[0][0].subject).toContain('approved');
  });

  it('rejects application and sends rejection email with reason', async () => {
    mockSuperAdminAuth();
    mockClientQuery.mockImplementation(async (sql) => {
      const text = String(sql);
      if (text.includes('SELECT * FROM hospital_applications')) {
        return {
          rowCount: 1,
          rows: [
            {
              id: APP_ID,
              legal_name: 'Apex Care Hospital Pvt Ltd',
              display_name: 'Apex Care Hospital',
              contact_name: 'Dr. Priya',
              contact_email: 'admin@apexcare.local',
              requested_role: 'HOSPITAL_ADMIN',
              status: 'SUBMITTED',
              version: 1,
              created_by: APPLICANT_ID,
            },
          ],
        };
      }
      if (text.includes('UPDATE hospital_applications')) {
        return {
          rowCount: 1,
          rows: [
            {
              id: APP_ID,
              legal_name: 'Apex Care Hospital Pvt Ltd',
              status: 'REJECTED',
              requested_role: 'HOSPITAL_ADMIN',
              version: 2,
            },
          ],
        };
      }
      return { rowCount: 1, rows: [] };
    });

    const res = await request(app)
      .post(`/api/v1/platform/hospital-applications/${APP_ID}/review`)
      .set('Authorization', `Bearer ${makeSuperAdminToken()}`)
      .send({
        decision: 'REJECTED',
        reason: 'Missing registration certificate',
        expectedVersion: 1,
      });

    expect(res.status).toBe(200);
    expect(res.body.data.application.status).toBe('REJECTED');
    expect(res.body.data.emailNotification.sent).toBe(true);
    expect(mockSendMail).toHaveBeenCalledTimes(1);
    expect(mockSendMail.mock.calls[0][0].html).toContain('Missing registration certificate');
  });
});
