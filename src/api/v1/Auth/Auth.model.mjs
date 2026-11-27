import { pool } from '../../../config/db.config.mjs';
import { ensureHospitalSchema } from '../Hospital/Hospital.model.mjs';

let authSchemaPromise = null;

/**
 * Ensure authentication tables (`sessions`, `password_reset_tokens`) exist
 * using `CREATE TABLE IF NOT EXISTS`.
 */
export async function ensureAuthSchema() {
  if (authSchemaPromise) {
    return authSchemaPromise;
  }

  authSchemaPromise = (async () => {
    await ensureHospitalSchema();

    await pool.query(`
      CREATE TABLE IF NOT EXISTS sessions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL REFERENCES users(id),
        hospital_id uuid REFERENCES hospitals(id),
        membership_id uuid,
        context_type text NOT NULL CHECK (context_type IN ('PLATFORM', 'STAFF', 'PATIENT', 'CAREGIVER', 'REFERRAL')),
        refresh_token_digest bytea NOT NULL UNIQUE,
        token_family_id uuid NOT NULL,
        user_access_version bigint NOT NULL,
        hospital_access_version bigint,
        membership_access_version bigint,
        ip_hash bytea,
        user_agent text,
        mfa_verified_at timestamptz,
        last_seen_at timestamptz,
        expires_at timestamptz NOT NULL,
        revoked_at timestamptz,
        revoke_reason text,
        CHECK ((context_type = 'STAFF' AND hospital_id IS NOT NULL AND membership_id IS NOT NULL) OR (context_type <> 'STAFF' AND membership_id IS NULL)),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        version integer NOT NULL DEFAULT 1 CHECK (version > 0)
      );

      CREATE INDEX IF NOT EXISTS ix_sessions_user_active
        ON sessions (user_id, expires_at DESC)
        WHERE revoked_at IS NULL;

      CREATE TABLE IF NOT EXISTS password_reset_tokens (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL REFERENCES users(id),
        token_digest bytea NOT NULL UNIQUE,
        expires_at timestamptz NOT NULL,
        consumed_at timestamptz,
        revoked_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        version integer NOT NULL DEFAULT 1 CHECK (version > 0)
      );

      CREATE INDEX IF NOT EXISTS ix_password_reset_tokens_user_active
        ON password_reset_tokens (user_id, expires_at DESC)
        WHERE consumed_at IS NULL AND revoked_at IS NULL;
    `);

    console.log('[db] Auth schema tables verified/created: sessions, password_reset_tokens');
  })().catch((err) => {
    authSchemaPromise = null;
    throw err;
  });

  return authSchemaPromise;
}

export default ensureAuthSchema;
