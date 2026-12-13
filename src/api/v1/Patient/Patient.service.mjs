import { withTransaction } from '../../../config/db.config.mjs';
import { ApiError } from '../../../utils/ApiError.mjs';

const lookupsPerMinute = 60;
const requestIdPattern = /^req_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

const activeLinks = `
  FROM hospital_patient_links l
  JOIN patients p ON p.id = l.patient_id
  WHERE l.hospital_id = $1 AND l.archived_at IS NULL
    AND l.identity_status NOT IN ('MERGED', 'REJECTED')
    AND p.status NOT IN ('MERGED', 'ARCHIVED')
`;

const summaryFields = `
  l.id, l.mrn, l.identity_status AS "identityStatus",
  coalesce(nullif(l.local_display_name, ''), nullif(p.display_name, ''),
           concat_ws(' ', p.given_name, p.family_name)) AS "displayName"
`;

async function withReceptionAccess({ auth, expectedHospitalId, requestId }, read) {
  const staff = auth?.staffContext;
  if (staff?.role !== 'RECEPTIONIST') {
    throw new ApiError(403, 'FORBIDDEN', 'An active reception assignment is required.');
  }
  if (expectedHospitalId && expectedHospitalId !== staff.hospitalId) {
    throw new ApiError(409, 'HOSPITAL_CONTEXT_CHANGED', 'The selected hospital has changed.');
  }

  return withTransaction(async (client) => {
    const userId = auth.user.id;
    await client.query("SELECT set_config('medishield.hospital_id', $1, true)", [staff.hospitalId]);
    // Serialize reads per actor and hospital so concurrent requests share the same budget.
    const budgetKey = `reception-patient:${staff.hospitalId}:${userId}`;
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [budgetKey]);
    const count = await client.query(
      `SELECT count(*)::int AS total
       FROM audit_events
       WHERE actor_user_id = $1 AND hospital_id = $2
         AND action IN ('PATIENT_LOOKUP', 'PATIENT_DETAIL_READ')
         AND occurred_at > statement_timestamp() - interval '1 minute'`,
      [userId, staff.hospitalId]
    );
    if (count.rows[0].total >= lookupsPerMinute) {
      throw new ApiError(429, 'RATE_LIMITED', 'Too many patient requests. Try again in a minute.', {
        retryable: true,
      });
    }

    const { action, reason, resourceId, data } = await read(client, staff.hospitalId);
    await client.query(
      `INSERT INTO audit_events (
         hospital_id, actor_user_id, actor_membership_id, action, resource_type,
         resource_id, request_id, outcome, reason_code, occurred_at
       )
       VALUES ($1, $2, $3, $4, 'HOSPITAL_PATIENT_LINK', $5, $6, 'SUCCESS', $7, statement_timestamp())`,
      [
        staff.hospitalId,
        userId,
        staff.membershipId,
        action,
        resourceId,
        requestIdPattern.test(requestId ?? '') ? requestId : null,
        reason,
      ]
    );
    return data;
  });
}

export function lookupPatient({ identifierType, identifier, ...context }) {
  return withReceptionAccess(context, async (client, hospitalId) => {
    const filter = identifierType === 'PATIENT_ID' ? 'l.id = $2' : 'lower(l.mrn) = lower($2)';
    const { rows } = await client.query(
      `SELECT ${summaryFields} ${activeLinks} AND ${filter} LIMIT 2`,
      [hospitalId, identifier]
    );
    const candidate = rows.length === 1 ? rows[0] : null;
    const matchStatus = rows.length > 1 ? 'AMBIGUOUS' : candidate ? 'CANDIDATE' : 'NO_MATCH';
    return {
      action: 'PATIENT_LOOKUP',
      reason: matchStatus,
      resourceId: candidate?.id ?? null,
      data: { hospitalId, matchStatus, candidates: candidate ? [candidate] : [] },
    };
  });
}

export async function getPatient({ patientId, ...context }) {
  const data = await withReceptionAccess(context, async (client, hospitalId) => {
    const { rows } = await client.query(
      `SELECT ${summaryFields},
              p.date_of_birth::text AS "dateOfBirth",
              p.birth_date_estimated AS "birthDateEstimated",
              p.status AS "patientStatus",
              l.phone_e164 AS phone, l.email
       ${activeLinks} AND l.id = $2`,
      [hospitalId, patientId]
    );
    const patient = rows[0];
    return {
      action: 'PATIENT_DETAIL_READ',
      reason: patient ? 'FOUND' : 'NO_MATCH',
      resourceId: patient?.id ?? null,
      data: patient ? { hospitalId, ...patient } : null,
    };
  });
  if (!data) throw new ApiError(404, 'PATIENT_NOT_FOUND', 'Patient record not found.');
  return data;
}
