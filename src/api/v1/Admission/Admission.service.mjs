import { createHash, createHmac, randomUUID } from 'node:crypto';
import config from '../../../config/config.mjs';
import { withTransaction } from '../../../config/db.config.mjs';
import { ApiError } from '../../../utils/ApiError.mjs';

const queueFields = `
  q.id, q.version, q.status, q.patient_link_id AS "patientId", q.requested_ward_id AS "wardId",
  w.name AS "wardName", l.mrn, coalesce(l.local_display_name, p.display_name,
  concat_ws(' ', p.given_name, p.family_name)) AS "patientName"`;

export async function scoped({ auth, expectedHospitalId }, role, action) {
  const staff = auth?.staffContext;
  if (staff?.role !== role)
    throw new ApiError(403, 'SCOPE_DENIED', 'This operation requires the assigned staff role.');
  if (expectedHospitalId && expectedHospitalId !== staff.hospitalId) {
    throw new ApiError(409, 'HOSPITAL_CONTEXT_CHANGED', 'The selected hospital has changed.');
  }
  return withTransaction(async (client) => {
    await client.query("SELECT set_config('medishield.hospital_id', $1, true)", [staff.hospitalId]);
    return { hospitalId: staff.hospitalId, ...(await action(client, staff, auth.user.id)) };
  });
}

export async function audit(client, staff, userId, action, resourceType, resourceId, requestId) {
  await client.query(
    `INSERT INTO audit_events (hospital_id, actor_user_id, actor_membership_id, action,
      resource_type, resource_id, request_id, outcome)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'SUCCESS')`,
    [staff.hospitalId, userId, staff.membershipId, action, resourceType, resourceId, requestId]
  );
}

async function lockPatient(client, hospitalId, patientId) {
  const {
    rows: [patient],
  } = await client.query(
    `SELECT p.status FROM hospital_patient_links l JOIN patients p ON p.id = l.patient_id
     WHERE l.hospital_id = $1 AND l.id = $2 AND l.archived_at IS NULL
       AND l.identity_status NOT IN ('MERGED','REJECTED') AND p.status NOT IN ('MERGED','ARCHIVED')
     FOR UPDATE OF l, p`,
    [hospitalId, patientId]
  );
  if (!patient) throw new ApiError(404, 'PATIENT_NOT_FOUND', 'Patient record not found.');
  if (patient.status === 'DECEASED') {
    throw new ApiError(422, 'PATIENT_INELIGIBLE', 'This patient record cannot be admitted.');
  }
}

async function requireNoActiveAdmission(client, hospitalId, patientId) {
  const {
    rows: [prior],
  } = await client.query(
    `SELECT id FROM admissions WHERE hospital_id = $1 AND patient_link_id = $2
       AND status IN ('ACTIVE','DISCHARGE_PENDING') AND encounter_type IN ('INPATIENT','EMERGENCY') LIMIT 1`,
    [hospitalId, patientId]
  );
  if (prior)
    throw new ApiError(
      409,
      'ACTIVE_ADMISSION_EXISTS',
      'This patient already has an active admission.'
    );
}

// A doctor may decide or authorize use of the decision only while assigned to this ward.
const activeDoctor = `
  m.status = 'ACTIVE' AND r.code = 'DOCTOR' AND u.status = 'ACTIVE'
  AND EXISTS (
    SELECT 1 FROM care_assignments c
    WHERE c.hospital_id = m.hospital_id AND c.membership_id = m.id AND c.ward_id = w.id
      AND c.starts_at <= now() AND (c.ends_at IS NULL OR c.ends_at > now())
  )`;

export function requestAdmission({ patientId, wardId, ...context }) {
  return scoped(context, 'RECEPTIONIST', async (client, staff, userId) => {
    const { hospitalId } = staff;
    await lockPatient(client, hospitalId, patientId);
    await requireNoActiveAdmission(client, hospitalId, patientId);
    const {
      rows: [existing],
    } = await client.query(
      `SELECT id, status, requested_ward_id AS "wardId" FROM reception_queue
       WHERE hospital_id = $1 AND patient_link_id = $2 AND requested_ward_id IS NOT NULL
         AND status IN ('IN_REVIEW','APPROVED') LIMIT 1`,
      [hospitalId, patientId]
    );
    if (existing) {
      if (existing.wardId === wardId) return { request: existing, replayed: true };
      throw new ApiError(
        409,
        'OPEN_VISIT_EXISTS',
        'This patient already has an admission request for another ward.'
      );
    }

    const {
      rows: [assignment],
    } = await client.query(
      `SELECT w.department_id, m.id AS doctor_id FROM wards w
       JOIN departments d ON d.hospital_id = w.hospital_id AND d.id = w.department_id AND d.active
       JOIN memberships m ON m.hospital_id = w.hospital_id
       JOIN roles r ON r.id = m.role_id JOIN users u ON u.id = m.user_id
       WHERE w.hospital_id = $1 AND w.id = $2 AND w.active AND ${activeDoctor}
       ORDER BY m.id LIMIT 1`,
      [hospitalId, wardId]
    );
    if (!assignment)
      throw new ApiError(
        422,
        'NO_ASSIGNED_DOCTOR',
        'An active doctor assigned to the selected ward is required.'
      );
    const {
      rows: [request],
    } = await client.query(
      `INSERT INTO reception_queue (hospital_id,patient_link_id,department_id,requested_ward_id,
           queue_number,queue_date,status,created_by,assigned_membership_id)
       VALUES ($1,$2,$3,$4,gen_random_uuid()::text,current_date,'IN_REVIEW',$5,$6)
       RETURNING id, status, requested_ward_id AS "wardId"`,
      [hospitalId, patientId, assignment.department_id, wardId, userId, assignment.doctor_id]
    );
    await audit(
      client,
      staff,
      userId,
      'ADMISSION_REVIEW_REQUESTED',
      'RECEPTION_QUEUE',
      request.id,
      context.requestId
    );
    return { request, replayed: false };
  });
}

export function listRequests({ patientId, limit, ...context }) {
  const doctor = context.auth?.staffContext?.role === 'DOCTOR';
  return scoped(context, doctor ? 'DOCTOR' : 'RECEPTIONIST', async (client, staff) => {
    if (!doctor && !patientId)
      throw new ApiError(
        422,
        'PATIENT_ID_REQUIRED',
        'Select the patient to view the admission request.'
      );
    const { rows } = await client.query(
      `SELECT ${queueFields}, decision.id AS "admissionDecisionId"
       FROM reception_queue q
       JOIN wards w ON w.hospital_id = q.hospital_id AND w.id = q.requested_ward_id AND w.active
       JOIN hospital_patient_links l ON l.hospital_id = q.hospital_id AND l.id = q.patient_link_id
       JOIN patients p ON p.id = l.patient_id
       LEFT JOIN admission_decisions decision ON decision.hospital_id = q.hospital_id
         AND decision.queue_id = q.id AND decision.decision = 'APPROVED' AND decision.consumed_at IS NULL
       WHERE q.hospital_id = $1 AND l.archived_at IS NULL
         AND l.identity_status NOT IN ('MERGED','REJECTED') AND p.status IN ('ACTIVE','PROVISIONAL')
         AND ($2::uuid IS NULL OR q.patient_link_id = $2)
         AND (
           ($3::uuid IS NULL AND q.status IN ('IN_REVIEW','APPROVED','REJECTED'))
           OR (q.assigned_membership_id = $3 AND q.status = 'IN_REVIEW' AND EXISTS (
             SELECT 1 FROM care_assignments c WHERE c.hospital_id = q.hospital_id
               AND c.membership_id = $3 AND c.ward_id = w.id AND c.starts_at <= now()
               AND (c.ends_at IS NULL OR c.ends_at > now())
           ))
         )
       ORDER BY q.created_at DESC, q.id DESC LIMIT $4`,
      [staff.hospitalId, patientId ?? null, doctor ? staff.membershipId : null, doctor ? limit : 1]
    );
    return { items: rows };
  });
}

export function decideAdmission({ visitId, wardId, decision, expectedVersion, ...context }) {
  return scoped(context, 'DOCTOR', async (client, staff, userId) => {
    const { hospitalId, membershipId } = staff;
    const {
      rows: [queue],
    } = await client.query(
      `SELECT q.id, q.version, q.status, q.patient_link_id FROM reception_queue q
       JOIN wards w ON w.hospital_id = q.hospital_id AND w.id = q.requested_ward_id AND w.active
       JOIN memberships m ON m.hospital_id = q.hospital_id AND m.id = q.assigned_membership_id
       JOIN roles r ON r.id = m.role_id JOIN users u ON u.id = m.user_id
       JOIN hospital_patient_links l ON l.hospital_id = q.hospital_id AND l.id = q.patient_link_id
       JOIN patients p ON p.id = l.patient_id
       WHERE q.hospital_id = $1 AND q.id = $2 AND m.id = $3 AND w.id = $4 AND ${activeDoctor}
         AND l.archived_at IS NULL AND l.identity_status NOT IN ('MERGED','REJECTED')
         AND p.status IN ('ACTIVE','PROVISIONAL')
       FOR UPDATE OF q`,
      [hospitalId, visitId, membershipId, wardId]
    );
    if (!queue) throw new ApiError(404, 'VISIT_NOT_FOUND', 'Assigned admission request not found.');
    if (queue.status !== 'IN_REVIEW' || queue.version !== expectedVersion) {
      throw new ApiError(
        409,
        'ADMISSION_REVIEW_CHANGED',
        'This request has changed. Refresh the review list.'
      );
    }
    const status = decision === 'APPROVE_ADMISSION' ? 'APPROVED' : 'REJECTED';
    const {
      rows: [saved],
    } = await client.query(
      `INSERT INTO admission_decisions (hospital_id,queue_id,patient_link_id,doctor_membership_id,decision)
       VALUES ($1,$2,$3,$4,$5) RETURNING id, decision AS status, version`,
      [hospitalId, queue.id, queue.patient_link_id, membershipId, status]
    );
    await client.query(
      'UPDATE reception_queue SET status = $3 WHERE hospital_id = $1 AND id = $2',
      [hospitalId, queue.id, status]
    );
    await audit(
      client,
      staff,
      userId,
      `ADMISSION_${status}`,
      'ADMISSION_DECISION',
      saved.id,
      context.requestId
    );
    return saved;
  });
}

function admissionId(hospitalId, userId, key) {
  const bytes = createHash('sha256')
    .update(`admission:${hospitalId}:${userId}:${key}`)
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export const admissionFields = `
  a.id, a.patient_link_id AS "patientId", a.encounter_number AS "encounterNumber", a.version,
  a.status, a.admitted_at AS "admittedAt", a.discharged_at AS "dischargedAt"`;

export const intakeFields = `l.mrn,
  coalesce(l.local_display_name, p.display_name, concat_ws(' ',p.given_name,p.family_name)) AS "patientName",
  b.id AS "bedId", b.label AS "bedLabel", w.name AS "wardName"`;

export const admissionWithBed = `FROM admissions a
  JOIN hospital_patient_links l ON l.hospital_id = a.hospital_id AND l.id = a.patient_link_id
  JOIN patients p ON p.id = l.patient_id
  LEFT JOIN bed_assignments ba ON ba.hospital_id = a.hospital_id AND ba.admission_id = a.id AND ba.ended_at IS NULL
  LEFT JOIN beds b ON b.hospital_id = ba.hospital_id AND b.id = ba.bed_id
  LEFT JOIN wards w ON w.hospital_id = b.hospital_id AND w.id = b.ward_id`;

export function admitPatient({ patientId, admissionDecisionId, bedId, key, ...context }) {
  return scoped(context, 'RECEPTIONIST', async (client, staff, userId) => {
    const { hospitalId } = staff;
    const id = admissionId(hospitalId, userId, key);
    // Same-key calls serialize even if a retry changes the requested patient.
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `admission:${id}`,
    ]);
    const {
      rows: [replay],
    } = await client.query(
      `SELECT ${admissionFields}, a.decision_id, original.bed_id AS "bedId"
       FROM admissions a JOIN LATERAL (
         SELECT b.bed_id FROM bed_assignments b WHERE b.hospital_id = a.hospital_id AND b.admission_id = a.id
         ORDER BY b.started_at, b.id LIMIT 1
       ) original ON true WHERE a.hospital_id = $1 AND a.id = $2 AND a.created_by = $3`,
      [hospitalId, id, userId]
    );
    if (replay) {
      const { decision_id: decisionId, ...patientAdmission } = replay;
      if (
        replay.patientId !== patientId ||
        decisionId !== admissionDecisionId ||
        replay.bedId !== bedId
      ) {
        throw new ApiError(
          409,
          'IDEMPOTENCY_CONFLICT',
          'This admission key was already used for another request.'
        );
      }
      return { admission: patientAdmission, replayed: true };
    }

    await lockPatient(client, hospitalId, patientId);
    await requireNoActiveAdmission(client, hospitalId, patientId);
    const {
      rows: [approval],
    } = await client.query(
      `SELECT q.id AS queue_id, w.id AS ward_id, w.department_id, m.id AS doctor_id,
              (d.consumed_at IS NULL AND q.status = 'APPROVED') AS usable
       FROM admission_decisions d
       JOIN reception_queue q ON q.hospital_id = d.hospital_id AND q.id = d.queue_id AND q.patient_link_id = d.patient_link_id
       JOIN wards w ON w.hospital_id = q.hospital_id AND w.id = q.requested_ward_id AND w.active
       JOIN departments dp ON dp.hospital_id = w.hospital_id AND dp.id = w.department_id AND dp.active
       JOIN memberships m ON m.hospital_id = d.hospital_id AND m.id = d.doctor_membership_id
       JOIN roles r ON r.id = m.role_id JOIN users u ON u.id = m.user_id
       WHERE d.hospital_id = $1 AND d.id = $2 AND d.patient_link_id = $3
         AND d.decision = 'APPROVED' AND ${activeDoctor}
       FOR UPDATE OF q, d FOR SHARE OF w, dp, m, u`,
      [hospitalId, admissionDecisionId, patientId]
    );
    if (!approval?.usable)
      throw new ApiError(
        422,
        'ADMISSION_AUTHORIZATION_REQUIRED',
        'A current clinician approval is required for this patient.'
      );

    const {
      rows: [bed],
    } = await client.query(
      `SELECT readiness FROM beds WHERE hospital_id = $1 AND id = $2 AND ward_id = $3 AND active
       FOR UPDATE`,
      [hospitalId, bedId, approval.ward_id]
    );
    if (!bed) throw new ApiError(404, 'BED_NOT_FOUND', 'Bed not found in the approved ward.');
    const { rowCount } = await client.query(
      'SELECT 1 FROM bed_assignments WHERE hospital_id = $1 AND bed_id = $2 AND ended_at IS NULL',
      [hospitalId, bedId]
    );
    if (rowCount)
      throw new ApiError(
        409,
        'BED_OCCUPIED',
        'This bed has been assigned. Refresh bed availability.'
      );
    if (bed.readiness !== 'READY')
      throw new ApiError(
        409,
        'BED_UNAVAILABLE',
        'This bed is unavailable. Refresh bed availability.'
      );

    const {
      rows: [admission],
    } = await client.query(
      `INSERT INTO admissions AS a (id,hospital_id,patient_link_id,encounter_number,queue_id,decision_id,
          attending_doctor_id,department_id,status,admitted_at,created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'ACTIVE',statement_timestamp(),$9) RETURNING ${admissionFields}`,
      [
        id,
        hospitalId,
        patientId,
        `ADM-${id}`,
        approval.queue_id,
        admissionDecisionId,
        approval.doctor_id,
        approval.department_id,
        userId,
      ]
    );
    try {
      await client.query(
        `INSERT INTO bed_assignments (hospital_id,admission_id,bed_id,assigned_by,started_at)
         SELECT hospital_id,id,$3,$4,admitted_at FROM admissions WHERE hospital_id = $1 AND id = $2`,
        [hospitalId, id, bedId, userId]
      );
    } catch (error) {
      if (error.code === '23P01' || error.constraint === 'uq_active_bed') {
        throw new ApiError(
          409,
          'BED_OCCUPIED',
          'This bed has been assigned. Refresh bed availability.'
        );
      }
      throw error;
    }
    await client.query(
      'UPDATE admission_decisions SET consumed_at = now() WHERE hospital_id = $1 AND id = $2',
      [hospitalId, admissionDecisionId]
    );
    await client.query(
      "UPDATE reception_queue SET status = 'ADMITTED' WHERE hospital_id = $1 AND id = $2",
      [hospitalId, approval.queue_id]
    );
    await audit(client, staff, userId, 'PATIENT_ADMITTED', 'ADMISSION', id, context.requestId);
    return { admission: { ...admission, bedId }, replayed: false };
  });
}

export function listAdmissions({ cursor, patientId, limit, ...context }) {
  return scoped(context, 'RECEPTIONIST', async (client, staff) => {
    const { rows } = await client.query(
      `SELECT ${admissionFields}, ${intakeFields} ${admissionWithBed}
       WHERE a.hospital_id = $1 AND a.status IN ('ACTIVE','DISCHARGE_PENDING')
         AND ($4::uuid IS NULL OR a.patient_link_id = $4)
         AND ($2::uuid IS NULL OR (a.created_at,a.id) < (
           SELECT c.created_at,c.id FROM admissions c WHERE c.hospital_id = $1 AND c.id = $2
         ))
       ORDER BY a.created_at DESC,a.id DESC LIMIT $3`,
      [staff.hospitalId, cursor ?? null, limit + 1, patientId ?? null]
    );
    const items = rows.slice(0, limit);
    return { items, nextCursor: rows.length > limit ? items.at(-1).id : null };
  });
}

export function getAdmission({ admissionId, ...context }) {
  return scoped(context, 'RECEPTIONIST', async (client, staff) => {
    const {
      rows: [admission],
    } = await client.query(
      `SELECT ${admissionFields}, ${intakeFields}, CASE WHEN wb.id IS NOT NULL THEN
           json_build_object('id', wb.id, 'expiresAt', wb.expires_at, 'expired', wb.expires_at <= now())
         END AS wristband
       ${admissionWithBed}
       LEFT JOIN wristbands wb ON wb.hospital_id = a.hospital_id AND wb.admission_id = a.id AND wb.revoked_at IS NULL
       WHERE a.hospital_id = $1 AND a.id = $2`,
      [staff.hospitalId, admissionId]
    );
    if (!admission) throw new ApiError(404, 'ADMISSION_NOT_FOUND', 'Admission not found.');
    return admission;
  });
}

function wristbandDigest(qrPayload) {
  return createHash('sha256').update(qrPayload).digest();
}

function wristbandPayload(hospitalId, admissionId, id) {
  if (!config.security.wristbandTokenKey) {
    throw new ApiError(503, 'WRISTBANDS_UNCONFIGURED', 'Wristband printing is not configured.');
  }
  // A random band ID and a private issuance key let reprints recover the same token.
  const token = createHmac('sha256', config.security.wristbandTokenKey)
    .update(`wristband:v1:${hospitalId}:${admissionId}:${id}`)
    .digest('base64url');
  return `ms:wristband:${token}`;
}

async function lockWristband(client, hospitalId, admissionId) {
  const {
    rows: [admission],
  } = await client.query(
    `SELECT a.status, (l.archived_at IS NULL AND l.identity_status NOT IN ('MERGED','REJECTED')
       AND p.status IN ('PROVISIONAL','ACTIVE')) AS "patientEligible"
     FROM admissions a JOIN hospital_patient_links l ON l.hospital_id = a.hospital_id AND l.id = a.patient_link_id
     JOIN patients p ON p.id = l.patient_id
     WHERE a.hospital_id = $1 AND a.id = $2 FOR UPDATE OF a FOR SHARE OF l,p`,
    [hospitalId, admissionId]
  );
  if (!admission) throw new ApiError(404, 'ADMISSION_NOT_FOUND', 'Admission not found.');
  if (!admission.patientEligible || !['ACTIVE', 'DISCHARGE_PENDING'].includes(admission.status)) {
    throw new ApiError(422, 'ADMISSION_CLOSED', 'Wristbands require an active admission.');
  }
  const {
    rows: [band],
  } = await client.query(
    `SELECT id, token_digest, expires_at AS "expiresAt", expires_at <= now() AS expired
     FROM wristbands WHERE hospital_id = $1 AND admission_id = $2 AND revoked_at IS NULL FOR UPDATE`,
    [hospitalId, admissionId]
  );
  return band;
}

export function issueWristband({ admissionId, replaceExisting, expectedWristbandId, ...context }) {
  return scoped(context, 'RECEPTIONIST', async (client, staff, userId) => {
    const { hospitalId } = staff;
    const previous = await lockWristband(client, hospitalId, admissionId);
    if (replaceExisting && previous?.id !== expectedWristbandId) {
      throw new ApiError(
        409,
        'WRISTBAND_CHANGED',
        'The wristband has changed. Refresh the admission.'
      );
    }
    if (previous && !replaceExisting) {
      throw new ApiError(
        409,
        'ACTIVE_WRISTBAND_EXISTS',
        'A wristband is already recorded. Refresh the admission.'
      );
    }
    const id = randomUUID();
    const qrPayload = wristbandPayload(hospitalId, admissionId, id);
    if (replaceExisting) {
      await client.query(
        `UPDATE wristbands SET revoked_at = now(), revoke_reason = 'REPLACED'
         WHERE hospital_id = $1 AND id = $2`,
        [hospitalId, previous.id]
      );
      await audit(
        client,
        staff,
        userId,
        'WRISTBAND_REPLACED',
        'WRISTBAND',
        previous.id,
        context.requestId
      );
    }
    const {
      rows: [band],
    } = await client.query(
      `INSERT INTO wristbands (id,hospital_id,admission_id,token_digest,issued_by,expires_at)
       VALUES ($1,$2,$3,$4,$5,now() + make_interval(hours => $6))
       RETURNING id, expires_at AS "expiresAt"`,
      [
        id,
        hospitalId,
        admissionId,
        wristbandDigest(qrPayload),
        userId,
        config.security.wristbandTtlHours,
      ]
    );
    await audit(client, staff, userId, 'WRISTBAND_ISSUED', 'WRISTBAND', id, context.requestId);
    return { ...band, admissionId, qrPayload };
  });
}

export function reprintWristband({ admissionId, wristbandId, ...context }) {
  return scoped(context, 'RECEPTIONIST', async (client, staff, userId) => {
    const band = await lockWristband(client, staff.hospitalId, admissionId);
    if (band?.id !== wristbandId) {
      throw new ApiError(
        409,
        'WRISTBAND_CHANGED',
        'The wristband has changed. Refresh the admission.'
      );
    }
    if (band.expired)
      throw new ApiError(
        410,
        'BAND_EXPIRED_OR_REVOKED',
        'Replace the expired wristband before printing.'
      );
    const qrPayload = wristbandPayload(staff.hospitalId, admissionId, band.id);
    if (!wristbandDigest(qrPayload).equals(band.token_digest)) {
      throw new ApiError(409, 'WRISTBAND_KEY_CHANGED', 'Replace this wristband before printing.');
    }
    await audit(
      client,
      staff,
      userId,
      'WRISTBAND_REPRINT_PREPARED',
      'WRISTBAND',
      band.id,
      context.requestId
    );
    return { id: band.id, admissionId, expiresAt: band.expiresAt, qrPayload };
  });
}

export function resolveWristband({ qrPayload, ...context }) {
  return scoped(context, 'RECEPTIONIST', async (client, staff, userId) => {
    const {
      rows: [band],
    } = await client.query(
      `SELECT wb.id, a.id AS "admissionId", a.patient_link_id AS "patientId",
         coalesce(l.local_display_name,p.display_name,concat_ws(' ',p.given_name,p.family_name)) AS "displayName",
         (wb.revoked_at IS NOT NULL OR wb.expires_at <= now()
           OR a.status NOT IN ('ACTIVE','DISCHARGE_PENDING')) AS inactive
       FROM wristbands wb
       JOIN admissions a ON a.hospital_id = wb.hospital_id AND a.id = wb.admission_id
       JOIN hospital_patient_links l ON l.hospital_id = a.hospital_id AND l.id = a.patient_link_id
       JOIN patients p ON p.id = l.patient_id
       WHERE wb.hospital_id = $1 AND wb.token_digest = $2
         AND l.archived_at IS NULL AND l.identity_status NOT IN ('MERGED','REJECTED')
         AND p.status IN ('PROVISIONAL','ACTIVE')`,
      [staff.hospitalId, wristbandDigest(qrPayload)]
    );
    if (!band) throw new ApiError(404, 'INVALID_OR_OUT_OF_SCOPE_BAND', 'Wristband not found.');
    if (band.inactive)
      throw new ApiError(410, 'BAND_EXPIRED_OR_REVOKED', 'This wristband is no longer active.');
    await audit(
      client,
      staff,
      userId,
      'WRISTBAND_RESOLVED',
      'WRISTBAND',
      band.id,
      context.requestId
    );
    return {
      admissionId: band.admissionId,
      patientId: band.patientId,
      displayName: band.displayName,
      bandStatus: 'ACTIVE',
    };
  });
}
