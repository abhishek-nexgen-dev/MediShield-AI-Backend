import { withTransaction } from '../../../config/db.config.mjs';
import { supabaseAdmin } from '../../../config/supabase.config.mjs';
import DOTENV from '../../../constant/dotenv.constant.mjs';
import { hashPassword } from '../../../utils/password.mjs';

const PLATFORM_ADMIN_ROLE_CODE = 'PLATFORM_ADMIN';
const BOOTSTRAP_LOCK_ID = 9021001;

/**
 * Optionally provision the Super Admin user in Supabase Auth when configured.
 *
 * @param {{ email: string, password: string, displayName: string, phoneE164?: string }} input
 * @returns {Promise<string | null>} Supabase user UUID if provisioned, else null
 */
async function syncSupabaseAuthUser({ email, password, displayName, phoneE164 }) {
  if (!supabaseAdmin) {
    return null;
  }

  const { data: created, error: createError } = await supabaseAdmin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    ...(phoneE164 ? { phone: phoneE164, phone_confirm: true } : {}),
    user_metadata: {
      display_name: displayName,
      role: PLATFORM_ADMIN_ROLE_CODE,
    },
  });

  if (!createError && created?.user?.id) {
    return created.user.id;
  }

  const isDuplicate =
    createError?.message?.toLowerCase().includes('already') || createError?.status === 422;

  if (!isDuplicate) {
    throw new Error(
      `Supabase Auth user creation failed: ${createError?.message ?? 'Unknown error'}`
    );
  }

  let page = 1;
  const perPage = 200;
  while (true) {
    const { data: listData, error: listError } = await supabaseAdmin.auth.admin.listUsers({
      page,
      perPage,
    });
    if (listError) {
      throw new Error(`Failed to look up existing Supabase Auth user: ${listError.message}`);
    }

    const match = listData.users.find((u) => u.email?.toLowerCase() === email.toLowerCase());
    if (match) {
      return match.id;
    }

    if (listData.users.length < perPage) {
      break;
    }
    page += 1;
  }

  return null;
}

/**
 * Ensure strictly ONE active `PLATFORM_ADMIN` (Super Admin) exists in PostgreSQL.
 * If an active Super Admin already exists, no new Super Admin is created.
 * If none exists and `.env` provides `SUPER_ADMIN_EMAIL` and `SUPER_ADMIN_PASSWORD`,
 * hashes the password with Argon2id (and syncs to Supabase Auth if configured),
 * creates the user, assigns `PLATFORM_ADMIN`, and records an audit event.
 *
 * @returns {Promise<{
 *   created: boolean,
 *   reason: 'ALREADY_EXISTS' | 'BOOTSTRAP_DISABLED' | 'MISSING_ENV_CREDENTIALS' | 'CREATED',
 *   userId?: string,
 *   email?: string,
 * }>}
 */
export async function ensureSuperAdminFromEnv() {
  if (!DOTENV.SUPER_ADMIN_AUTO_BOOTSTRAP) {
    return { created: false, reason: 'BOOTSTRAP_DISABLED' };
  }

  return withTransaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock($1)', [BOOTSTRAP_LOCK_ID]);

    const existingAdmin = await client.query(
      `
      SELECT pra.id, u.id AS user_id, u.email
      FROM platform_role_assignments pra
      JOIN roles r ON r.id = pra.role_id
      JOIN users u ON u.id = pra.user_id
      WHERE r.code = $1
        AND pra.revoked_at IS NULL
        AND u.status IN ('ACTIVE', 'PENDING')
      LIMIT 1
      `,
      [PLATFORM_ADMIN_ROLE_CODE]
    );

    if (existingAdmin.rowCount > 0) {
      return {
        created: false,
        reason: 'ALREADY_EXISTS',
        userId: existingAdmin.rows[0].user_id,
        email: existingAdmin.rows[0].email,
      };
    }

    const email = DOTENV.SUPER_ADMIN_EMAIL;
    const password = DOTENV.SUPER_ADMIN_PASSWORD;
    const displayName = DOTENV.SUPER_ADMIN_DISPLAY_NAME;
    const phoneE164 = DOTENV.SUPER_ADMIN_PHONE_E164;
    if (!email || !password) {
      return { created: false, reason: 'MISSING_ENV_CREDENTIALS' };
    }

    let roleResult = await client.query('SELECT id FROM roles WHERE code = $1 LIMIT 1', [
      PLATFORM_ADMIN_ROLE_CODE,
    ]);

    if (roleResult.rowCount === 0) {
      roleResult = await client.query(
        `
        INSERT INTO roles (code, name, scope, description)
        VALUES ($1, 'Super Admin', 'PLATFORM', 'Platform operations, no default clinical access')
        ON CONFLICT (code) DO UPDATE SET code = EXCLUDED.code
        RETURNING id
        `,
        [PLATFORM_ADMIN_ROLE_CODE]
      );
    }

    const roleId = roleResult.rows[0].id;
    const passwordHash = await hashPassword(password);
    const supabaseUserId = await syncSupabaseAuthUser({
      email,
      password,
      displayName,
      phoneE164,
    });

    let userResult = await client.query(
      'SELECT id, email FROM users WHERE lower(email) = lower($1) LIMIT 1',
      [email]
    );

    if (userResult.rowCount === 0) {
      userResult = await client.query(
        `
        INSERT INTO users (
          id,
          email,
          phone_e164,
          password_hash,
          display_name,
          status,
          email_verified_at
        )
        VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4, $5, 'ACTIVE', now())
        RETURNING id, email
        `,
        [supabaseUserId, email, phoneE164 ?? null, passwordHash, displayName]
      );
    } else {
      userResult = await client.query(
        `
        UPDATE users
        SET
          password_hash = COALESCE(password_hash, $2),
          status = 'ACTIVE',
          email_verified_at = COALESCE(email_verified_at, now()),
          updated_at = now(),
          version = version + 1
        WHERE id = $1
        RETURNING id, email
        `,
        [userResult.rows[0].id, passwordHash]
      );
    }

    const userId = userResult.rows[0].id;

    await client.query(
      `
      INSERT INTO platform_role_assignments (user_id, role_id, reason)
      VALUES ($1, $2, $3)
      ON CONFLICT DO NOTHING
      `,
      [userId, roleId, 'Initial sole Super Admin bootstrap from environment']
    );

    await client.query(
      `
      INSERT INTO audit_events (
        actor_user_id,
        action,
        resource_type,
        resource_id,
        outcome,
        reason_code,
        redacted_metadata
      )
      VALUES ($1, 'PLATFORM_ADMIN_BOOTSTRAP', 'USER', $1, 'SUCCESS', 'INITIAL_BOOTSTRAP', $2::jsonb)
      `,
      [
        userId,
        JSON.stringify({
          email,
          roleCode: PLATFORM_ADMIN_ROLE_CODE,
          source: supabaseUserId ? 'supabase_and_argon2_bootstrap' : 'env_argon2_bootstrap',
        }),
      ]
    );

    return {
      created: true,
      reason: 'CREATED',
      userId,
      email,
    };
  });
}

export default ensureSuperAdminFromEnv;
