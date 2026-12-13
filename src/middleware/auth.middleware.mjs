import { query } from '../config/db.config.mjs';
import { supabaseAdmin } from '../config/supabase.config.mjs';
import { ApiError } from '../utils/ApiError.mjs';
import { parseCookies } from '../utils/cookie.utils.mjs';
import { verifyAccessToken } from '../utils/jwt.utils.mjs';

/**
 * Resolve the authenticated user from either our signed JWT or Supabase Auth JWT.
 *
 * @param {string} token
 */
async function resolveTokenIdentity(token) {
  try {
    const payload = verifyAccessToken(token);
    if (payload.sub) {
      return {
        userId: String(payload.sub),
        email: typeof payload.email === 'string' ? payload.email : null,
        accessVersion:
          typeof payload.accessVersion === 'number' ? payload.accessVersion : undefined,
        staff: payload.contextType === 'STAFF' ? payload : null,
      };
    }
  } catch (jwtErr) {
    if (!supabaseAdmin) {
      throw jwtErr;
    }
  }

  if (supabaseAdmin) {
    const { data, error } = await supabaseAdmin.auth.getUser(token);
    if (!error && data?.user) {
      return {
        userId: data.user.id,
        email: data.user.email ?? null,
      };
    }
  }

  throw new ApiError(401, 'INVALID_TOKEN', 'Access token is invalid or expired.');
}

async function requireActiveStaffContext(identity, userId) {
  const { sid, hospitalId, membershipId, role, sessionVersion } = identity;
  if (!sid || !hospitalId || !membershipId || !Number.isInteger(sessionVersion)) {
    throw new ApiError(401, 'TOKEN_REVOKED', 'Please renew your hospital session.');
  }

  const result = await query(
    `
    SELECT s.hospital_id AS "hospitalId", s.membership_id AS "membershipId",
           h.code AS "hospitalCode", h.display_name AS "hospitalName", r.code AS role
    FROM sessions s
    JOIN hospitals h ON h.id = s.hospital_id
    JOIN memberships m ON m.id = s.membership_id AND m.hospital_id = h.id AND m.user_id = s.user_id
    JOIN roles r ON r.id = m.role_id
    WHERE s.id = $1 AND s.user_id = $2 AND s.hospital_id = $3 AND s.membership_id = $4
      AND s.context_type = 'STAFF' AND s.revoked_at IS NULL AND s.expires_at > now()
      AND s.user_access_version = $5 AND s.version = $7
      AND s.hospital_access_version = h.access_version AND s.membership_access_version = m.access_version
      AND h.status = 'ACTIVE' AND m.status = 'ACTIVE' AND r.code = $6
    `,
    [sid, userId, hospitalId, membershipId, identity.accessVersion, role, sessionVersion]
  );
  if (result.rowCount === 0) {
    throw new ApiError(401, 'TOKEN_REVOKED', 'The hospital session has been invalidated.');
  }
  return { contextType: 'STAFF', ...result.rows[0] };
}

/**
 * Verify Bearer JWT and hydrate `req.auth` from PostgreSQL.
 *
 * @type {import('express').RequestHandler}
 */
export async function requireAuth(req, _res, next) {
  try {
    const authHeader = req.get('authorization');
    let token = '';

    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.slice('Bearer '.length).trim();
    } else {
      const cookies = req.cookies ?? parseCookies(req.headers.cookie);
      token = cookies.accessToken?.trim() || '';
    }

    if (!token) {
      return next(new ApiError(401, 'UNAUTHORIZED', 'Missing or invalid Authorization token.'));
    }

    const identity = await resolveTokenIdentity(token);

    const userResult = await query(
      `
      SELECT id, email, phone_e164, display_name, status, access_version
      FROM users
      WHERE id = $1 OR ($2::text IS NOT NULL AND lower(email) = lower($2))
      LIMIT 1
      `,
      [identity.userId, identity.email]
    );

    if (userResult.rowCount === 0) {
      return next(new ApiError(401, 'ACCOUNT_NOT_PROVISIONED', 'User account is not provisioned.'));
    }

    const user = userResult.rows[0];
    if (user.status !== 'ACTIVE') {
      return next(new ApiError(403, 'ACCOUNT_INACTIVE', `Account status is ${user.status}.`));
    }

    if (
      identity.accessVersion !== undefined &&
      Number(user.access_version) !== identity.accessVersion
    ) {
      return next(
        new ApiError(401, 'TOKEN_REVOKED', 'Session has been invalidated. Please sign in again.')
      );
    }

    if (identity.staff) {
      const staffContext = await requireActiveStaffContext(identity.staff, user.id);
      req.auth = { user, platformRoles: [], staffContext, staffSessionId: identity.staff.sid };
      return next();
    }

    const rolesResult = await query(
      `
      SELECT r.code
      FROM platform_role_assignments pra
      JOIN roles r ON r.id = pra.role_id
      WHERE pra.user_id = $1
        AND pra.revoked_at IS NULL
      `,
      [user.id]
    );

    req.auth = {
      user,
      platformRoles: rolesResult.rows.map((r) => r.code),
    };

    return next();
  } catch (err) {
    return next(err);
  }
}

/**
 * Require at least one of the specified platform role codes (e.g. `PLATFORM_ADMIN`).
 *
 * @param {...string} allowedRoles
 * @returns {import('express').RequestHandler}
 */
export function requirePlatformRole(...allowedRoles) {
  return (req, _res, next) => {
    if (!req.auth) {
      return next(new ApiError(401, 'UNAUTHORIZED', 'Authentication is required.'));
    }

    const hasRole = allowedRoles.some((role) => req.auth.platformRoles.includes(role));
    if (!hasRole) {
      return next(
        new ApiError(403, 'FORBIDDEN', 'You do not have permission to access this resource.')
      );
    }

    return next();
  };
}
