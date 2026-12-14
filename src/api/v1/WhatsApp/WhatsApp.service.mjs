import { createHmac } from 'node:crypto';
import config from '../../../config/config.mjs';
import { withTransaction } from '../../../config/db.config.mjs';
import { ApiError } from '../../../utils/ApiError.mjs';
import { indianMobile } from './Fast2Sms.provider.mjs';

export const consentPurpose = 'WHATSAPP_NOTIFICATIONS';
export const jobType = 'PATIENT_WHATSAPP';

export function contactDigest(hospitalId, patientId, mobile) {
  if (!config.whatsapp.contactHmacKey || !mobile) return null;
  return createHmac('sha256', config.whatsapp.contactHmacKey)
    .update(`${hospitalId}:${patientId}:${mobile}`)
    .digest('hex');
}

async function forPatient({ auth, hospitalHeader, patientId }, operation) {
  const staff = auth?.staffContext;
  if (staff?.role !== 'RECEPTIONIST') {
    throw new ApiError(403, 'SCOPE_DENIED', 'This action requires an active reception assignment.');
  }
  const { hospitalId } = staff;
  if (hospitalHeader && hospitalHeader !== hospitalId) {
    throw new ApiError(409, 'HOSPITAL_CONTEXT_CHANGED', 'The selected hospital has changed.');
  }
  return withTransaction(async (client) => {
    await client.query("SELECT set_config('medishield.hospital_id', $1, true)", [hospitalId]);
    const {
      rows: [patient],
    } = await client.query(
      `SELECT l.phone_e164 FROM hospital_patient_links l JOIN patients p ON p.id = l.patient_id
       WHERE l.hospital_id = $1 AND l.id = $2 AND l.archived_at IS NULL
         AND l.identity_status NOT IN ('MERGED','REJECTED') AND p.status IN ('ACTIVE','PROVISIONAL')
       FOR UPDATE OF l`,
      [hospitalId, patientId]
    );
    if (!patient) throw new ApiError(404, 'PATIENT_NOT_FOUND', 'Patient record not found.');
    const mobile = indianMobile(patient.phone_e164);
    return {
      hospitalId,
      ...(await operation(client, {
        hospitalId,
        patientId,
        mobile,
        digest: contactDigest(hospitalId, patientId, mobile),
        userId: auth.user.id,
        membershipId: staff.membershipId,
      })),
    };
  });
}

async function currentConsent(client, { hospitalId, patientId, digest }) {
  if (!digest) return null;
  const {
    rows: [consent],
  } = await client.query(
    `SELECT id FROM consents WHERE hospital_id = $1 AND patient_link_id = $2
       AND purpose = $3 AND status = 'GRANTED' AND revoked_at IS NULL AND scope->>'contactDigest' = $4
       AND (valid_from IS NULL OR valid_from <= now()) AND (expires_at IS NULL OR expires_at > now())
     ORDER BY created_at DESC, id DESC LIMIT 1`,
    [hospitalId, patientId, consentPurpose, digest]
  );
  return consent ?? null;
}

function requireConfigured() {
  if (!config.whatsapp.enabled)
    throw new ApiError(503, 'WHATSAPP_DISABLED', 'WhatsApp delivery is disabled.');
}

const jobFields = `id, safe_payload->>'kind' AS kind, status, scheduled_at AS "scheduledAt",
  error_code AS "errorCode", safe_payload->>'providerRequestId' AS "providerRequestId"`;

export function getWhatsApp(context) {
  return forPatient(context, async (client, recipient) => {
    const consent = await currentConsent(client, recipient);
    const { rows: messages } = await client.query(
      `SELECT ${jobFields} FROM background_jobs WHERE hospital_id = $1 AND resource_id = $2 AND job_type = $3
       ORDER BY created_at DESC, id DESC LIMIT 20`,
      [recipient.hospitalId, recipient.patientId, jobType]
    );
    return {
      enabled: config.whatsapp.enabled,
      supportedMobile: Boolean(recipient.mobile),
      optedIn: Boolean(consent),
      messages,
    };
  });
}

export function setConsent(context, granted) {
  return forPatient(context, async (client, recipient) => {
    const { hospitalId, patientId, digest, userId } = recipient;
    if (granted) {
      requireConfigured();
      if (!digest)
        throw new ApiError(
          422,
          'WHATSAPP_INVALID_MOBILE',
          'The patient needs an Indian mobile number.'
        );
      if (await currentConsent(client, recipient)) return { optedIn: true };
    }

    const { rows: revoked } = await client.query(
      `UPDATE consents SET status = 'REVOKED', revoked_at = now()
       WHERE hospital_id = $1 AND patient_link_id = $2 AND purpose = $3 AND status = 'GRANTED'
       RETURNING id`,
      [hospitalId, patientId, consentPurpose]
    );
    if (revoked.length) {
      await client.query(
        `INSERT INTO consent_events (hospital_id,consent_id,event_type,actor_id)
         SELECT $1, id, 'REVOKED', $3 FROM unnest($2::uuid[]) AS id`,
        [hospitalId, revoked.map(({ id }) => id), userId]
      );
    }
    await client.query(
      `UPDATE background_jobs SET status = 'CANCELLED', error_code = 'CONSENT_CHANGED', finished_at = now()
       WHERE hospital_id = $1 AND resource_id = $2 AND job_type = $3 AND status = 'QUEUED'`,
      [hospitalId, patientId, jobType]
    );
    if (!granted) return { optedIn: false };
    const {
      rows: [consent],
    } = await client.query(
      `INSERT INTO consents (hospital_id,patient_link_id,purpose,scope,status,valid_from,provenance,recorded_by)
       VALUES ($1,$2,$3,json_build_object('contactDigest',$4::text),'GRANTED',now(),'RECEPTION_CONFIRMED',$5)
       RETURNING id`,
      [hospitalId, patientId, consentPurpose, digest, userId]
    );
    await client.query(
      `INSERT INTO consent_events (hospital_id,consent_id,event_type,actor_id) VALUES ($1,$2,'GRANTED',$3)`,
      [hospitalId, consent.id, userId]
    );
    return { optedIn: true };
  });
}

export function queueMessage(context, { kind, scheduledAt, idempotencyKey }) {
  return forPatient(context, async (client, recipient) => {
    const { hospitalId, patientId, membershipId } = recipient;
    const key = `whatsapp:${hospitalId}:${patientId}:${idempotencyKey}`;
    const {
      rows: [existing],
    } = await client.query(
      `SELECT ${jobFields} FROM background_jobs WHERE hospital_id = $1 AND job_key = $2 AND job_type = $3`,
      [hospitalId, key, jobType]
    );
    if (existing) {
      if (
        existing.kind !== kind ||
        (scheduledAt && existing.scheduledAt.toISOString() !== scheduledAt)
      ) {
        throw new ApiError(
          409,
          'IDEMPOTENCY_CONFLICT',
          'This message key was used for a different request.'
        );
      }
      return { message: existing, replayed: true };
    }
    requireConfigured();
    const consent = await currentConsent(client, recipient);
    if (!consent)
      throw new ApiError(
        409,
        'WHATSAPP_CONSENT_REQUIRED',
        'Record WhatsApp opt-in for the patient’s current mobile number.'
      );
    if (scheduledAt && new Date(scheduledAt) <= new Date()) {
      throw new ApiError(422, 'REMINDER_TIME_PAST', 'Choose a future time for the reminder.');
    }
    const {
      rows: [message],
    } = await client.query(
      `INSERT INTO background_jobs (hospital_id,job_type,job_key,resource_id,safe_payload,max_attempts,scheduled_at)
       VALUES ($1,$2,$3,$4,$5::jsonb,1,coalesce($6::timestamptz,now())) RETURNING ${jobFields}`,
      [
        hospitalId,
        jobType,
        key,
        patientId,
        JSON.stringify({ kind, consentId: consent.id, membershipId }),
        scheduledAt ?? null,
      ]
    );
    return { message, replayed: false };
  });
}

export function cancelMessage(context, messageId) {
  return forPatient(context, async (client, { hospitalId, patientId }) => {
    const {
      rows: [message],
    } = await client.query(
      `UPDATE background_jobs SET status = 'CANCELLED', finished_at = now()
       WHERE hospital_id = $1 AND resource_id = $2 AND id = $3 AND job_type = $4 AND status = 'QUEUED'
       RETURNING ${jobFields}`,
      [hospitalId, patientId, messageId, jobType]
    );
    if (message) return { message };
    const {
      rows: [existing],
    } = await client.query(
      `SELECT ${jobFields} FROM background_jobs WHERE hospital_id = $1 AND resource_id = $2 AND id = $3 AND job_type = $4`,
      [hospitalId, patientId, messageId, jobType]
    );
    if (!existing) throw new ApiError(404, 'MESSAGE_NOT_FOUND', 'Message not found.');
    if (existing.status !== 'CANCELLED')
      throw new ApiError(409, 'MESSAGE_ALREADY_STARTED', 'Dispatch has already started.');
    return { message: existing };
  });
}
