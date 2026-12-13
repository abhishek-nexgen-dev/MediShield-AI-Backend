import { jest } from '@jest/globals';
import request from 'supertest';

const mockPoolQuery = jest.fn();
const mockClientQuery = jest.fn();
const mockClientRelease = jest.fn();
const mockEnsureHospitalSchema = jest.fn(async () => {});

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

jest.unstable_mockModule('../Hospital.model.mjs', () => ({
  ensureHospitalSchema: mockEnsureHospitalSchema,
  default: mockEnsureHospitalSchema,
}));

const { createApp } = await import('../../../../index.mjs');
const { signAccessToken } = await import('../../../../utils/jwt.utils.mjs');

const app = createApp();

const HOSPITAL_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const APP_ID = '33333333-3333-4333-8333-333333333333';

function makeHospitalAdminToken() {
  return signAccessToken({
    sub: USER_ID,
    email: 'admin@apexcare.local',
    accessVersion: 1,
  });
}

describe('Ward and bed inventory', () => {
  const wardId = '33333333-3333-4333-8333-333333333333';
  const ward = { id: wardId, name: 'Fictional ward', code: 'W-1' };

  function inventoryToken(role) {
    mockPoolQuery.mockImplementation(async (sql) =>
      String(sql).includes('FROM sessions')
        ? { rowCount: 1, rows: [{ hospitalId: HOSPITAL_ID, role }] }
        : { rowCount: 1, rows: [{ id: USER_ID, status: 'ACTIVE', access_version: 1 }] }
    );
    return signAccessToken({
      sub: USER_ID,
      role,
      contextType: 'STAFF',
      hospitalId: HOSPITAL_ID,
      membershipId: '44444444-4444-4444-8444-444444444444',
      sid: '55555555-5555-4555-8555-555555555555',
      accessVersion: 1,
      sessionVersion: 1,
    });
  }

  beforeEach(() => jest.clearAllMocks());

  it('lists ward occupancy with a bounded cursor and verified hospital scope', async () => {
    mockClientQuery.mockResolvedValue({
      rows: [{ ...ward, beds: { total: 2, occupied: 1, available: 1 } }, { id: 'next-ward' }],
    });
    const res = await request(app)
      .get('/api/v1/wards')
      .query({ limit: 1, hospitalId: APP_ID })
      .set('Authorization', `Bearer ${inventoryToken('HOSPITAL_ADMIN')}`);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.data).toEqual({
      hospitalId: HOSPITAL_ID,
      items: [{ ...ward, beds: { total: 2, occupied: 1, available: 1 } }],
      nextCursor: wardId,
    });
    expect(mockClientQuery).toHaveBeenCalledWith(
      "SELECT set_config('medishield.hospital_id', $1, true)",
      [HOSPITAL_ID]
    );
    expect(mockClientQuery).toHaveBeenCalledWith(expect.stringContaining('ward_page'), [
      HOSPITAL_ID,
      null,
      2,
    ]);
  });

  it('defaults the hospital-wide intake endpoint to available beds', async () => {
    mockClientQuery.mockResolvedValue({ rows: [{ ward: null, beds: [] }] });
    const res = await request(app)
      .get('/api/v1/beds/availability')
      .set('Authorization', `Bearer ${inventoryToken('RECEPTIONIST')}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ hospitalId: HOSPITAL_ID, items: [], nextCursor: null });
    expect(mockClientQuery).toHaveBeenCalledWith(expect.stringContaining('bed_page'), [
      HOSPITAL_ID,
      null,
      'AVAILABLE',
      null,
      null,
      21,
    ]);
  });

  it('filters by readiness independently of effective occupancy in a specific ward', async () => {
    const bed = { id: 'bed-id', readiness: 'OUT_OF_SERVICE', status: 'OCCUPIED' };
    mockClientQuery.mockResolvedValue({ rows: [{ ward, beds: [bed] }] });
    const res = await request(app)
      .get(`/api/v1/wards/${wardId}/beds`)
      .query({ readiness: 'OUT_OF_SERVICE' })
      .set('Authorization', `Bearer ${inventoryToken('RECEPTIONIST')}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      hospitalId: HOSPITAL_ID,
      ward,
      items: [bed],
      nextCursor: null,
    });
    expect(mockClientQuery).toHaveBeenCalledWith(expect.stringContaining('selected_ward'), [
      HOSPITAL_ID,
      wardId,
      null,
      'OUT_OF_SERVICE',
      null,
      21,
    ]);
  });

  it('does not disclose an inactive, missing, or out-of-scope ward', async () => {
    mockClientQuery.mockResolvedValue({ rows: [{ ward: null, beds: [] }] });
    const res = await request(app)
      .get(`/api/v1/wards/${wardId}/beds`)
      .set('Authorization', `Bearer ${inventoryToken('HOSPITAL_ADMIN')}`);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('WARD_NOT_FOUND');
  });

  it('rejects an unassigned role, stale hospital context, and invalid filters before reading beds', async () => {
    const denied = await request(app)
      .get('/api/v1/beds/availability')
      .set('Authorization', `Bearer ${inventoryToken('WARD_STAFF')}`);
    const authorized = `Bearer ${inventoryToken('RECEPTIONIST')}`;
    const switched = await request(app)
      .get('/api/v1/wards')
      .set('Authorization', authorized)
      .set('X-Hospital-Context', wardId);
    const invalid = await request(app)
      .get('/api/v1/beds/availability?status=INVALID')
      .set('Authorization', authorized);
    expect(denied.status).toBe(403);
    expect(switched.status).toBe(409);
    expect(invalid.status).toBe(422);
    expect(mockClientQuery).not.toHaveBeenCalled();
  });
});

describe('GET /api/v1/hospital-admin/dashboard', () => {
  function staffToken(role) {
    return signAccessToken({
      sub: USER_ID,
      role,
      contextType: 'STAFF',
      hospitalId: HOSPITAL_ID,
      membershipId: '44444444-4444-4444-8444-444444444444',
      sid: '55555555-5555-4555-8555-555555555555',
      accessVersion: 1,
      sessionVersion: 1,
    });
  }

  beforeEach(() => jest.clearAllMocks());

  it('sets the database tenant scope from the staff session and returns the counts', async () => {
    const totals = {
      beds: { total: 3, occupied: 1, available: 1, cleaning: 1, unavailable: 0 },
      activeAdmissions: 1,
      recentActivity: [],
    };
    mockPoolQuery.mockImplementation(async (sql) =>
      String(sql).includes('FROM sessions')
        ? { rowCount: 1, rows: [{ hospitalId: HOSPITAL_ID, role: 'HOSPITAL_ADMIN' }] }
        : { rowCount: 1, rows: [{ id: USER_ID, status: 'ACTIVE', access_version: 1 }] }
    );
    mockClientQuery.mockResolvedValue({ rowCount: 1, rows: [totals] });
    const res = await request(app)
      .get('/api/v1/hospital-admin/dashboard?hospitalId=33333333-3333-4333-8333-333333333333')
      .set('Authorization', `Bearer ${staffToken('HOSPITAL_ADMIN')}`);

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.data).toEqual({ hospitalId: HOSPITAL_ID, ...totals });
    expect(mockClientQuery).toHaveBeenNthCalledWith(
      2,
      "SELECT set_config('medishield.hospital_id', $1, true)",
      [HOSPITAL_ID]
    );
    expect(mockClientQuery).toHaveBeenNthCalledWith(3, expect.stringContaining('FROM admissions'), [
      HOSPITAL_ID,
    ]);
  });

  it('denies a staff role without dashboard permission before querying totals', async () => {
    mockPoolQuery.mockImplementation(async (sql) =>
      String(sql).includes('FROM sessions')
        ? { rowCount: 1, rows: [{ hospitalId: HOSPITAL_ID, role: 'NURSE' }] }
        : { rowCount: 1, rows: [{ id: USER_ID, status: 'ACTIVE', access_version: 1 }] }
    );
    const res = await request(app)
      .get('/api/v1/hospital-admin/dashboard')
      .set('Authorization', `Bearer ${staffToken('NURSE')}`);

    expect(res.status).toBe(403);
    expect(mockClientQuery).not.toHaveBeenCalled();
  });
});

function mockAuthQueries({ hasHospitalAdminMembership = true, isPlatformAdmin = false } = {}) {
  mockPoolQuery.mockImplementation(async (sql) => {
    const text = String(sql);
    if (text.includes('FROM users')) {
      return {
        rowCount: 1,
        rows: [
          {
            id: USER_ID,
            email: 'admin@apexcare.local',
            display_name: 'Dr. Priya',
            status: 'ACTIVE',
            access_version: 1,
          },
        ],
      };
    }
    if (text.includes('FROM platform_role_assignments')) {
      return isPlatformAdmin
        ? { rowCount: 1, rows: [{ code: 'PLATFORM_ADMIN' }] }
        : { rowCount: 0, rows: [] };
    }
    if (text.includes('FROM memberships')) {
      return hasHospitalAdminMembership
        ? { rowCount: 1, rows: [{ id: 'mem-1' }] }
        : { rowCount: 0, rows: [] };
    }
    if (text.includes('FROM hospitals')) {
      return {
        rowCount: 1,
        rows: [
          {
            id: HOSPITAL_ID,
            code: 'HOSP-4F9A1C',
            legal_name: 'Apex Care Hospital Pvt Ltd',
            display_name: 'Apex Care Hospital',
            status: 'ACTIVE',
            version: 1,
          },
        ],
      };
    }
    return { rowCount: 0, rows: [] };
  });
}

describe('Hospital API — Create, Get, Update Profile, Delete', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('GET /api/v1/hospitals (Public List)', () => {
    it('returns 200 without auth containing only id, display_name, city, state, status', async () => {
      mockPoolQuery.mockImplementation(async (sql) => {
        if (String(sql).includes('SELECT count(*)')) {
          return { rowCount: 1, rows: [{ total: 1 }] };
        }
        return {
          rowCount: 1,
          rows: [
            {
              id: HOSPITAL_ID,
              display_name: 'Apex Care Hospital',
              city: 'Pune',
              state: 'Maharashtra',
              status: 'ACTIVE',
            },
          ],
        };
      });

      const res = await request(app).get('/api/v1/hospitals');

      expect(res.status).toBe(200);
      expect(res.body.data.hospitals).toEqual([
        {
          id: HOSPITAL_ID,
          display_name: 'Apex Care Hospital',
          city: 'Pune',
          state: 'Maharashtra',
          status: 'ACTIVE',
        },
      ]);
      expect(res.body.data.limit).toBe(25);
      expect(res.body.data.offset).toBe(0);
    });
  });

  describe('POST /api/v1/hospitals/apply (Create)', () => {
    it('returns 422 when confirmPassword does not match password', async () => {
      const res = await request(app).post('/api/v1/hospitals/apply').send({
        legalName: 'Apex Care Hospital',
        contactName: 'Dr. Priya',
        contactEmail: 'admin@apexcare.local',
        password: 'StrongPassword!123',
        confirmPassword: 'DifferentPassword!123',
        city: 'Pune',
      });

      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('returns 409 when contactEmail already exists', async () => {
      mockClientQuery.mockImplementation(async (sql) => {
        const text = String(sql);
        if (text.includes('SELECT id, status FROM users')) {
          return { rowCount: 1, rows: [{ id: USER_ID, status: 'ACTIVE' }] };
        }
        return { rowCount: 0, rows: [] };
      });

      const res = await request(app).post('/api/v1/hospitals/apply').send({
        legalName: 'Apex Care Hospital',
        contactName: 'Dr. Priya',
        contactEmail: 'admin@apexcare.local',
        password: 'StrongPassword!123',
        confirmPassword: 'StrongPassword!123',
        city: 'Pune',
      });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('EMAIL_ALREADY_EXISTS');
    });

    it('creates pending user and application with automatic HOSPITAL_ADMIN role', async () => {
      mockClientQuery.mockImplementation(async (sql) => {
        const text = String(sql);
        if (text.includes('SELECT id, status FROM users')) {
          return { rowCount: 0, rows: [] };
        }
        if (text.includes('INSERT INTO users')) {
          return {
            rowCount: 1,
            rows: [
              {
                id: USER_ID,
                email: 'admin@apexcare.local',
                display_name: 'Dr. Priya',
                status: 'PENDING',
              },
            ],
          };
        }
        if (text.includes('INSERT INTO hospital_applications')) {
          return {
            rowCount: 1,
            rows: [
              {
                id: APP_ID,
                legal_name: 'Apex Care Hospital',
                display_name: 'Apex Care Hospital',
                contact_name: 'Dr. Priya',
                contact_email: 'admin@apexcare.local',
                requested_role: 'HOSPITAL_ADMIN',
                city: 'Pune',
                status: 'SUBMITTED',
                version: 1,
              },
            ],
          };
        }
        return { rowCount: 1, rows: [] };
      });

      const res = await request(app).post('/api/v1/hospitals/apply').send({
        legalName: 'Apex Care Hospital',
        contactName: 'Dr. Priya',
        contactEmail: 'admin@apexcare.local',
        password: 'StrongPassword!123',
        confirmPassword: 'StrongPassword!123',
        role: 'DOCTOR', // should be stripped & ignored
        city: 'Pune',
      });

      expect(res.status).toBe(201);
      expect(res.body.data.application.status).toBe('SUBMITTED');
      expect(res.body.data.application.requested_role).toBe('HOSPITAL_ADMIN');
      expect(res.body.data.applicant.status).toBe('PENDING');
      expect(res.body.data.applicant.requestedRole).toBe('HOSPITAL_ADMIN');
    });
  });

  describe('GET /api/v1/hospitals/:hospitalId (Read Profile)', () => {
    it('returns 401 without Authorization header', async () => {
      const res = await request(app).get(`/api/v1/hospitals/${HOSPITAL_ID}`);
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    });

    it('returns 403 when user is not HOSPITAL_ADMIN of the hospital', async () => {
      mockAuthQueries({ hasHospitalAdminMembership: false });

      const res = await request(app)
        .get(`/api/v1/hospitals/${HOSPITAL_ID}`)
        .set('Authorization', `Bearer ${makeHospitalAdminToken()}`);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('returns 200 with hospital profile for authorized HOSPITAL_ADMIN', async () => {
      mockAuthQueries({ hasHospitalAdminMembership: true });

      const res = await request(app)
        .get(`/api/v1/hospitals/${HOSPITAL_ID}`)
        .set('Authorization', `Bearer ${makeHospitalAdminToken()}`);

      expect(res.status).toBe(200);
      expect(res.body.data.id).toBe(HOSPITAL_ID);
      expect(res.body.data.code).toBe('HOSP-4F9A1C');
    });
  });

  describe('PATCH /api/v1/hospitals/:hospitalId (Update Profile)', () => {
    it('returns 422 when expectedVersion is missing', async () => {
      mockAuthQueries();

      const res = await request(app)
        .patch(`/api/v1/hospitals/${HOSPITAL_ID}`)
        .set('Authorization', `Bearer ${makeHospitalAdminToken()}`)
        .send({ displayName: 'New Name' });

      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('returns 409 on version conflict', async () => {
      mockAuthQueries();
      mockClientQuery.mockImplementation(async (sql) => {
        const text = String(sql);
        if (text.includes('FROM memberships')) {
          return { rowCount: 1, rows: [{ id: 'mem-1' }] };
        }
        if (text.includes('SELECT id, status, version FROM hospitals')) {
          return { rowCount: 1, rows: [{ id: HOSPITAL_ID, status: 'ACTIVE', version: 3 }] };
        }
        return { rowCount: 0, rows: [] };
      });

      const res = await request(app)
        .patch(`/api/v1/hospitals/${HOSPITAL_ID}`)
        .set('Authorization', `Bearer ${makeHospitalAdminToken()}`)
        .send({ displayName: 'Apex Updated', expectedVersion: 1 });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('VERSION_CONFLICT');
    });

    it('returns 200 and updated profile on valid request', async () => {
      mockAuthQueries();
      mockClientQuery.mockImplementation(async (sql) => {
        const text = String(sql);
        if (text.includes('FROM memberships')) {
          return { rowCount: 1, rows: [{ id: 'mem-1' }] };
        }
        if (text.includes('SELECT id, status, version FROM hospitals')) {
          return { rowCount: 1, rows: [{ id: HOSPITAL_ID, status: 'ACTIVE', version: 1 }] };
        }
        if (text.includes('UPDATE hospitals')) {
          return {
            rowCount: 1,
            rows: [
              {
                id: HOSPITAL_ID,
                code: 'HOSP-4F9A1C',
                display_name: 'Apex Care Updated',
                city: 'Mumbai',
                status: 'ACTIVE',
                version: 2,
              },
            ],
          };
        }
        return { rowCount: 1, rows: [] };
      });

      const res = await request(app)
        .patch(`/api/v1/hospitals/${HOSPITAL_ID}`)
        .set('Authorization', `Bearer ${makeHospitalAdminToken()}`)
        .send({ displayName: 'Apex Care Updated', city: 'Mumbai', expectedVersion: 1 });

      expect(res.status).toBe(200);
      expect(res.body.data.display_name).toBe('Apex Care Updated');
      expect(res.body.data.version).toBe(2);
    });
  });

  describe('DELETE /api/v1/hospitals/:hospitalId (Delete / Archive)', () => {
    it('returns 403 when non-Super-Admin (e.g. HOSPITAL_ADMIN) tries to delete hospital', async () => {
      mockAuthQueries({ isPlatformAdmin: false });

      const res = await request(app)
        .delete(`/api/v1/hospitals/${HOSPITAL_ID}`)
        .set('Authorization', `Bearer ${makeHospitalAdminToken()}`);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('returns 409 if hospital is already archived', async () => {
      mockAuthQueries({ isPlatformAdmin: true });
      mockClientQuery.mockImplementation(async (sql) => {
        const text = String(sql);
        if (text.includes('SELECT id, status, version FROM hospitals')) {
          return { rowCount: 1, rows: [{ id: HOSPITAL_ID, status: 'ARCHIVED', version: 2 }] };
        }
        return { rowCount: 0, rows: [] };
      });

      const res = await request(app)
        .delete(`/api/v1/hospitals/${HOSPITAL_ID}`)
        .set('Authorization', `Bearer ${makeHospitalAdminToken()}`)
        .send({ reason: 'Hospital closed permanently', expectedVersion: 2 });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('HOSPITAL_ALREADY_ARCHIVED');
    });

    it('archives hospital and returns 200 for Super Admin', async () => {
      mockAuthQueries({ isPlatformAdmin: true });
      mockClientQuery.mockImplementation(async (sql) => {
        const text = String(sql);
        if (text.includes('SELECT id, status, version FROM hospitals')) {
          return { rowCount: 1, rows: [{ id: HOSPITAL_ID, status: 'ACTIVE', version: 2 }] };
        }
        if (text.includes('UPDATE hospitals')) {
          return {
            rowCount: 1,
            rows: [
              {
                id: HOSPITAL_ID,
                code: 'HOSP-4F9A1C',
                display_name: 'Apex Care Hospital',
                status: 'ARCHIVED',
                access_version: '2',
                version: 3,
              },
            ],
          };
        }
        return { rowCount: 1, rows: [] };
      });

      const res = await request(app)
        .delete(`/api/v1/hospitals/${HOSPITAL_ID}`)
        .set('Authorization', `Bearer ${makeHospitalAdminToken()}`)
        .send({ reason: 'Hospital closed permanently', expectedVersion: 2 });

      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe('ARCHIVED');
      expect(res.body.data.version).toBe(3);
    });

    it('archives hospital when passed applicationId instead of hospitalId', async () => {
      mockAuthQueries({ isPlatformAdmin: true });
      mockClientQuery.mockImplementation(async (sql) => {
        const text = String(sql);
        if (text.includes('SELECT id, status, version FROM hospitals')) {
          return { rowCount: 1, rows: [{ id: HOSPITAL_ID, status: 'ACTIVE', version: 1 }] };
        }
        if (text.includes('UPDATE hospitals')) {
          return {
            rowCount: 1,
            rows: [
              {
                id: HOSPITAL_ID,
                code: 'HOSP-4F9A1C',
                display_name: 'Apex Care Hospital',
                status: 'ARCHIVED',
                access_version: '2',
                version: 2,
              },
            ],
          };
        }
        return { rowCount: 1, rows: [] };
      });

      const res = await request(app)
        .delete(`/api/v1/hospitals/${APP_ID}`)
        .set('Authorization', `Bearer ${makeHospitalAdminToken()}`);

      expect(res.status).toBe(200);
      expect(res.body.data.id).toBe(HOSPITAL_ID);
      expect(res.body.data.status).toBe('ARCHIVED');
    });
  });

  describe('Delete hospital application', () => {
    const path = `/api/v1/platform/hospital-applications/${APP_ID}`;
    const authorizedDelete = () => {
      mockAuthQueries({ isPlatformAdmin: true });
      return request(app).delete(path).set('Authorization', `Bearer ${makeHospitalAdminToken()}`);
    };

    it.each([path, `/api/v1/hospitals/applications/${APP_ID}`, `/api/v1/hospital/applications/${APP_ID}`])(
      'requires sign-in for %s',
      async (route) => {
        const res = await request(app).delete(route);
        expect(res.status).toBe(401);
        expect(mockClientQuery).not.toHaveBeenCalled();
      }
    );

    it('denies deletion to a hospital administrator', async () => {
      mockAuthQueries();
      const res = await request(app).delete(path).set('Authorization', `Bearer ${makeHospitalAdminToken()}`);
      expect(res.status).toBe(403);
      expect(mockClientQuery).not.toHaveBeenCalled();
    });

    it('returns 404 when application is not found', async () => {
      mockClientQuery.mockResolvedValue({ rowCount: 0, rows: [] });

      const res = await authorizedDelete();

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('APPLICATION_NOT_FOUND');
    });

    it('returns 409 when application is already PROVISIONED', async () => {
      mockClientQuery.mockImplementation(async (sql) => {
        if (String(sql).includes('SELECT id, legal_name')) {
          return {
            rowCount: 1,
            rows: [
              { id: APP_ID, legal_name: 'Apex Care', status: 'PROVISIONED', created_by: USER_ID },
            ],
          };
        }
        return { rowCount: 0, rows: [] };
      });

      const res = await authorizedDelete();

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('APPLICATION_ALREADY_PROVISIONED');
    });

    it('rejects stale deletion requests without changing the application', async () => {
      mockClientQuery.mockImplementation(async (sql) =>
        String(sql).includes('SELECT id, legal_name')
          ? { rowCount: 1, rows: [{ id: APP_ID, status: 'UNDER_REVIEW', version: 2, created_by: USER_ID }] }
          : { rowCount: 0, rows: [] }
      );
      const res = await authorizedDelete().send({ expectedVersion: 1 });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('VERSION_CONFLICT');
      expect(mockClientQuery).not.toHaveBeenCalledWith(expect.stringContaining('UPDATE hospital_applications'), [APP_ID]);
    });

    it('removes an unprovisioned application from the queue and records who deleted it', async () => {
      mockClientQuery.mockImplementation(async (sql) => {
        const text = String(sql);
        if (text.includes('SELECT id, legal_name')) {
          return {
            rowCount: 1,
            rows: [
              { id: APP_ID, legal_name: 'Apex Care', status: 'SUBMITTED', version: 1, created_by: USER_ID },
            ],
          };
        }
        return { rowCount: 1, rows: [] };
      });

      const res = await authorizedDelete().send({ expectedVersion: 1 });

      expect(res.status).toBe(200);
      expect(res.body.data.deleted).toBe(true);
      expect(res.body.data.applicationId).toBe(APP_ID);
      expect(mockClientQuery).toHaveBeenCalledWith(expect.stringContaining('deleted_at = now()'), [APP_ID]);
      expect(mockClientQuery).toHaveBeenCalledWith(expect.stringContaining('HOSPITAL_APPLICATION_DELETED'), [USER_ID, APP_ID, expect.anything(), JSON.stringify({ previousStatus: 'SUBMITTED' })]);
      expect(mockClientQuery.mock.calls.every(([sql]) => !String(sql).includes('DELETE FROM'))).toBe(true);
    });
  });
});
