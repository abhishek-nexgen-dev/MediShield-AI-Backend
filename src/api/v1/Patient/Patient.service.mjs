import { createHash, randomBytes } from 'node:crypto';
import { withTransaction } from '../../../config/db.config.mjs';
import DOTENV from '../../../constant/dotenv.constant.mjs';
import { ApiError } from '../../../utils/ApiError.mjs';

const patientRequestsPerMinute = 60;
const requestIdPattern = /^req_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

const localLinks = `
  FROM hospital_patient_links l
  JOIN patients p ON p.id = l.patient_id
  WHERE l.hospital_id = $1
`;

const visibleLink = `l.archived_at IS NULL
    AND l.identity_status NOT IN ('MERGED', 'REJECTED')
    AND p.status NOT IN ('MERGED', 'ARCHIVED')
`;
const activeLinks = `${localLinks} AND ${visibleLink}`;

const summaryFields = `
  l.id, l.mrn, l.identity_status AS "identityStatus",
  coalesce(nullif(l.local_display_name, ''), nullif(p.display_name, ''),
           concat_ws(' ', p.given_name, p.family_name)) AS "displayName"
`;

async function withReceptionAccess({ auth, expectedHospitalId, requestId }, operation) {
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
    // Serialize requests per actor and hospital so concurrent requests share the same budget.
    const budgetKey = `reception-patient:${staff.hospitalId}:${userId}`;
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [budgetKey]);
    const count = await client.query(
      `SELECT count(*)::int AS total
       FROM audit_events
       WHERE actor_user_id = $1 AND hospital_id = $2
         AND action IN ('PATIENT_LOOKUP', 'PATIENT_DETAIL_READ', 'PATIENT_CREATE')
         AND occurred_at > statement_timestamp() - interval '1 minute'`,
      [userId, staff.hospitalId]
    );
    if (count.rows[0].total >= patientRequestsPerMinute) {
      throw new ApiError(429, 'RATE_LIMITED', 'Too many patient requests. Try again in a minute.', {
        retryable: true,
      });
    }

    const { action, reason, resourceId, data } = await operation(client, staff.hospitalId, userId);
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
              p.sex_at_birth AS "sexAtBirth",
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

function registrationId(hospitalId, actorId, key) {
  // RFC 9562 version 8 UUID derived only from opaque identifiers.
  const bytes = createHash('sha256')
    .update(`patient-registration:${hospitalId}:${actorId}:${key}`)
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function insertPatient(client, hospitalId, userId, id, profile, displayName) {
  const { givenName, familyName, dateOfBirth, birthDateEstimated, sexAtBirth, phone, email } =
    profile;
  const {
    rows: [person],
  } = await client.query(
    `INSERT INTO patients (given_name, family_name, date_of_birth, birth_date_estimated, sex_at_birth, is_synthetic)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [givenName, familyName, dateOfBirth, birthDateEstimated, sexAtBirth, DOTENV.DEMO_MODE]
  );
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const mrn = `MRN-${randomBytes(8).toString('hex').toUpperCase()}`;
    const {
      rows: [patient],
    } = await client.query(
      `INSERT INTO hospital_patient_links
         (id, hospital_id, patient_id, mrn, local_display_name, phone_e164, email, registered_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (hospital_id, mrn) DO NOTHING
       RETURNING id, mrn, identity_status AS "identityStatus", version`,
      [id, hospitalId, person.id, mrn, displayName, phone, email, userId]
    );
    if (patient) return { hospitalId, ...patient };
  }
  throw new ApiError(
    503,
    'REGISTRATION_UNAVAILABLE',
    'Could not assign a medical record number. Try again.',
    { retryable: true }
  );
}

export async function createPatient({ idempotencyKey, profile: input, ...context }) {
  const profile = {
    givenName: input.givenName.replace(/\s+/g, ' '),
    familyName: input.familyName?.replace(/\s+/g, ' ') ?? null,
    dateOfBirth: input.dateOfBirth ?? null,
    birthDateEstimated: input.birthDateEstimated ?? false,
    sexAtBirth: input.sexAtBirth ?? null,
    phone: input.phone ?? null,
    email: input.email ?? null,
  };
  const displayName = [profile.givenName, profile.familyName].filter(Boolean).join(' ');
  const result = await withReceptionAccess(context, async (client, hospitalId, userId) => {
    // All hospital registrations share this lock until the duplicate check and insert commit.
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `patient-registration:${hospitalId}`,
    ]);
    const id = registrationId(hospitalId, userId, idempotencyKey);
    const {
      rows: [prior],
    } = await client.query(
      `SELECT l.id, l.mrn, l.identity_status AS "identityStatus", l.version,
              l.registered_by AS "registeredBy", (${visibleLink}) AS visible,
              json_build_object(
                'givenName', p.given_name, 'familyName', p.family_name,
                'dateOfBirth', p.date_of_birth::text, 'birthDateEstimated', p.birth_date_estimated,
                'sexAtBirth', p.sex_at_birth, 'phone', l.phone_e164, 'email', l.email
              ) AS profile
       ${localLinks} AND l.id = $2`,
      [hospitalId, id]
    );
    if (prior) {
      const { registeredBy, visible, profile: saved, ...patient } = prior;
      const sameProfile = Object.entries(profile).every(([field, value]) => saved[field] === value);
      if (!visible || registeredBy !== userId || !sameProfile) {
        throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'This registration key is already in use.');
      }
      return {
        action: 'PATIENT_CREATE',
        reason: 'REPLAY',
        resourceId: id,
        data: { patient: { hospitalId, ...patient }, replayed: true },
      };
    }

    const { rows: candidates } = await client.query(
      `SELECT ${summaryFields}, p.date_of_birth::text AS "dateOfBirth"
       ${activeLinks}
         AND lower($2) IN (
           lower(regexp_replace(btrim(l.local_display_name), '[[:space:]]+', ' ', 'g')),
           lower(regexp_replace(btrim(p.display_name), '[[:space:]]+', ' ', 'g')),
           lower(regexp_replace(btrim(concat_ws(' ', p.given_name, p.family_name)), '[[:space:]]+', ' ', 'g'))
         )
         AND ($3::date IS NULL OR p.date_of_birth IS NULL OR p.date_of_birth = $3
              OR l.phone_e164 = $4 OR lower(l.email) = $5)
       ORDER BY l.id LIMIT 6`,
      [hospitalId, displayName, profile.dateOfBirth, profile.phone, profile.email]
    );
    if (candidates.length) {
      return {
        action: 'PATIENT_CREATE',
        reason: 'POSSIBLE_DUPLICATE',
        resourceId: null,
        data: {
          hospitalId,
          candidates: candidates.slice(0, 5),
          moreCandidates: candidates.length > 5,
        },
      };
    }

    const patient = await insertPatient(client, hospitalId, userId, id, profile, displayName);
    return {
      action: 'PATIENT_CREATE',
      reason: 'CREATED',
      resourceId: id,
      data: { patient, replayed: false },
    };
  });
  if (result.candidates) {
    throw new ApiError(
      409,
      'POSSIBLE_DUPLICATE',
      'Review possible matching patient records before registering.',
      {
        details: result,
      }
    );
  }
  return result;
}
