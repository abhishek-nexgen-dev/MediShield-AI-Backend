import { pool } from '../../../config/db.config.mjs';

let schemaPromise = null;

/**
 * Ensure all hospital onboarding tables exist using `CREATE TABLE IF NOT EXISTS`.
 * Relies on the active PostgreSQL `search_path` configured in `db.config.mjs`.
 */
export async function ensureHospitalSchema() {
  if (schemaPromise) {
    return schemaPromise;
  }

  schemaPromise = (async () => {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        email text,
        phone_e164 text,
        password_hash text,
        display_name text NOT NULL,
        given_name text,
        family_name text,
        avatar_storage_key text,
        status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'ACTIVE', 'SUSPENDED', 'BANNED', 'CLOSED')),
        email_verified_at timestamptz,
        phone_verified_at timestamptz,
        last_login_at timestamptz,
        access_version bigint NOT NULL DEFAULT 1 CHECK (access_version > 0),
        locale text NOT NULL DEFAULT 'en',
        CHECK (email IS NOT NULL OR phone_e164 IS NOT NULL),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        version integer NOT NULL DEFAULT 1 CHECK (version > 0)
      );

      CREATE UNIQUE INDEX IF NOT EXISTS uq_users_email ON users (lower(email)) WHERE email IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS uq_users_phone ON users (phone_e164) WHERE phone_e164 IS NOT NULL;

      CREATE TABLE IF NOT EXISTS roles (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        code text NOT NULL UNIQUE,
        name text NOT NULL,
        scope text NOT NULL CHECK (scope IN ('PLATFORM', 'HOSPITAL', 'PORTAL', 'SERVICE')),
        description text,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        version integer NOT NULL DEFAULT 1 CHECK (version > 0)
      );

      INSERT INTO roles (code, name, scope, description) VALUES
        ('PLATFORM_ADMIN', 'Super Admin', 'PLATFORM', 'Platform operations, no default clinical access'),
        ('HOSPITAL_ADMIN', 'Hospital Admin', 'HOSPITAL', 'Hospital setup and staff operations'),
        ('RECEPTIONIST', 'Receptionist', 'HOSPITAL', 'Scoped intake and administrative queue'),
        ('WARD_STAFF', 'Ward Staff', 'HOSPITAL', 'Assigned non-clinical tasks'),
        ('DOCTOR', 'Doctor', 'HOSPITAL', 'Assigned clinical care'),
        ('NURSE', 'Nurse', 'HOSPITAL', 'Assigned nursing care'),
        ('LAB_TECH', 'Lab Technician', 'HOSPITAL', 'Assigned report verification')
      ON CONFLICT (code) DO NOTHING;

      CREATE TABLE IF NOT EXISTS hospital_applications (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        legal_name text NOT NULL,
        display_name text,
        business_reference text,
        normalized_business_reference text,
        registration_authority text,
        contact_name text,
        contact_email text NOT NULL,
        contact_phone text,
        requested_role text NOT NULL DEFAULT 'HOSPITAL_ADMIN',
        address_line1 text,
        address_line2 text,
        city text NOT NULL,
        state text,
        postal_code text,
        country_code char(2) NOT NULL DEFAULT 'IN',
        timezone text NOT NULL DEFAULT 'Asia/Kolkata',
        status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SUBMITTED', 'UNDER_REVIEW', 'NEEDS_CHANGES', 'APPROVED', 'REJECTED', 'WITHDRAWN', 'PROVISIONED')),
        submitted_at timestamptz,
        decided_at timestamptz,
        deleted_at timestamptz,
        created_by uuid NOT NULL REFERENCES users(id),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        version integer NOT NULL DEFAULT 1 CHECK (version > 0)
      );

      ALTER TABLE hospital_applications
        ADD COLUMN IF NOT EXISTS requested_role text NOT NULL DEFAULT 'HOSPITAL_ADMIN',
        ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

      CREATE UNIQUE INDEX IF NOT EXISTS uq_open_hospital_application
        ON hospital_applications (normalized_business_reference)
        WHERE normalized_business_reference IS NOT NULL
          AND status IN ('DRAFT', 'SUBMITTED', 'UNDER_REVIEW', 'NEEDS_CHANGES', 'APPROVED');

      CREATE TABLE IF NOT EXISTS hospitals (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        application_id uuid UNIQUE REFERENCES hospital_applications(id),
        code text NOT NULL UNIQUE,
        legal_name text NOT NULL,
        display_name text NOT NULL,
        business_reference text,
        registration_authority text,
        contact_email text,
        contact_phone text,
        website_url text,
        address_line1 text,
        address_line2 text,
        city text,
        state text,
        postal_code text,
        country_code char(2) NOT NULL DEFAULT 'IN',
        timezone text NOT NULL DEFAULT 'Asia/Kolkata',
        status text NOT NULL DEFAULT 'SETUP_PENDING' CHECK (status IN ('SETUP_PENDING', 'ACTIVE', 'RESTRICTED', 'SUSPENDED', 'ARCHIVED')),
        access_version bigint NOT NULL DEFAULT 1 CHECK (access_version > 0),
        activated_at timestamptz,
        archived_at timestamptz,
        created_by uuid REFERENCES users(id),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        version integer NOT NULL DEFAULT 1 CHECK (version > 0)
      );

      CREATE TABLE IF NOT EXISTS onboarding_reviews (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        application_id uuid NOT NULL REFERENCES hospital_applications(id),
        reviewer_id uuid NOT NULL REFERENCES users(id),
        decision text NOT NULL CHECK (decision IN ('UNDER_REVIEW', 'NEEDS_CHANGES', 'APPROVED', 'REJECTED')),
        reason text NOT NULL,
        application_version integer NOT NULL CHECK (application_version > 0),
        checklist jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS hospital_status_history (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        hospital_id uuid NOT NULL REFERENCES hospitals(id),
        previous_status text NOT NULL,
        new_status text NOT NULL,
        reason text NOT NULL,
        actor_id uuid NOT NULL REFERENCES users(id),
        effective_at timestamptz NOT NULL DEFAULT now(),
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (hospital_id, id)
      );

      CREATE TABLE IF NOT EXISTS hospital_settings (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        hospital_id uuid NOT NULL REFERENCES hospitals(id),
        setting_key text NOT NULL,
        value jsonb NOT NULL DEFAULT '{}'::jsonb,
        updated_by uuid REFERENCES users(id),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        version integer NOT NULL DEFAULT 1 CHECK (version > 0),
        UNIQUE (hospital_id, setting_key)
      );

      CREATE TABLE IF NOT EXISTS memberships (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        hospital_id uuid NOT NULL REFERENCES hospitals(id),
        user_id uuid NOT NULL REFERENCES users(id),
        role_id uuid NOT NULL REFERENCES roles(id),
        employee_code text,
        job_title text,
        status text NOT NULL DEFAULT 'INVITED' CHECK (status IN ('INVITED', 'PENDING_VERIFICATION', 'ACTIVE', 'SUSPENDED', 'REVOKED')),
        access_version bigint NOT NULL DEFAULT 1 CHECK (access_version > 0),
        joined_at timestamptz,
        ended_at timestamptz,
        created_by uuid REFERENCES users(id),
        UNIQUE (hospital_id, id, user_id),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        version integer NOT NULL DEFAULT 1 CHECK (version > 0),
        UNIQUE (hospital_id, id)
      );

      CREATE UNIQUE INDEX IF NOT EXISTS uq_current_membership
        ON memberships (hospital_id, user_id, role_id)
        WHERE status <> 'REVOKED';

      CREATE TABLE IF NOT EXISTS audit_events (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        hospital_id uuid REFERENCES hospitals(id),
        actor_user_id uuid REFERENCES users(id),
        actor_membership_id uuid,
        actor_device_id uuid,
        action text NOT NULL,
        resource_type text NOT NULL,
        resource_id uuid,
        request_id text,
        outcome text NOT NULL,
        reason_code text,
        ip_hash bytea,
        occurred_at timestamptz NOT NULL DEFAULT now(),
        redacted_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      );
    `);

    console.log(
      '[db] Hospital schema tables verified/created: users, roles, hospital_applications, hospitals, onboarding_reviews, hospital_status_history, hospital_settings, memberships, audit_events'
    );
  })().catch((err) => {
    schemaPromise = null;
    throw err;
  });

  return schemaPromise;
}

export default ensureHospitalSchema;
