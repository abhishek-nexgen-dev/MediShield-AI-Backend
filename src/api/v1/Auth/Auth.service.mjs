import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { query, withTransaction } from '../../../config/db.config.mjs';
import { supabasePublic } from '../../../config/supabase.config.mjs';
import { buildPasswordResetEmail } from '../../../template/email/passwordReset.template.mjs';
import { ApiError } from '../../../utils/ApiError.mjs';
import {
  signAccessToken,
  signRefreshToken,
  verifyRefreshToken,
} from '../../../utils/jwt.utils.mjs';
import { hashPassword, verifyPassword } from '../../../utils/password.mjs';
import { sendMail } from '../Email/Email.service.mjs';
import {
  FORGOT_PASSWORD_ACK_MESSAGE,
  PASSWORD_RESET_TTL_MINUTES,
  SESSION_TTL_DAYS,
} from './Auth.constant.mjs';
import { ensureAuthSchema } from './Auth.model.mjs';

function sha256Digest(value) {
  return createHash('sha256').update(value).digest();
}

/**
 * Resolve the user's active authorization context (PLATFORM or STAFF).
 * Never unions unrelated roles or hospital tenants.
 *
 * @param {string} userId
 * @param {string | undefined} requestedHospitalId
 */
async function resolveUserContext(userId, requestedHospitalId) {
  const platformRes = await query(
    `
    SELECT r.code AS role_code
    FROM platform_role_assignments pra
    JOIN roles r ON r.id = pra.role_id
    WHERE pra.user_id = $1
      AND pra.revoked_at IS NULL
    LIMIT 1
    `,
    [userId]
  );

  if (platformRes.rowCount > 0 && !requestedHospitalId) {
    return {
      contextType: 'PLATFORM',
      role: platformRes.rows[0].role_code,
      hospitalId: null,
      hospitalCode: null,
      hospitalName: null,
      hospitalAccessVersion: null,
      membershipId: null,
      membershipAccessVersion: null,
    };
  }

  const staffParams = [userId];
  let hospitalFilter = '';
  if (requestedHospitalId) {
    staffParams.push(requestedHospitalId);
    hospitalFilter = `AND m.hospital_id = $2`;
  }

  const staffRes = await query(
    `
    SELECT
      m.id AS membership_id,
      m.access_version AS membership_access_version,
      h.id AS hospital_id,
      h.code AS hospital_code,
      h.display_name AS hospital_name,
      h.access_version AS hospital_access_version,
      r.code AS role_code
    FROM memberships m
    JOIN hospitals h ON h.id = m.hospital_id
    JOIN roles r ON r.id = m.role_id
    WHERE m.user_id = $1
      AND m.status = 'ACTIVE'
      AND h.status = 'ACTIVE'
      ${hospitalFilter}
    ORDER BY m.joined_at DESC NULLS LAST, m.created_at DESC
    LIMIT 1
    `,
    staffParams
  );

  if (staffRes.rowCount > 0) {
    const row = staffRes.rows[0];
    return {
      contextType: 'STAFF',
      role: row.role_code,
      hospitalId: row.hospital_id,
      hospitalCode: row.hospital_code,
      hospitalName: row.hospital_name,
      hospitalAccessVersion: Number(row.hospital_access_version),
      membershipId: row.membership_id,
      membershipAccessVersion: Number(row.membership_access_version),
    };
  }

  throw new ApiError(
    403,
    'NO_ACTIVE_ROLE_CONTEXT',
    'No active role or hospital context is assigned to this account.'
  );
}

/**
 * Universal login for all roles (`PLATFORM_ADMIN`, `HOSPITAL_ADMIN`, `DOCTOR`, `NURSE`, etc.).
 */
export async function login({ email, password, hospitalId, userAgent, ip, requestId }) {
  await ensureAuthSchema();

  const userRes = await query(
    `
    SELECT id, email, phone_e164, password_hash, display_name, status, access_version
    FROM users
    WHERE lower(email) = lower($1)
    LIMIT 1
    `,
    [email]
  );

  if (userRes.rowCount === 0) {
    throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
  }

  const user = userRes.rows[0];

  if (user.status === 'PENDING') {
    throw new ApiError(
      403,
      'ACCOUNT_PENDING',
      'Your account is pending approval. Please wait for administrator verification.'
    );
  }

  if (user.status !== 'ACTIVE') {
    throw new ApiError(403, 'ACCOUNT_INACTIVE', `Account status is ${user.status}.`);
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

  const context = await resolveUserContext(user.id, hospitalId);

  const tokenFamilyId = randomUUID();
  const tokenPayload = {
    sub: user.id,
    email: user.email,
    role: context.role,
    contextType: context.contextType,
    ...(context.hospitalId ? { hospitalId: context.hospitalId } : {}),
    ...(context.membershipId ? { membershipId: context.membershipId } : {}),
    accessVersion: Number(user.access_version),
  };

  const accessToken = signAccessToken(tokenPayload);
  const refreshToken = signRefreshToken({
    ...tokenPayload,
    tokenFamilyId,
  });

  const refreshDigest = sha256Digest(refreshToken);
  const ipHash = ip ? sha256Digest(ip) : null;

  await withTransaction(async (client) => {
    await client.query(
      `
      INSERT INTO sessions (
        user_id,
        hospital_id,
        membership_id,
        context_type,
        refresh_token_digest,
        token_family_id,
        user_access_version,
        hospital_access_version,
        membership_access_version,
        ip_hash,
        user_agent,
        last_seen_at,
        expires_at
      )
      VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now(),
        now() + ($12 || ' days')::interval
      )
      `,
      [
        user.id,
        context.hospitalId,
        context.membershipId,
        context.contextType,
        refreshDigest,
        tokenFamilyId,
        Number(user.access_version),
        context.hospitalAccessVersion,
        context.membershipAccessVersion,
        ipHash,
        userAgent ?? null,
        String(SESSION_TTL_DAYS),
      ]
    );

    await client.query('UPDATE users SET last_login_at = now(), updated_at = now() WHERE id = $1', [
      user.id,
    ]);

    await client.query(
      `
      INSERT INTO audit_events (
        hospital_id, actor_user_id, actor_membership_id, action, resource_type, resource_id, request_id, outcome, redacted_metadata
      )
      VALUES ($1, $2, $3, 'AUTH_LOGIN_SUCCESS', 'SESSION', $2, $4, 'SUCCESS', $5::jsonb)
      `,
      [
        context.hospitalId,
        user.id,
        context.membershipId,
        requestId ?? null,
        JSON.stringify({ role: context.role, contextType: context.contextType }),
      ]
    );
  });

  return {
    accessToken,
    refreshToken,
    user: {
      id: user.id,
      email: user.email,
      displayName: user.display_name,
      status: user.status,
    },
    context,
  };
}

/**
 * Rotate a refresh token and issue a fresh access/refresh token pair.
 */
export async function refreshSession({ refreshToken, requestId }) {
  await ensureAuthSchema();

  const decoded = verifyRefreshToken(refreshToken);
  const digest = sha256Digest(refreshToken);

  return withTransaction(async (client) => {
    const sessionRes = await client.query(
      `
      SELECT
        s.id, s.user_id, s.hospital_id, s.membership_id, s.context_type,
        s.token_family_id, s.user_access_version, s.expires_at, s.revoked_at,
        u.email, u.display_name, u.status, u.access_version
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.refresh_token_digest = $1
      FOR UPDATE OF s
      `,
      [digest]
    );

    if (sessionRes.rowCount === 0) {
      throw new ApiError(401, 'INVALID_REFRESH_TOKEN', 'Refresh session not found.');
    }

    const session = sessionRes.rows[0];
    if (session.revoked_at || new Date(session.expires_at) <= new Date()) {
      throw new ApiError(401, 'SESSION_EXPIRED', 'Refresh session is expired or revoked.');
    }

    if (
      session.status !== 'ACTIVE' ||
      Number(session.access_version) !== Number(session.user_access_version)
    ) {
      throw new ApiError(401, 'TOKEN_REVOKED', 'Session has been invalidated.');
    }

    const tokenPayload = {
      sub: session.user_id,
      email: session.email,
      role: decoded.role,
      contextType: session.context_type,
      ...(session.hospital_id ? { hospitalId: session.hospital_id } : {}),
      ...(session.membership_id ? { membershipId: session.membership_id } : {}),
      accessVersion: Number(session.access_version),
    };

    const nextAccessToken = signAccessToken(tokenPayload);
    const nextRefreshToken = signRefreshToken({
      ...tokenPayload,
      tokenFamilyId: session.token_family_id,
    });
    const nextDigest = sha256Digest(nextRefreshToken);

    await client.query(
      `
      UPDATE sessions
      SET
        refresh_token_digest = $2,
        last_seen_at = now(),
        updated_at = now(),
        version = version + 1
      WHERE id = $1
      `,
      [session.id, nextDigest]
    );

    await client.query(
      `
      INSERT INTO audit_events (
        hospital_id, actor_user_id, actor_membership_id, action, resource_type, resource_id, request_id, outcome
      )
      VALUES ($1, $2, $3, 'AUTH_TOKEN_REFRESHED', 'SESSION', $4, $5, 'SUCCESS')
      `,
      [session.hospital_id, session.user_id, session.membership_id, session.id, requestId ?? null]
    );

    return {
      accessToken: nextAccessToken,
      refreshToken: nextRefreshToken,
    };
  });
}

/**
 * Revoke the active refresh session (or all sessions if no refreshToken is passed).
 */
export async function logout({ userId, refreshToken, requestId }) {
  await ensureAuthSchema();

  if (refreshToken) {
    const digest = sha256Digest(refreshToken);
    await query(
      `
      UPDATE sessions
      SET revoked_at = now(), revoke_reason = 'USER_LOGOUT', updated_at = now(), version = version + 1
      WHERE user_id = $1 AND refresh_token_digest = $2 AND revoked_at IS NULL
      `,
      [userId, digest]
    );
  } else {
    await query(
      `
      UPDATE sessions
      SET revoked_at = now(), revoke_reason = 'USER_LOGOUT_ALL', updated_at = now(), version = version + 1
      WHERE user_id = $1 AND revoked_at IS NULL
      `,
      [userId]
    );
  }

  await query(
    `
    INSERT INTO audit_events (
      actor_user_id, action, resource_type, resource_id, request_id, outcome
    )
    VALUES ($1, 'AUTH_LOGOUT', 'USER', $1, $2, 'SUCCESS')
    `,
    [userId, requestId ?? null]
  );

  return { loggedOut: true };
}

/**
 * Return the authenticated user's profile and active roles.
 */
export async function getCurrentUser(auth) {
  await ensureAuthSchema();

  const staffMemberships = await query(
    `
    SELECT
      m.id AS membership_id,
      m.hospital_id,
      h.code AS hospital_code,
      h.display_name AS hospital_name,
      r.code AS role
    FROM memberships m
    JOIN hospitals h ON h.id = m.hospital_id
    JOIN roles r ON r.id = m.role_id
    WHERE m.user_id = $1
      AND m.status = 'ACTIVE'
      AND h.status = 'ACTIVE'
    `,
    [auth.user.id]
  );

  return {
    user: {
      id: auth.user.id,
      email: auth.user.email,
      phoneE164: auth.user.phone_e164,
      displayName: auth.user.display_name,
      status: auth.user.status,
    },
    platformRoles: auth.platformRoles,
    hospitalMemberships: staffMemberships.rows,
  };
}

/**
 * Initiate forgot-password flow for any role without enumerating accounts.
 */
export async function forgotPassword({ email, requestId }) {
  await ensureAuthSchema();

  const userRes = await query(
    `
    SELECT id, email, display_name, status
    FROM users
    WHERE lower(email) = lower($1)
    LIMIT 1
    `,
    [email]
  );

  if (userRes.rowCount === 0) {
    return { message: FORGOT_PASSWORD_ACK_MESSAGE };
  }

  const user = userRes.rows[0];
  if (!['ACTIVE', 'PENDING'].includes(user.status)) {
    return { message: FORGOT_PASSWORD_ACK_MESSAGE };
  }

  const rawToken = randomBytes(32).toString('hex');
  const tokenDigest = sha256Digest(rawToken);

  await withTransaction(async (client) => {
    await client.query(
      `
      UPDATE password_reset_tokens
      SET revoked_at = now(), updated_at = now(), version = version + 1
      WHERE user_id = $1 AND consumed_at IS NULL AND revoked_at IS NULL
      `,
      [user.id]
    );

    await client.query(
      `
      INSERT INTO password_reset_tokens (user_id, token_digest, expires_at)
      VALUES ($1, $2, now() + ($3 || ' minutes')::interval)
      `,
      [user.id, tokenDigest, String(PASSWORD_RESET_TTL_MINUTES)]
    );

    await client.query(
      `
      INSERT INTO audit_events (
        actor_user_id, action, resource_type, resource_id, request_id, outcome
      )
      VALUES ($1, 'PASSWORD_RESET_REQUESTED', 'USER', $1, $2, 'SUCCESS')
      `,
      [user.id, requestId ?? null]
    );
  });

  const template = buildPasswordResetEmail({
    displayName: user.display_name,
    resetToken: rawToken,
    expiresMinutes: PASSWORD_RESET_TTL_MINUTES,
  });

  await sendMail({
    to: user.email,
    ...template,
  });

  return { message: FORGOT_PASSWORD_ACK_MESSAGE };
}

/**
 * Complete password reset with a one-time token, Argon2id hashing, and session revocation.
 */
export async function resetPassword({ token, newPassword, requestId }) {
  await ensureAuthSchema();

  const tokenDigest = sha256Digest(token);

  return withTransaction(async (client) => {
    const tokenRes = await client.query(
      `
      SELECT
        prt.id, prt.user_id, prt.expires_at, prt.consumed_at, prt.revoked_at,
        u.status AS user_status
      FROM password_reset_tokens prt
      JOIN users u ON u.id = prt.user_id
      WHERE prt.token_digest = $1
      FOR UPDATE OF prt
      `,
      [tokenDigest]
    );

    if (tokenRes.rowCount === 0) {
      throw new ApiError(400, 'INVALID_OR_EXPIRED_TOKEN', 'Password reset token is invalid.');
    }

    const row = tokenRes.rows[0];
    if (row.consumed_at || row.revoked_at || new Date(row.expires_at) <= new Date()) {
      throw new ApiError(
        400,
        'INVALID_OR_EXPIRED_TOKEN',
        'Password reset token is invalid or has expired.'
      );
    }

    if (['BANNED', 'CLOSED'].includes(row.user_status)) {
      throw new ApiError(
        403,
        'ACCOUNT_RESTRICTED',
        'Password reset is not permitted for restricted accounts.'
      );
    }

    const passwordHash = await hashPassword(newPassword);

    await client.query(
      `
      UPDATE users
      SET
        password_hash = $2,
        access_version = access_version + 1,
        updated_at = now(),
        version = version + 1
      WHERE id = $1
      `,
      [row.user_id, passwordHash]
    );

    await client.query(
      `
      UPDATE password_reset_tokens
      SET consumed_at = now(), updated_at = now(), version = version + 1
      WHERE id = $1
      `,
      [row.id]
    );

    await client.query(
      `
      UPDATE sessions
      SET revoked_at = now(), revoke_reason = 'PASSWORD_RESET', updated_at = now(), version = version + 1
      WHERE user_id = $1 AND revoked_at IS NULL
      `,
      [row.user_id]
    );

    await client.query(
      `
      INSERT INTO audit_events (
        actor_user_id, action, resource_type, resource_id, request_id, outcome
      )
      VALUES ($1, 'PASSWORD_RESET_COMPLETED', 'USER', $1, $2, 'SUCCESS')
      `,
      [row.user_id, requestId ?? null]
    );

    return {
      message: 'Password has been reset successfully. Please sign in with your new password.',
    };
  });
}
