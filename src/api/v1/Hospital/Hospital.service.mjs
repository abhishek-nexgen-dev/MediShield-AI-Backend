import { query, withTransaction } from '../../../config/db.config.mjs';
import { ApiError } from '../../../utils/ApiError.mjs';
import { hashPassword } from '../../../utils/password.mjs';
import { DEFAULT_ONBOARDING_ROLE } from './Hospital.constant.mjs';
import { ensureHospitalSchema } from './Hospital.model.mjs';

/**
 * Verify that the caller is either `PLATFORM_ADMIN` or an active `HOSPITAL_ADMIN`
 * of the target hospital.
 *
 * @param {import('pg').PoolClient | { query: typeof query }} dbClient
 * @param {string} hospitalId
 * @param {{ user: { id: string }, platformRoles: string[] }} auth
 */
async function assertHospitalAdminOrPlatform(dbClient, hospitalId, auth) {
  if (auth.staffContext && (
    auth.staffContext.hospitalId !== hospitalId || auth.staffContext.role !== 'HOSPITAL_ADMIN'
  )) {
    throw new ApiError(403, 'FORBIDDEN', 'You do not have permission to manage this hospital.');
  }

  if (auth.platformRoles?.includes('PLATFORM_ADMIN')) {
    return;
  }

  const membershipRes = await dbClient.query(
    `
    SELECT m.id
    FROM memberships m
    JOIN roles r ON r.id = m.role_id
    WHERE m.hospital_id = $1
      AND m.user_id = $2
      AND m.status = 'ACTIVE'
      AND r.code = 'HOSPITAL_ADMIN'
    LIMIT 1
    `,
    [hospitalId, auth.user.id]
  );

  if (membershipRes.rowCount === 0) {
    throw new ApiError(403, 'FORBIDDEN', 'You do not have permission to manage this hospital.');
  }
}

/**
 * Submit a hospital onboarding application and create the pending applicant user
 * with an Argon2id password hash and automatic `HOSPITAL_ADMIN` role.
 *
 * @param {Record<string, any>} payload
 * @param {string | undefined} requestId
 */
export async function applyForHospital(payload, requestId) {
  await ensureHospitalSchema();

  const normalizedBusinessRef = payload.businessReference
    ? payload.businessReference.trim().toUpperCase().replace(/\s+/g, '')
    : null;

  return withTransaction(async (client) => {
    const existingUser = await client.query(
      'SELECT id, status FROM users WHERE lower(email) = lower($1) LIMIT 1',
      [payload.contactEmail]
    );

    let closedUserId = null;
    if (existingUser.rowCount > 0) {
      if (existingUser.rows[0].status !== 'CLOSED') {
        throw new ApiError(
          409,
          'EMAIL_ALREADY_EXISTS',
          'An account with this email already exists.'
        );
      }
      closedUserId = existingUser.rows[0].id;
    }

    if (normalizedBusinessRef) {
      const existingApp = await client.query(
        `
        SELECT id FROM hospital_applications
        WHERE normalized_business_reference = $1
          AND status IN ('DRAFT', 'SUBMITTED', 'UNDER_REVIEW', 'NEEDS_CHANGES', 'APPROVED')
        LIMIT 1
        `,
        [normalizedBusinessRef]
      );

      if (existingApp.rowCount > 0) {
        throw new ApiError(
          409,
          'APPLICATION_ALREADY_EXISTS',
          'An active onboarding application already exists for this business reference.'
        );
      }
    }

    const passwordHash = await hashPassword(payload.password);

    const userRes = closedUserId
      ? await client.query(
          `
          UPDATE users
          SET
            phone_e164 = $2,
            password_hash = $3,
            display_name = $4,
            status = 'PENDING',
            email_verified_at = NULL,
            access_version = access_version + 1,
            updated_at = now(),
            version = version + 1
          WHERE id = $1
          RETURNING id, email, display_name, status, created_at
          `,
          [closedUserId, payload.contactPhone ?? null, passwordHash, payload.contactName]
        )
      : await client.query(
          `
          INSERT INTO users (
            email,
            phone_e164,
            password_hash,
            display_name,
            status
          )
          VALUES ($1, $2, $3, $4, 'PENDING')
          RETURNING id, email, display_name, status, created_at
          `,
          [payload.contactEmail, payload.contactPhone ?? null, passwordHash, payload.contactName]
        );

    const user = userRes.rows[0];

    const appRes = await client.query(
      `
      INSERT INTO hospital_applications (
        legal_name,
        display_name,
        business_reference,
        normalized_business_reference,
        registration_authority,
        contact_name,
        contact_email,
        contact_phone,
        requested_role,
        address_line1,
        address_line2,
        city,
        state,
        postal_code,
        country_code,
        timezone,
        status,
        submitted_at,
        created_by
      )
      VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9,
        $10, $11, $12, $13, $14, $15, $16, 'SUBMITTED', now(), $17
      )
      RETURNING
        id,
        legal_name,
        display_name,
        contact_name,
        contact_email,
        requested_role,
        city,
        state,
        country_code,
        timezone,
        status,
        version,
        submitted_at,
        created_at
      `,
      [
        payload.legalName,
        payload.displayName ?? payload.legalName,
        payload.businessReference ?? null,
        normalizedBusinessRef,
        payload.registrationAuthority ?? null,
        payload.contactName,
        payload.contactEmail,
        payload.contactPhone ?? null,
        DEFAULT_ONBOARDING_ROLE,
        payload.addressLine1 ?? null,
        payload.addressLine2 ?? null,
        payload.city,
        payload.state ?? null,
        payload.postalCode ?? null,
        payload.countryCode,
        payload.timezone,
        user.id,
      ]
    );

    const application = appRes.rows[0];

    await client.query(
      `
      INSERT INTO audit_events (
        actor_user_id,
        action,
        resource_type,
        resource_id,
        request_id,
        outcome,
        redacted_metadata
      )
      VALUES ($1, 'HOSPITAL_APPLICATION_SUBMITTED', 'HOSPITAL_APPLICATION', $2, $3, 'SUCCESS', $4::jsonb)
      `,
      [
        user.id,
        application.id,
        requestId ?? null,
        JSON.stringify({
          legalName: application.legal_name,
          requestedRole: application.requested_role,
        }),
      ]
    );

    return {
      application,
      applicant: {
        id: user.id,
        email: user.email,
        displayName: user.display_name,
        status: user.status,
        requestedRole: application.requested_role,
      },
    };
  });
}

/**
 * List hospitals publicly with minimal non-sensitive fields only.
 */
export async function listPublicHospitals({ limit = 25, offset = 0, status } = {}) {
  await ensureHospitalSchema();

  const countParams = [];
  let where = '';
  if (status) {
    countParams.push(status);
    where = `WHERE status = $${countParams.length}`;
  }
  const params = [...countParams, limit, offset];

  const [result, countResult] = await Promise.all([
    query(
      `
      SELECT id, display_name, city, state, status
      FROM hospitals
      ${where}
      ORDER BY created_at DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}
      `,
      params
    ),
    query(`SELECT count(*)::int AS total FROM hospitals ${where}`, countParams),
  ]);

  return {
    hospitals: result.rows,
    total: countResult.rows[0]?.total ?? result.rows.length,
    limit,
    offset,
  };
}

/**
 * Fetch a hospital profile by ID.
 */
export async function getHospitalById({ hospitalId, auth }) {
  await ensureHospitalSchema();
  await assertHospitalAdminOrPlatform({ query }, hospitalId, auth);

  const result = await query(
    `
    SELECT
      id, code, legal_name, display_name, business_reference, registration_authority,
      contact_email, contact_phone, website_url, address_line1, address_line2,
      city, state, postal_code, country_code, timezone, status, version,
      activated_at, archived_at, created_at, updated_at
    FROM hospitals
    WHERE id = $1 OR application_id = $1
    LIMIT 1
    `,
    [hospitalId]
  );

  if (result.rowCount === 0) {
    throw new ApiError(404, 'HOSPITAL_NOT_FOUND', 'Hospital not found.');
  }

  return result.rows[0];
}

/**
 * Update a hospital's profile fields with optimistic version check and audit logging.
 */
export async function updateHospitalProfile({ hospitalId, payload, auth, requestId }) {
  await ensureHospitalSchema();

  return withTransaction(async (client) => {
    await assertHospitalAdminOrPlatform(client, hospitalId, auth);

    const existingRes = await client.query(
      'SELECT id, status, version FROM hospitals WHERE id = $1 FOR UPDATE',
      [hospitalId]
    );

    if (existingRes.rowCount === 0) {
      throw new ApiError(404, 'HOSPITAL_NOT_FOUND', 'Hospital not found.');
    }

    const current = existingRes.rows[0];
    if (current.status === 'ARCHIVED') {
      throw new ApiError(409, 'HOSPITAL_ARCHIVED', 'Archived hospitals cannot be updated.');
    }

    if (current.version !== payload.expectedVersion) {
      throw new ApiError(409, 'VERSION_CONFLICT', 'Hospital version mismatch.', {
        details: { currentVersion: current.version },
      });
    }

    const fieldMap = {
      displayName: 'display_name',
      contactEmail: 'contact_email',
      contactPhone: 'contact_phone',
      websiteUrl: 'website_url',
      addressLine1: 'address_line1',
      addressLine2: 'address_line2',
      city: 'city',
      state: 'state',
      postalCode: 'postal_code',
      timezone: 'timezone',
    };

    const setClauses = [];
    const params = [hospitalId];

    for (const [bodyKey, column] of Object.entries(fieldMap)) {
      if (Object.prototype.hasOwnProperty.call(payload, bodyKey)) {
        params.push(payload[bodyKey] === '' ? null : payload[bodyKey]);
        setClauses.push(`${column} = $${params.length}`);
      }
    }

    const updatedRes = await client.query(
      `
      UPDATE hospitals
      SET ${setClauses.join(', ')}, updated_at = now(), version = version + 1
      WHERE id = $1
      RETURNING
        id, code, legal_name, display_name, contact_email, contact_phone, website_url,
        address_line1, address_line2, city, state, postal_code, country_code, timezone,
        status, version, updated_at
      `,
      params
    );

    await client.query(
      `
      INSERT INTO audit_events (
        hospital_id, actor_user_id, action, resource_type, resource_id, request_id, outcome, redacted_metadata
      )
      VALUES ($1, $2, 'HOSPITAL_PROFILE_UPDATED', 'HOSPITAL', $1, $3, 'SUCCESS', $4::jsonb)
      `,
      [
        hospitalId,
        auth.user.id,
        requestId ?? null,
        JSON.stringify({
          updatedFields: Object.keys(payload).filter((k) => k !== 'expectedVersion'),
        }),
      ]
    );

    return updatedRes.rows[0];
  });
}

/**
 * Soft-delete (archive) a hospital with optimistic version check, status history, and audit.
 * Restricted strictly to `PLATFORM_ADMIN` (Super Admin).
 */
export async function deleteHospital({ hospitalId, reason, expectedVersion, auth, requestId }) {
  await ensureHospitalSchema();

  if (!auth.platformRoles?.includes('PLATFORM_ADMIN')) {
    throw new ApiError(403, 'FORBIDDEN', 'Only Super Admin can delete or archive a hospital.');
  }

  return withTransaction(async (client) => {
    const existingRes = await client.query(
      'SELECT id, status, version FROM hospitals WHERE id = $1 OR application_id = $1 FOR UPDATE',
      [hospitalId]
    );

    if (existingRes.rowCount === 0) {
      throw new ApiError(404, 'HOSPITAL_NOT_FOUND', 'Hospital not found.');
    }

    const current = existingRes.rows[0];
    const targetHospitalId = current.id;
    if (current.status === 'ARCHIVED') {
      throw new ApiError(409, 'HOSPITAL_ALREADY_ARCHIVED', 'Hospital is already archived.');
    }

    if (expectedVersion !== undefined && current.version !== expectedVersion) {
      throw new ApiError(409, 'VERSION_CONFLICT', 'Hospital version mismatch.', {
        details: { currentVersion: current.version },
      });
    }

    const updatedRes = await client.query(
      `
      UPDATE hospitals
      SET
        status = 'ARCHIVED',
        archived_at = now(),
        access_version = access_version + 1,
        updated_at = now(),
        version = version + 1
      WHERE id = $1
      RETURNING id, code, display_name, status, archived_at, access_version, version
      `,
      [targetHospitalId]
    );

    await client.query(
      `
      UPDATE memberships
      SET
        status = 'REVOKED',
        ended_at = now(),
        access_version = access_version + 1,
        updated_at = now(),
        version = version + 1
      WHERE hospital_id = $1 AND status <> 'REVOKED'
      `,
      [targetHospitalId]
    );

    // Close hospital users who have no other active memberships or platform roles
    await client.query(
      `
      UPDATE users u
      SET status = 'CLOSED', access_version = access_version + 1, updated_at = now(), version = version + 1
      WHERE u.id IN (
        SELECT DISTINCT m.user_id FROM memberships m WHERE m.hospital_id = $1
      )
        AND u.status <> 'CLOSED'
        AND NOT EXISTS (
          SELECT 1 FROM memberships m2
          WHERE m2.user_id = u.id AND m2.hospital_id <> $1 AND m2.status <> 'REVOKED'
        )
        AND NOT EXISTS (
          SELECT 1 FROM platform_role_assignments pra
          WHERE pra.user_id = u.id AND pra.revoked_at IS NULL
        )
      `,
      [targetHospitalId]
    );

    await client.query(
      `
      INSERT INTO hospital_status_history (hospital_id, previous_status, new_status, reason, actor_id)
      VALUES ($1, $2, 'ARCHIVED', $3, $4)
      `,
      [targetHospitalId, current.status, reason, auth.user.id]
    );

    await client.query(
      `
      INSERT INTO audit_events (
        hospital_id, actor_user_id, action, resource_type, resource_id, request_id, outcome, redacted_metadata
      )
      VALUES ($1, $2, 'HOSPITAL_ARCHIVED', 'HOSPITAL', $1, $3, 'SUCCESS', $4::jsonb)
      `,
      [targetHospitalId, auth.user.id, requestId ?? null, JSON.stringify({ reason })]
    );

    return updatedRes.rows[0];
  });
}

/**
 * Remove an unprovisioned application from the queue while retaining its history.
 */
export async function deleteHospitalApplication({ applicationId, expectedVersion, actorId, requestId }) {
  await ensureHospitalSchema();

  return withTransaction(async (client) => {
    const appRes = await client.query(
      `
      SELECT id, legal_name, status, version, created_by,
        EXISTS (SELECT 1 FROM hospitals WHERE application_id = $1) AS has_hospital
      FROM hospital_applications
      WHERE id = $1 AND deleted_at IS NULL
      FOR UPDATE
      `,
      [applicationId]
    );

    if (appRes.rowCount === 0) {
      throw new ApiError(404, 'APPLICATION_NOT_FOUND', 'Hospital application not found.');
    }

    const appRow = appRes.rows[0];
    if (appRow.status === 'PROVISIONED' || appRow.has_hospital) {
      throw new ApiError(
        409,
        'APPLICATION_ALREADY_PROVISIONED',
        'Provisioned hospital applications cannot be deleted.'
      );
    }
    if (expectedVersion !== undefined && appRow.version !== expectedVersion) {
      throw new ApiError(409, 'VERSION_CONFLICT', 'Hospital application version mismatch.', {
        details: { currentVersion: appRow.version },
      });
    }

    await client.query(
      `UPDATE hospital_applications
        SET status = 'WITHDRAWN', deleted_at = now(), updated_at = now(), version = version + 1
        WHERE id = $1`,
      [applicationId]
    );

    const pendingApplicant = await client.query(
      "SELECT id FROM users WHERE id = $1 AND status = 'PENDING' FOR UPDATE",
      [appRow.created_by]
    );
    if (pendingApplicant.rowCount) {
      await client.query(
        `
        UPDATE users SET status = 'CLOSED', access_version = access_version + 1,
          updated_at = now(), version = version + 1
        WHERE id = $1
          AND NOT EXISTS (SELECT 1 FROM hospital_applications WHERE created_by = $1 AND deleted_at IS NULL)
          AND NOT EXISTS (SELECT 1 FROM memberships WHERE user_id = $1 AND status <> 'REVOKED')
          AND NOT EXISTS (SELECT 1 FROM platform_role_assignments WHERE user_id = $1 AND revoked_at IS NULL)
        `,
        [appRow.created_by]
      );
    }

    await client.query(
      `
      INSERT INTO audit_events (
        actor_user_id, action, resource_type, resource_id, request_id, outcome, redacted_metadata
      )
      VALUES ($1, 'HOSPITAL_APPLICATION_DELETED', 'HOSPITAL_APPLICATION', $2, $3, 'SUCCESS', $4::jsonb)
      `,
      [
        actorId,
        applicationId,
        requestId ?? null,
        JSON.stringify({ previousStatus: appRow.status }),
      ]
    );

    return {
      deleted: true,
      applicationId,
      legalName: appRow.legal_name,
    };
  });
}
