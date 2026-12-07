import { randomBytes } from 'node:crypto';
import { query, withTransaction } from '../../../config/db.config.mjs';
import { supabasePublic } from '../../../config/supabase.config.mjs';
import { buildHospitalApprovedEmail } from '../../../template/email/hospitalApproved.template.mjs';
import { buildHospitalRejectedEmail } from '../../../template/email/hospitalRejected.template.mjs';
import { ApiError } from '../../../utils/ApiError.mjs';
import { signAccessToken, signRefreshToken } from '../../../utils/jwt.utils.mjs';
import { verifyPassword } from '../../../utils/password.mjs';
import { sendMail } from '../Email/Email.service.mjs';
import { ensureHospitalSchema } from '../Hospital/Hospital.model.mjs';
import { PLATFORM_ADMIN_ROLE } from './Platform.constant.mjs';

/**
 * Authenticate the sole Super Admin using Argon2 password verification (or Supabase Auth)
 * and issue JWT access + refresh tokens.
 */
export async function loginSuperAdmin({ email, password, requestId }) {
  const userResult = await query(
    `
    SELECT u.id, u.email, u.display_name, u.password_hash, u.status, u.access_version
    FROM users u
    JOIN platform_role_assignments pra ON pra.user_id = u.id AND pra.revoked_at IS NULL
    JOIN roles r ON r.id = pra.role_id AND r.code = $2
    WHERE lower(u.email) = lower($1)
    LIMIT 1
    `,
    [email, PLATFORM_ADMIN_ROLE]
  );

  if (userResult.rowCount === 0) {
    throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
  }

  const user = userResult.rows[0];
  if (user.status !== 'ACTIVE') {
    throw new ApiError(403, 'ACCOUNT_INACTIVE', `Super Admin account is ${user.status}.`);
  }

  let passwordValid = false;
  if (user.password_hash) {
    passwordValid = await verifyPassword(password, user.password_hash);
  } else if (supabasePublic) {
    const { error } = await supabasePublic.auth.signInWithPassword({ email, password });
    passwordValid = !error;
  }

  if (!passwordValid) {
    throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
  }

  await query('UPDATE users SET last_login_at = now(), updated_at = now() WHERE id = $1', [
    user.id,
  ]);

  await query(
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
    VALUES ($1, 'PLATFORM_ADMIN_LOGIN', 'USER', $1, $2, 'SUCCESS', $3::jsonb)
    `,
    [user.id, requestId ?? null, JSON.stringify({ email: user.email })]
  );

  const tokenPayload = {
    sub: user.id,
    email: user.email,
    role: PLATFORM_ADMIN_ROLE,
    accessVersion: Number(user.access_version),
  };

  return {
    accessToken: signAccessToken(tokenPayload),
    refreshToken: signRefreshToken(tokenPayload),
    user: {
      id: user.id,
      email: user.email,
      displayName: user.display_name,
      role: PLATFORM_ADMIN_ROLE,
    },
  };
}

/**
 * Return platform-wide summary counts for the Super Admin dashboard.
 */
export async function getPlatformDashboard() {
  await ensureHospitalSchema();

  const [hospitals, applications, users] = await Promise.all([
    query(`SELECT status, count(*)::int AS count FROM hospitals GROUP BY status`),
    query(`SELECT status, count(*)::int AS count FROM hospital_applications WHERE deleted_at IS NULL GROUP BY status`),
    query(`SELECT status, count(*)::int AS count FROM users GROUP BY status`),
  ]);

  return {
    hospitalsByStatus: Object.fromEntries(hospitals.rows.map((r) => [r.status, r.count])),
    applicationsByStatus: Object.fromEntries(applications.rows.map((r) => [r.status, r.count])),
    usersByStatus: Object.fromEntries(users.rows.map((r) => [r.status, r.count])),
  };
}

/**
 * List hospital onboarding applications.
 */
export async function listHospitalApplications({ limit, offset, status }) {
  await ensureHospitalSchema();

  const countParams = [];
  let where = 'WHERE deleted_at IS NULL';
  if (status) {
    countParams.push(status);
    where += ` AND status = $${countParams.length}`;
  }
  const params = [...countParams, limit, offset];

  const [result, countResult] = await Promise.all([
    query(
      `
      SELECT id, legal_name, display_name, city, state, country_code, requested_role, status, version, submitted_at, created_at
      FROM hospital_applications
      ${where}
      ORDER BY created_at DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}
      `,
      params
    ),
    query(`SELECT count(*)::int AS total FROM hospital_applications ${where}`, countParams),
  ]);

  return {
    items: result.rows,
    total: countResult.rows[0]?.total ?? result.rows.length,
    limit,
    offset,
  };
}

/**
 * Review a hospital application with optimistic version check, provisioning on approval,
 * user/role activation, audit logging, and email notification.
 */
export async function reviewHospitalApplication({
  applicationId,
  decision,
  reason,
  expectedVersion,
  actorId,
  requestId,
}) {
  await ensureHospitalSchema();

  const result = await withTransaction(async (client) => {
    const appRes = await client.query(
      'SELECT * FROM hospital_applications WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
      [applicationId]
    );

    if (appRes.rowCount === 0) {
      throw new ApiError(404, 'APPLICATION_NOT_FOUND', 'Hospital application not found.');
    }

    const current = appRes.rows[0];
    if (expectedVersion !== undefined && current.version !== expectedVersion) {
      throw new ApiError(409, 'VERSION_CONFLICT', 'Hospital application version mismatch.', {
        details: { currentVersion: current.version },
      });
    }

    if (['PROVISIONED', 'REJECTED', 'WITHDRAWN'].includes(current.status)) {
      throw new ApiError(
        409,
        'APPLICATION_ALREADY_DECIDED',
        `Hospital application is already in terminal status ${current.status}.`
      );
    }

    await client.query(
      `
      INSERT INTO onboarding_reviews (application_id, reviewer_id, decision, reason, application_version)
      VALUES ($1, $2, $3, $4, $5)
      `,
      [applicationId, actorId, decision, reason, current.version]
    );

    if (decision === 'APPROVED') {
      const hospitalCode = `HOSP-${randomBytes(3).toString('hex').toUpperCase()}`;
      const hospitalDisplayName = current.display_name || current.legal_name;

      const hospitalRes = await client.query(
        `
        INSERT INTO hospitals (
          application_id,
          code,
          legal_name,
          display_name,
          business_reference,
          registration_authority,
          contact_email,
          contact_phone,
          address_line1,
          address_line2,
          city,
          state,
          postal_code,
          country_code,
          timezone,
          status,
          activated_at,
          created_by
        )
        VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8,
          $9, $10, $11, $12, $13, $14, $15, 'ACTIVE', now(), $16
        )
        RETURNING id, code, legal_name, display_name, status, version, activated_at
        `,
        [
          applicationId,
          hospitalCode,
          current.legal_name,
          hospitalDisplayName,
          current.business_reference,
          current.registration_authority,
          current.contact_email,
          current.contact_phone,
          current.address_line1,
          current.address_line2,
          current.city,
          current.state,
          current.postal_code,
          current.country_code,
          current.timezone,
          actorId,
        ]
      );

      const hospital = hospitalRes.rows[0];

      await client.query(
        `
        INSERT INTO hospital_status_history (hospital_id, previous_status, new_status, reason, actor_id)
        VALUES ($1, 'SETUP_PENDING', 'ACTIVE', $2, $3)
        `,
        [hospital.id, reason, actorId]
      );

      await client.query(
        `
        INSERT INTO hospital_settings (hospital_id, setting_key, value, updated_by)
        VALUES ($1, 'onboarding', $2::jsonb, $3)
        `,
        [hospital.id, JSON.stringify({ provisionedFromApplicationId: applicationId }), actorId]
      );

      const assignedRole = current.requested_role || 'HOSPITAL_ADMIN';
      const roleRes = await client.query('SELECT id FROM roles WHERE code = $1 LIMIT 1', [
        assignedRole,
      ]);
      if (roleRes.rowCount === 0) {
        throw new ApiError(400, 'INVALID_ROLE', `Role "${assignedRole}" is not configured.`);
      }

      const applicantResult = await client.query(
        `
        UPDATE users
        SET
          status = 'ACTIVE',
          email_verified_at = COALESCE(email_verified_at, now()),
          access_version = access_version + 1,
          updated_at = now(),
          version = version + 1
        WHERE id = $1
        RETURNING status
        `,
        [current.created_by]
      );

      const membershipRes = await client.query(
        `
        INSERT INTO memberships (hospital_id, user_id, role_id, status, joined_at, created_by)
        VALUES ($1, $2, $3, 'ACTIVE', now(), $4)
        RETURNING id, hospital_id, user_id, status, joined_at
        `,
        [hospital.id, current.created_by, roleRes.rows[0].id, actorId]
      );

      const updatedApp = await client.query(
        `
        UPDATE hospital_applications
        SET status = 'PROVISIONED', decided_at = now(), updated_at = now(), version = version + 1
        WHERE id = $1
        RETURNING id, legal_name, status, requested_role, version, decided_at
        `,
        [applicationId]
      );

      await client.query(
        `
        INSERT INTO audit_events (
          hospital_id, actor_user_id, action, resource_type, resource_id, request_id, outcome, redacted_metadata
        )
        VALUES ($1, $2, 'HOSPITAL_APPLICATION_APPROVED', 'HOSPITAL_APPLICATION', $3, $4, 'SUCCESS', $5::jsonb)
        `,
        [
          hospital.id,
          actorId,
          applicationId,
          requestId ?? null,
          JSON.stringify({ hospitalCode: hospital.code, assignedRole, reason }),
        ]
      );

      return {
        decision,
        application: updatedApp.rows[0],
        applicantStatus: applicantResult.rows[0]?.status,
        hospital,
        membership: { ...membershipRes.rows[0], role: assignedRole },
        emailContext: {
          to: current.contact_email,
          contactName: current.contact_name,
          hospitalName: hospitalDisplayName,
          hospitalCode: hospital.code,
          assignedRole,
          reason,
        },
      };
    }

    const updatedApp = await client.query(
      `
      UPDATE hospital_applications
      SET status = $2, decided_at = now(), updated_at = now(), version = version + 1
      WHERE id = $1
      RETURNING id, legal_name, status, requested_role, version, decided_at
      `,
      [applicationId, decision]
    );

    await client.query(
      `
      INSERT INTO audit_events (
        actor_user_id, action, resource_type, resource_id, request_id, outcome, redacted_metadata
      )
      VALUES ($1, 'HOSPITAL_APPLICATION_REVIEWED', 'HOSPITAL_APPLICATION', $2, $3, 'SUCCESS', $4::jsonb)
      `,
      [actorId, applicationId, requestId ?? null, JSON.stringify({ decision, reason })]
    );

    return {
      decision,
      application: updatedApp.rows[0],
      emailContext:
        decision === 'REJECTED'
          ? {
              to: current.contact_email,
              contactName: current.contact_name,
              hospitalName: current.display_name || current.legal_name,
              reason,
            }
          : null,
    };
  });

  let emailNotification = { sent: false, reason: 'NOT_APPLICABLE' };

  if (result.decision === 'APPROVED' && result.emailContext) {
    const template = buildHospitalApprovedEmail({
      contactName: result.emailContext.contactName,
      hospitalName: result.emailContext.hospitalName,
      hospitalCode: result.emailContext.hospitalCode,
      contactEmail: result.emailContext.to,
      assignedRole: result.emailContext.assignedRole,
      reason: result.emailContext.reason,
    });
    emailNotification = await sendMail({
      to: result.emailContext.to,
      ...template,
    });
  } else if (result.decision === 'REJECTED' && result.emailContext) {
    const template = buildHospitalRejectedEmail({
      contactName: result.emailContext.contactName,
      hospitalName: result.emailContext.hospitalName,
      reason: result.emailContext.reason,
    });
    emailNotification = await sendMail({
      to: result.emailContext.to,
      ...template,
    });
  }

  return {
    application: result.application,
    ...(result.applicantStatus ? { applicantStatus: result.applicantStatus } : {}),
    ...(result.hospital ? { hospital: result.hospital } : {}),
    ...(result.membership ? { membership: result.membership } : {}),
    emailNotification,
  };
}

/**
 * Get a single hospital onboarding application by ID.
 */
export async function getHospitalApplicationById(applicationId) {
  await ensureHospitalSchema();

  const result = await query(
    `
    SELECT
      application.id, application.legal_name, application.display_name,
      application.business_reference, application.registration_authority,
      application.contact_name, application.contact_email, application.contact_phone,
      application.requested_role, application.address_line1, application.address_line2,
      application.city, application.state, application.postal_code, application.country_code,
      application.timezone, application.status, application.version, application.submitted_at,
      application.decided_at, application.created_by, application.created_at, application.updated_at,
      json_build_object(
        'id', applicant.id,
        'email', applicant.email,
        'displayName', applicant.display_name,
        'status', applicant.status,
        'requestedRole', application.requested_role
      ) AS applicant
    FROM hospital_applications AS application
    JOIN users AS applicant ON applicant.id = application.created_by
    WHERE application.id = $1 AND application.deleted_at IS NULL
    LIMIT 1
    `,
    [applicationId]
  );

  if (result.rowCount === 0) {
    throw new ApiError(404, 'APPLICATION_NOT_FOUND', 'Hospital application not found.');
  }

  return result.rows[0];
}

/**
 * List hospitals on the platform.
 */
export async function listHospitals({ limit, offset, status }) {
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
      SELECT id, code, legal_name, display_name, city, state, status, version, activated_at, created_at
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
    items: result.rows,
    total: countResult.rows[0]?.total ?? result.rows.length,
    limit,
    offset,
  };
}

/**
 * Get a single hospital by ID for Super Admin inspection.
 */
export async function getHospitalById(hospitalId) {
  await ensureHospitalSchema();

  const result = await query(
    `
    SELECT
      id, application_id, code, legal_name, display_name, business_reference,
      registration_authority, contact_email, contact_phone, website_url,
      address_line1, address_line2, city, state, postal_code, country_code, timezone,
      status, access_version, version, activated_at, archived_at, created_at, updated_at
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
 * Transition a hospital's lifecycle status with optimistic locking, status history, and audit.
 */
export async function updateHospitalStatus({
  hospitalId,
  status,
  reason,
  expectedVersion,
  actorId,
  requestId,
}) {
  return withTransaction(async (client) => {
    const res = await client.query(
      'SELECT id, status, version FROM hospitals WHERE id = $1 OR application_id = $1 FOR UPDATE',
      [hospitalId]
    );

    if (res.rowCount === 0) {
      throw new ApiError(404, 'HOSPITAL_NOT_FOUND', 'Hospital not found.');
    }

    const current = res.rows[0];
    const targetHospitalId = current.id;
    if (current.version !== expectedVersion) {
      throw new ApiError(409, 'VERSION_CONFLICT', 'Hospital version mismatch.', {
        details: { currentVersion: current.version },
      });
    }

    const updated = await client.query(
      `
      UPDATE hospitals
      SET
        status = $2,
        activated_at = CASE WHEN $2 = 'ACTIVE' AND activated_at IS NULL THEN now() ELSE activated_at END,
        archived_at = CASE WHEN $2 = 'ARCHIVED' THEN now() ELSE archived_at END,
        access_version = access_version + 1,
        updated_at = now(),
        version = version + 1
      WHERE id = $1
      RETURNING id, code, display_name, status, access_version, version
      `,
      [targetHospitalId, status]
    );

    await client.query(
      `
      INSERT INTO hospital_status_history (hospital_id, previous_status, new_status, reason, actor_id)
      VALUES ($1, $2, $3, $4, $5)
      `,
      [targetHospitalId, current.status, status, reason, actorId]
    );

    await client.query(
      `
      INSERT INTO audit_events (
        hospital_id, actor_user_id, action, resource_type, resource_id, request_id, outcome, redacted_metadata
      )
      VALUES ($1, $2, 'HOSPITAL_STATUS_CHANGED', 'HOSPITAL', $1, $3, 'SUCCESS', $4::jsonb)
      `,
      [
        targetHospitalId,
        actorId,
        requestId ?? null,
        JSON.stringify({ previousStatus: current.status, newStatus: status, reason }),
      ]
    );

    return updated.rows[0];
  });
}

/**
 * List platform user accounts (metadata only, no clinical records).
 */
export async function listUsers({ limit, offset, status }) {
  const params = [];
  let where = '';
  if (status) {
    params.push(status);
    where = `WHERE status = $${params.length}`;
  }
  params.push(limit, offset);

  const result = await query(
    `
    SELECT id, email, phone_e164, display_name, status, access_version, version, last_login_at, created_at
    FROM users
    ${where}
    ORDER BY created_at DESC
    LIMIT $${params.length - 1} OFFSET $${params.length}
    `,
    params
  );

  return { items: result.rows, limit, offset };
}

/**
 * Suspend, ban, or restore a user account.
 * Protects the sole Super Admin from self-moderation or deactivation.
 */
export async function moderateUser({
  userId,
  newStatus,
  reason,
  expectedVersion,
  actorId,
  requestId,
}) {
  return withTransaction(async (client) => {
    const userRes = await client.query(
      'SELECT id, status, version FROM users WHERE id = $1 FOR UPDATE',
      [userId]
    );

    if (userRes.rowCount === 0) {
      throw new ApiError(404, 'USER_NOT_FOUND', 'User not found.');
    }

    const target = userRes.rows[0];
    if (target.version !== expectedVersion) {
      throw new ApiError(409, 'VERSION_CONFLICT', 'User version mismatch.', {
        details: { currentVersion: target.version },
      });
    }

    const adminCheck = await client.query(
      `
      SELECT 1
      FROM platform_role_assignments pra
      JOIN roles r ON r.id = pra.role_id
      WHERE pra.user_id = $1 AND r.code = $2 AND pra.revoked_at IS NULL
      LIMIT 1
      `,
      [userId, PLATFORM_ADMIN_ROLE]
    );

    if (adminCheck.rowCount > 0 && newStatus !== 'ACTIVE') {
      throw new ApiError(
        409,
        'CANNOT_MODERATE_SOLE_SUPER_ADMIN',
        'The sole Super Admin account cannot be suspended or banned.'
      );
    }

    const updated = await client.query(
      `
      UPDATE users
      SET status = $2, access_version = access_version + 1, updated_at = now(), version = version + 1
      WHERE id = $1
      RETURNING id, email, display_name, status, access_version, version
      `,
      [userId, newStatus]
    );

    await client.query(
      `
      INSERT INTO moderation_actions (target_user_id, action, previous_status, new_status, reason, actor_id)
      VALUES ($1, $2, $3, $4, $5, $6)
      `,
      [userId, `USER_${newStatus}`, target.status, newStatus, reason, actorId]
    );

    await client.query(
      `
      INSERT INTO audit_events (
        actor_user_id, action, resource_type, resource_id, request_id, outcome, redacted_metadata
      )
      VALUES ($1, 'USER_MODERATION', 'USER', $2, $3, 'SUCCESS', $4::jsonb)
      `,
      [
        actorId,
        userId,
        requestId ?? null,
        JSON.stringify({ previousStatus: target.status, newStatus, reason }),
      ]
    );

    return updated.rows[0];
  });
}

/**
 * List platform-level audit events.
 */
export async function listAuditEvents({ limit, offset }) {
  const result = await query(
    `
    SELECT id, hospital_id, actor_user_id, action, resource_type, resource_id, request_id, outcome, reason_code, occurred_at, redacted_metadata
    FROM audit_events
    ORDER BY occurred_at DESC
    LIMIT $1 OFFSET $2
    `,
    [limit, offset]
  );

  return { items: result.rows, limit, offset };
}
