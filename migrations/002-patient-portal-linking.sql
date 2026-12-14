ALTER TABLE auth_challenges ADD COLUMN IF NOT EXISTS recipient_email text;
ALTER TABLE invitations ADD COLUMN IF NOT EXISTS patient_link_id uuid;
ALTER TABLE portal_link_requests ADD COLUMN IF NOT EXISTS evidence_reference text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'invitations'::regclass AND conname = 'fk_portal_invitation_patient'
  ) THEN
    ALTER TABLE invitations ADD CONSTRAINT fk_portal_invitation_patient
      FOREIGN KEY (hospital_id, patient_link_id) REFERENCES hospital_patient_links (hospital_id, id) ON DELETE RESTRICT;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS ix_portal_verification_recipient
  ON auth_challenges (recipient_email, created_at) WHERE purpose = 'PATIENT_PORTAL_EMAIL';
CREATE INDEX IF NOT EXISTS ix_portal_invitation_patient
  ON invitations (hospital_id, patient_link_id, created_at) WHERE purpose = 'PORTAL_LINK';
CREATE INDEX IF NOT EXISTS ix_portal_link_request_user ON portal_link_requests (user_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS ix_portal_link_user ON patient_portal_links (user_id, id);
CREATE INDEX IF NOT EXISTS ix_portal_public_budget
  ON audit_events (ip_hash, action, occurred_at) WHERE action IN ('PORTAL_SIGNUP_ATTEMPT', 'PORTAL_VERIFY_ATTEMPT', 'PORTAL_LOGIN_ATTEMPT');

DROP POLICY IF EXISTS portal_request_owner_read ON portal_link_requests;
CREATE POLICY portal_request_owner_read ON portal_link_requests FOR SELECT
  USING (user_id = nullif(current_setting('medishield.portal_user_id', true), '')::uuid);

DROP POLICY IF EXISTS portal_link_owner_read ON patient_portal_links;
CREATE POLICY portal_link_owner_read ON patient_portal_links FOR SELECT
  USING (user_id = nullif(current_setting('medishield.portal_user_id', true), '')::uuid);

DROP POLICY IF EXISTS portal_local_record_owner_read ON hospital_patient_links;
CREATE POLICY portal_local_record_owner_read ON hospital_patient_links FOR SELECT USING (
  EXISTS (
    SELECT 1 FROM patient_portal_links pl
    WHERE pl.hospital_id = hospital_patient_links.hospital_id AND pl.patient_link_id = hospital_patient_links.id
      AND pl.user_id = nullif(current_setting('medishield.portal_user_id', true), '')::uuid
      AND pl.status = 'ACTIVE' AND pl.revoked_at IS NULL
  )
);

INSERT INTO permissions (code, description)
VALUES ('PATIENT_PORTAL_REVIEW', 'Verify a local patient identity and review the hospital portal link')
ON CONFLICT (code) DO NOTHING;
