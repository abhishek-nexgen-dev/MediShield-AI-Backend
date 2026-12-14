import config from '../../../config/config.mjs';
import { query, withTransaction } from '../../../config/db.config.mjs';
import { indianMobile, sendWhatsAppTemplate } from './Fast2Sms.provider.mjs';
import { consentPurpose, contactDigest, jobType } from './WhatsApp.service.mjs';

async function destination(job) {
  return withTransaction(async (client) => {
    await client.query("SELECT set_config('medishield.hospital_id', $1, true)", [job.hospital_id]);
    const {
      rows: [record],
    } = await client.query(
      `SELECT l.phone_e164, c.scope->>'contactDigest' AS digest FROM hospital_patient_links l
       JOIN patients p ON p.id = l.patient_id
       JOIN hospitals h ON h.id = l.hospital_id AND h.status = 'ACTIVE'
       JOIN consents c ON c.hospital_id = l.hospital_id AND c.patient_link_id = l.id
       JOIN memberships m ON m.hospital_id = l.hospital_id AND m.id = $6 AND m.status = 'ACTIVE'
       JOIN roles r ON r.id = m.role_id AND r.code = 'RECEPTIONIST'
       JOIN users u ON u.id = m.user_id AND u.status = 'ACTIVE'
       JOIN background_jobs j ON j.hospital_id = l.hospital_id AND j.resource_id = l.id
       WHERE l.hospital_id = $1 AND l.id = $2 AND l.archived_at IS NULL AND p.status IN ('ACTIVE','PROVISIONAL')
         AND l.identity_status NOT IN ('MERGED','REJECTED')
         AND c.id = $3 AND c.purpose = $4 AND c.status = 'GRANTED' AND c.revoked_at IS NULL
         AND (c.valid_from IS NULL OR c.valid_from <= now()) AND (c.expires_at IS NULL OR c.expires_at > now())
         AND j.id = $5 AND j.status = 'RUNNING'`,
      [
        job.hospital_id,
        job.resource_id,
        job.safe_payload.consentId,
        consentPurpose,
        job.id,
        job.safe_payload.membershipId,
      ]
    );
    const mobile = indianMobile(record?.phone_e164);
    return mobile && record.digest === contactDigest(job.hospital_id, job.resource_id, mobile)
      ? mobile
      : null;
  });
}

export async function processWhatsAppJob(deliver = sendWhatsAppTemplate) {
  if (!config.whatsapp.enabled) return false;
  // A timed-out claim has an unknown provider outcome and must not be sent twice.
  await query(
    `UPDATE background_jobs SET status = 'FAILED', error_code = 'DISPATCH_UNCONFIRMED',
       finished_at = now(), lease_until = NULL
     WHERE job_type = $1 AND status = 'RUNNING' AND lease_until <= now()`,
    [jobType]
  );
  const {
    rows: [job],
  } = await query(
    `WITH claim AS (
       SELECT id FROM background_jobs WHERE job_type = $1 AND status = 'QUEUED'
         AND scheduled_at <= now() AND attempt_count < max_attempts
       ORDER BY scheduled_at, id LIMIT 1 FOR UPDATE SKIP LOCKED
     )
     UPDATE background_jobs j SET status = 'RUNNING', attempt_count = j.attempt_count + 1,
       started_at = now(), lease_until = now() + interval '1 minute'
     FROM claim WHERE j.id = claim.id RETURNING j.id,j.hospital_id,j.resource_id,j.safe_payload`,
    [jobType]
  );
  if (!job) return false;

  const number = await destination(job);
  const result = number
    ? await deliver({ number, kind: job.safe_payload.kind, jobId: job.id })
    : { error: 'RECIPIENT_INELIGIBLE' };
  const status = !number ? 'CANCELLED' : result.providerRequestId ? 'COMPLETED' : 'FAILED';
  await query(
    `UPDATE background_jobs SET status = $3, error_code = $4, finished_at = now(), lease_until = NULL,
       safe_payload = safe_payload || $5::jsonb
     WHERE id = $1 AND hospital_id = $2 AND status = 'RUNNING'`,
    [
      job.id,
      job.hospital_id,
      status,
      result.error ?? null,
      JSON.stringify(
        result.providerRequestId ? { providerRequestId: result.providerRequestId } : {}
      ),
    ]
  );
  return true;
}
