import { createHash } from 'node:crypto';
import { ApiError } from '../../../utils/ApiError.mjs';
import {
  admissionFields,
  admissionWithBed,
  audit,
  intakeFields,
  scoped,
} from './Admission.service.mjs';

const activeAssignment = `c.starts_at <= now() AND (c.ends_at IS NULL OR c.ends_at > now())`;
const relevantDoctor = `c.hospital_id = a.hospital_id AND c.membership_id = $3 AND ${activeAssignment}
  AND (c.admission_id = a.id OR c.ward_id = (
    SELECT b.ward_id FROM bed_assignments ba
    JOIN beds b ON b.hospital_id = ba.hospital_id AND b.id = ba.bed_id
    WHERE ba.hospital_id = a.hospital_id AND ba.admission_id = a.id
    ORDER BY ba.started_at DESC, ba.id DESC LIMIT 1
  ))`;
const summaryFields = `s.id, s.status, s.version, s.revision, s.reason_for_admission AS "reason",
  s.treatment_summary AS "summaryText", s.diagnosis_summary AS "diagnosisSummary",
  s.discharge_instructions AS "dischargeInstructions", s.follow_up_instructions AS "followUpInstructions",
  s.signed_at AS "signedAt"`;

function versionCheck(actual, expected) {
  if (actual !== expected)
    throw new ApiError(409, 'VERSION_CONFLICT', 'This record changed. Refresh and try again.');
}

async function getOperationalAdmission(client, hospitalId, admissionId, readOnly = false) {
  const {
    rows: [admission],
  } = await client.query(
    `SELECT ${admissionFields}, a.queue_id FROM admissions a
     WHERE a.hospital_id = $1 AND a.id = $2 ${readOnly ? 'FOR SHARE' : 'FOR UPDATE'}`,
    [hospitalId, admissionId]
  );
  if (!admission) throw new ApiError(404, 'ADMISSION_NOT_FOUND', 'Admission not found.');
  return admission;
}

async function requireDoctor(client, staff, admissionId, errorCode = 'ADMISSION_NOT_FOUND') {
  const { rowCount } = await client.query(
    `SELECT c.id FROM admissions a JOIN care_assignments c ON ${relevantDoctor}
     WHERE a.hospital_id = $1 AND a.id = $2 LIMIT 1 FOR SHARE OF c`,
    [staff.hospitalId, admissionId, staff.membershipId]
  );
  if (!rowCount) throw new ApiError(404, errorCode, 'Record not found.');
}

function requireOpen(admission) {
  if (!['ACTIVE', 'DISCHARGE_PENDING'].includes(admission.status))
    throw new ApiError(409, 'ADMISSION_CLOSED', 'The admission is no longer open.');
}

async function checkDoses(client, hospitalId, admissionId, allowScheduled) {
  const { rowCount } = await client.query(
    `SELECT 1 FROM medication_dose_events
     WHERE hospital_id = $1 AND admission_id = $2
       AND (state IN ('RESERVED', 'IN_PROGRESS', 'REVIEW_REQUIRED') OR (NOT $3 AND state = 'SCHEDULED'))
     LIMIT 1 FOR UPDATE`,
    [hospitalId, admissionId, allowScheduled]
  );
  if (rowCount)
    throw new ApiError(
      409,
      'ACTIVE_DOSE_REVIEW_REQUIRED',
      'Review unresolved doses before continuing.'
    );
}

function page(rows, limit) {
  const items = rows.slice(0, limit);
  return { items, nextCursor: rows.length > limit ? items.at(-1).id : null };
}

export function patientVisits({ patientId, cursor, limit, ...context }) {
  return scoped(context, 'RECEPTIONIST', async (client, { hospitalId }) => {
    const { rowCount } = await client.query(
      `SELECT 1 FROM hospital_patient_links l JOIN patients p ON p.id = l.patient_id
       WHERE l.hospital_id = $1 AND l.id = $2 AND l.archived_at IS NULL
       AND l.identity_status NOT IN ('REJECTED', 'MERGED') AND p.status NOT IN ('MERGED', 'ARCHIVED')`,
      [hospitalId, patientId]
    );
    if (!rowCount) throw new ApiError(404, 'PATIENT_NOT_FOUND', 'Patient record not found.');
    const { rows } = await client.query(
      `SELECT ${admissionFields}, a.encounter_type AS "encounterType" FROM admissions a
       WHERE a.hospital_id = $1 AND a.patient_link_id = $2 AND a.admitted_at IS NOT NULL
       AND ($3::uuid IS NULL OR (a.admitted_at, a.id) < (
         SELECT admitted_at, id FROM admissions WHERE hospital_id = $1 AND patient_link_id = $2 AND id = $3
       ))
       ORDER BY a.admitted_at DESC, a.id DESC LIMIT $4`,
      [hospitalId, patientId, cursor ?? null, limit + 1]
    );
    return page(rows, limit);
  });
}

export function doctorAdmissions({ cursor, limit, ...context }) {
  return scoped(context, 'DOCTOR', async (client, staff) => {
    const { rows } = await client.query(
      `SELECT ${admissionFields}, ${intakeFields} ${admissionWithBed}
       WHERE a.hospital_id = $1 AND a.status IN ('ACTIVE','DISCHARGE_PENDING','DISCHARGED')
       AND EXISTS (SELECT 1 FROM care_assignments c WHERE ${relevantDoctor})
       AND ($2::uuid IS NULL OR (a.created_at, a.id) < (
         SELECT created_at, id FROM admissions WHERE hospital_id = $1 AND id = $2
       ))
       ORDER BY a.created_at DESC, a.id DESC LIMIT $4`,
      [staff.hospitalId, cursor ?? null, staff.membershipId, limit + 1]
    );
    return page(rows, limit);
  });
}

async function readSummary(client, hospitalId, admissionId) {
  const {
    rows: [summary],
  } = await client.query(
    `SELECT ${summaryFields}, rel.released_at AS "releasedAt" FROM discharge_summaries s
     LEFT JOIN clinical_record_versions v ON v.hospital_id = s.hospital_id
       AND v.source_table = 'discharge_summaries' AND v.source_id = s.id AND v.revision = s.revision
     LEFT JOIN record_releases rel ON rel.hospital_id = v.hospital_id
       AND rel.record_version_id = v.id AND rel.withdrawn_at IS NULL
     WHERE s.hospital_id = $1 AND s.admission_id = $2
     ORDER BY s.revision DESC LIMIT 1`,
    [hospitalId, admissionId]
  );
  return summary ?? null;
}

export function doctorAdmission({ admissionId, ...context }) {
  return scoped(context, 'DOCTOR', async (client, staff) => {
    await getOperationalAdmission(client, staff.hospitalId, admissionId, true);
    await requireDoctor(client, staff, admissionId);
    const {
      rows: [admission],
    } = await client.query(
      `SELECT ${admissionFields}, ${intakeFields} ${admissionWithBed}
       WHERE a.hospital_id = $1 AND a.id = $2`,
      [staff.hospitalId, admissionId]
    );
    const summary = await readSummary(client, staff.hospitalId, admissionId);
    return { ...admission, summary };
  });
}

export function bedHistory({ admissionId, cursor, limit, ...context }) {
  const role = context.auth?.staffContext?.role === 'DOCTOR' ? 'DOCTOR' : 'RECEPTIONIST';
  return scoped(context, role, async (client, staff) => {
    if (role === 'DOCTOR') {
      await getOperationalAdmission(client, staff.hospitalId, admissionId, true);
      await requireDoctor(client, staff, admissionId);
    } else {
      const { rowCount } = await client.query(
        'SELECT 1 FROM admissions WHERE hospital_id = $1 AND id = $2',
        [staff.hospitalId, admissionId]
      );
      if (!rowCount) throw new ApiError(404, 'ADMISSION_NOT_FOUND', 'Admission not found.');
    }
    const { rows } = await client.query(
      `SELECT ba.id, b.label AS "bedLabel", w.name AS "wardName", ba.started_at AS "startedAt",
         ba.ended_at AS "endedAt" FROM bed_assignments ba
       JOIN beds b ON b.hospital_id = ba.hospital_id AND b.id = ba.bed_id
       JOIN wards w ON w.hospital_id = b.hospital_id AND w.id = b.ward_id
       WHERE ba.hospital_id = $1 AND ba.admission_id = $2
       AND ($3::uuid IS NULL OR (ba.started_at, ba.id) < (
         SELECT started_at, id FROM bed_assignments WHERE hospital_id = $1 AND admission_id = $2 AND id = $3
       ))
       ORDER BY ba.started_at DESC, ba.id DESC LIMIT $4`,
      [staff.hospitalId, admissionId, cursor ?? null, limit + 1]
    );
    return page(rows, limit);
  });
}

async function assignedBed(client, hospitalId, admissionId) {
  const {
    rows: [bed],
  } = await client.query(
    'SELECT bed_id AS id FROM bed_assignments WHERE hospital_id = $1 AND admission_id = $2 AND ended_at IS NULL',
    [hospitalId, admissionId]
  );
  return bed?.id;
}

async function queueCleaning(client, hospitalId, bedId) {
  await client.query(
    "UPDATE beds SET readiness = 'CLEANING' WHERE hospital_id = $1 AND id = $2 AND readiness = 'READY'",
    [hospitalId, bedId]
  );
}

export function transferBed({
  admissionId,
  targetWardId,
  targetBedId,
  expectedVersion,
  reason,
  ...context
}) {
  return scoped(context, 'RECEPTIONIST', async (client, staff, userId) => {
    const { hospitalId } = staff;
    const admission = await getOperationalAdmission(client, hospitalId, admissionId);
    versionCheck(admission.version, expectedVersion);
    requireOpen(admission);
    await checkDoses(client, hospitalId, admissionId, true);
    const previousBedId = await assignedBed(client, hospitalId, admissionId);
    if (!previousBedId)
      throw new ApiError(409, 'NO_CURRENT_BED', 'This admission has no current bed.');
    if (previousBedId === targetBedId)
      throw new ApiError(409, 'BED_UNCHANGED', 'Select a different bed.');

    // Lock both bed rows in the same order for transfers and recheck target availability.
    await client.query(
      'SELECT id FROM beds WHERE hospital_id = $1 AND id = ANY($2::uuid[]) ORDER BY id FOR UPDATE',
      [hospitalId, [previousBedId, targetBedId]]
    );
    const {
      rows: [target],
    } = await client.query(
      `SELECT b.readiness, w.department_id, EXISTS (SELECT 1 FROM bed_assignments ba
        WHERE ba.hospital_id = b.hospital_id AND ba.bed_id = b.id AND ba.ended_at IS NULL) AS occupied
       FROM beds b JOIN wards w ON w.hospital_id = b.hospital_id AND w.id = b.ward_id
       JOIN departments d ON d.hospital_id = w.hospital_id AND d.id = w.department_id
       WHERE b.hospital_id = $1 AND b.id = $2 AND w.id = $3 AND b.active AND w.active AND d.active
       FOR SHARE OF w, d`,
      [hospitalId, targetBedId, targetWardId]
    );
    if (!target)
      throw new ApiError(404, 'BED_NOT_FOUND', 'The target bed is outside the selected ward.');
    if (target.occupied)
      throw new ApiError(409, 'BED_OCCUPIED', 'This bed has already been assigned.');
    if (target.readiness !== 'READY')
      throw new ApiError(409, 'BED_UNAVAILABLE', 'This bed is unavailable.');
    try {
      await client.query(
        `WITH closed AS (
           UPDATE bed_assignments SET ended_at = greatest(clock_timestamp(), started_at + interval '1 microsecond'), end_reason = $5
           WHERE hospital_id = $1 AND admission_id = $2 AND ended_at IS NULL RETURNING ended_at
         ) INSERT INTO bed_assignments (hospital_id, admission_id, bed_id, assigned_by, started_at)
           SELECT $1, $2, $3, $4, ended_at FROM closed`,
        [hospitalId, admissionId, targetBedId, userId, reason]
      );
    } catch (error) {
      if (error.code === '23P01' || error.constraint === 'uq_active_bed')
        throw new ApiError(409, 'BED_OCCUPIED', 'This bed has already been assigned.');
      throw error;
    }
    await queueCleaning(client, hospitalId, previousBedId);
    const {
      rows: [updated],
    } = await client.query(
      'UPDATE admissions SET department_id = $3 WHERE hospital_id = $1 AND id = $2 RETURNING id, version',
      [hospitalId, admissionId, target.department_id]
    );
    await audit(
      client,
      staff,
      userId,
      'ADMISSION_TRANSFERRED',
      'ADMISSION',
      admissionId,
      context.requestId
    );
    return { ...updated, wardId: targetWardId, bedId: targetBedId };
  });
}

export function createSummary({ admissionId, reason, ...context }) {
  return scoped(context, 'DOCTOR', async (client, staff, userId) => {
    const { hospitalId } = staff;
    const admission = await getOperationalAdmission(client, hospitalId, admissionId);
    await requireDoctor(client, staff, admissionId);
    requireOpen(admission);
    const existing = await readSummary(client, hospitalId, admissionId);
    if (existing) {
      if (existing.status === 'DRAFT' && existing.reason === reason)
        return { ...existing, replayed: true };
      throw new ApiError(409, 'SUMMARY_EXISTS', 'A summary already exists. Refresh the admission.');
    }
    const {
      rows: [draft],
    } = await client.query(
      `INSERT INTO discharge_summaries AS s (hospital_id, admission_id, patient_link_id, revision, reason_for_admission, prepared_by)
       VALUES ($1, $2, $3, 1, $4, $5) RETURNING ${summaryFields}`,
      [hospitalId, admissionId, admission.patientId, reason, userId]
    );
    await audit(
      client,
      staff,
      userId,
      'DISCHARGE_DRAFT_CREATED',
      'DISCHARGE_SUMMARY',
      draft.id,
      context.requestId
    );
    return draft;
  });
}

async function lockSummaryAdmission(client, staff, summaryId) {
  const { hospitalId } = staff;
  const {
    rows: [owner],
  } = await client.query(
    'SELECT admission_id FROM discharge_summaries WHERE hospital_id = $1 AND id = $2',
    [hospitalId, summaryId]
  );
  if (!owner) throw new ApiError(404, 'SUMMARY_NOT_FOUND', 'Summary not found.');
  const admission = await getOperationalAdmission(client, hospitalId, owner.admission_id);
  await requireDoctor(client, staff, admission.id, 'SUMMARY_NOT_FOUND');
  const {
    rows: [summary],
  } = await client.query(
    `SELECT ${summaryFields} FROM discharge_summaries s WHERE s.hospital_id = $1 AND s.id = $2 FOR UPDATE`,
    [hospitalId, summaryId]
  );
  return { admission, summary };
}

export function updateSummary({
  summaryId,
  expectedVersion,
  summaryText,
  diagnosisSummary,
  dischargeInstructions,
  followUpInstructions,
  ...context
}) {
  return scoped(context, 'DOCTOR', async (client, staff, userId) => {
    const { admission, summary } = await lockSummaryAdmission(client, staff, summaryId);
    if (summary.status !== 'DRAFT')
      throw new ApiError(409, 'SIGNED_SUMMARY', 'Only drafts can be edited.');
    requireOpen(admission);
    versionCheck(summary.version, expectedVersion);
    const {
      rows: [updated],
    } = await client.query(
      `UPDATE discharge_summaries s SET treatment_summary = $3, diagnosis_summary = $4,
         discharge_instructions = $5, follow_up_instructions = $6
       WHERE s.hospital_id = $1 AND s.id = $2 RETURNING ${summaryFields}`,
      [
        staff.hospitalId,
        summaryId,
        summaryText,
        diagnosisSummary,
        dischargeInstructions,
        followUpInstructions,
      ]
    );
    await audit(
      client,
      staff,
      userId,
      'DISCHARGE_DRAFT_UPDATED',
      'DISCHARGE_SUMMARY',
      summaryId,
      context.requestId
    );
    return updated;
  });
}

async function idempotent(client, hospitalId, userId, route, key, fields, action) {
  const requestHash = createHash('sha256').update(JSON.stringify(fields)).digest();
  const identity = [hospitalId, userId, route, key];
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [identity.join(':')]);
  const {
    rows: [prior],
  } = await client.query(
    `SELECT request_hash FROM idempotency_records WHERE hospital_id = $1 AND actor_user_id = $2
     AND route_key = $3 AND idempotency_key = $4`,
    identity
  );
  if (prior && !requestHash.equals(prior.request_hash))
    throw new ApiError(
      409,
      'IDEMPOTENCY_CONFLICT',
      'This key was already used for a different request.'
    );
  const result = await action(Boolean(prior));
  if (!prior)
    await client.query(
      `INSERT INTO idempotency_records
       (hospital_id, actor_user_id, route_key, idempotency_key, request_hash, status, http_status, expires_at, completed_at)
     VALUES ($1, $2, $3, $4, $5, 'COMPLETE', 200, now() + interval '1 day', now())`,
      [...identity, requestHash]
    );
  return result;
}

export function signSummary({ summaryId, expectedVersion, key, ...context }) {
  return scoped(context, 'DOCTOR', (client, staff, userId) =>
    idempotent(
      client,
      staff.hospitalId,
      userId,
      'discharge-summary-sign',
      key,
      [summaryId, expectedVersion],
      async (replay) => {
        const { admission, summary } = await lockSummaryAdmission(client, staff, summaryId);
        if (replay) return summary;
        if (summary.status !== 'DRAFT')
          throw new ApiError(409, 'SIGNED_SUMMARY', 'This summary has already been signed.');
        requireOpen(admission);
        versionCheck(summary.version, expectedVersion);
        if (!summary.summaryText || !summary.dischargeInstructions)
          throw new ApiError(
            422,
            'SUMMARY_INCOMPLETE',
            'Save the summary and discharge instructions before signing.'
          );
        await checkDoses(client, staff.hospitalId, admission.id, false);
        const {
          rows: [signed],
        } = await client.query(
          `UPDATE discharge_summaries s SET status = 'SIGNED', signed_by = $3, signed_at = clock_timestamp()
         WHERE s.hospital_id = $1 AND s.id = $2 RETURNING ${summaryFields}`,
          [staff.hospitalId, summaryId, userId]
        );
        await audit(
          client,
          staff,
          userId,
          'DISCHARGE_SUMMARY_SIGNED',
          'DISCHARGE_SUMMARY',
          summaryId,
          context.requestId
        );
        return signed;
      }
    )
  );
}

export function discharge({ admissionId, summaryId, expectedVersion, key, ...context }) {
  return scoped(context, 'DOCTOR', (client, staff, userId) =>
    idempotent(
      client,
      staff.hospitalId,
      userId,
      'admission-discharge',
      key,
      [admissionId, summaryId, expectedVersion],
      async (replay) => {
        const { hospitalId } = staff;
        const admission = await getOperationalAdmission(client, hospitalId, admissionId);
        await requireDoctor(client, staff, admissionId);
        const state = ({ id, status, version, dischargedAt }) => ({
          id,
          status,
          version,
          dischargedAt,
        });
        if (replay) return state(admission);
        requireOpen(admission);
        versionCheck(admission.version, expectedVersion);
        const summary = await readSummary(client, hospitalId, admissionId);
        if (summary?.id !== summaryId || summary.status !== 'SIGNED')
          throw new ApiError(
            409,
            'UNSIGNED_SUMMARY',
            'Sign the current discharge summary before closing this admission.'
          );
        await checkDoses(client, hospitalId, admissionId, false);
        const bedId = await assignedBed(client, hospitalId, admissionId);
        if (bedId) {
          await client.query('SELECT 1 FROM beds WHERE hospital_id = $1 AND id = $2 FOR UPDATE', [
            hospitalId,
            bedId,
          ]);
          await client.query(
            `UPDATE bed_assignments SET ended_at = greatest(clock_timestamp(), started_at + interval '1 microsecond'),
             end_reason = 'DISCHARGED' WHERE hospital_id = $1 AND admission_id = $2 AND ended_at IS NULL`,
            [hospitalId, admissionId]
          );
          await queueCleaning(client, hospitalId, bedId);
        }
        await client.query(
          `UPDATE device_assignments SET ends_at = greatest(clock_timestamp(), starts_at + interval '1 microsecond')
         WHERE hospital_id = $1 AND admission_id = $2 AND ends_at IS NULL`,
          [hospitalId, admissionId]
        );
        await client.query(
          `UPDATE wristbands SET revoked_at = clock_timestamp(), revoke_reason = 'DISCHARGED'
         WHERE hospital_id = $1 AND admission_id = $2 AND revoked_at IS NULL`,
          [hospitalId, admissionId]
        );
        if (admission.queue_id)
          await client.query(
            "UPDATE reception_queue SET status = 'COMPLETED' WHERE hospital_id = $1 AND id = $2 AND status = 'ADMITTED'",
            [hospitalId, admission.queue_id]
          );
        const {
          rows: [closed],
        } = await client.query(
          `UPDATE admissions a SET status = 'DISCHARGED', discharged_at = greatest(clock_timestamp(), admitted_at)
         WHERE a.hospital_id = $1 AND a.id = $2 RETURNING ${admissionFields}`,
          [hospitalId, admissionId]
        );
        await audit(
          client,
          staff,
          userId,
          'ADMISSION_DISCHARGED',
          'ADMISSION',
          admissionId,
          context.requestId
        );
        return state(closed);
      }
    )
  );
}

export function releaseSummary({ patientId, sourceId, sourceVersion, ...context }) {
  return scoped(context, 'DOCTOR', async (client, staff, userId) => {
    const { hospitalId } = staff;
    const { admission, summary } = await lockSummaryAdmission(client, staff, sourceId);
    if (admission.patientId !== patientId)
      throw new ApiError(404, 'SUMMARY_NOT_FOUND', 'Summary not found.');
    if (admission.status !== 'DISCHARGED' || summary.status !== 'SIGNED')
      throw new ApiError(
        422,
        'UNVERIFIED_SOURCE',
        'A signed summary from a discharged visit is required.'
      );
    versionCheck(summary.version, sourceVersion);
    const { rowCount } = await client.query(
      `SELECT id FROM hospital_patient_links WHERE hospital_id = $1 AND id = $2
       AND archived_at IS NULL AND identity_status NOT IN ('MERGED','REJECTED') FOR SHARE`,
      [hospitalId, patientId]
    );
    if (!rowCount) throw new ApiError(404, 'SUMMARY_NOT_FOUND', 'Summary not found.');
    const {
      rows: [existing],
    } = await client.query(
      `SELECT rel.id, rel.version FROM clinical_record_versions v
       JOIN record_releases rel ON rel.hospital_id = v.hospital_id AND rel.record_version_id = v.id
       WHERE v.hospital_id = $1 AND v.source_table = 'discharge_summaries' AND v.source_id = $2
         AND v.revision = $3 AND rel.withdrawn_at IS NULL`,
      [hospitalId, sourceId, summary.revision]
    );
    if (existing) return { ...existing, status: 'RELEASED', replayed: true };
    const {
      rows: [record],
    } = await client.query(
      `INSERT INTO clinical_record_versions (hospital_id, patient_link_id, admission_id, record_key, revision,
          record_type, source_table, source_id, title, verification_status, event_at, verified_at, verified_by)
       SELECT hospital_id, patient_link_id, admission_id, id, revision, 'DISCHARGE_SUMMARY',
          'discharge_summaries', id, 'Discharge summary', 'VERIFIED', signed_at, signed_at, signed_by
       FROM discharge_summaries WHERE hospital_id = $1 AND id = $2
       ON CONFLICT (hospital_id, source_table, source_id, revision) DO NOTHING RETURNING id`,
      [hospitalId, sourceId]
    );
    const {
      rows: [release],
    } = await client.query(
      `INSERT INTO record_releases (hospital_id, patient_link_id, record_version_id, released_by)
       SELECT hospital_id, patient_link_id, id, $4 FROM clinical_record_versions
       WHERE hospital_id = $1 AND source_table = 'discharge_summaries' AND source_id = $2 AND revision = $3
         AND verification_status = 'VERIFIED' RETURNING id, version`,
      [hospitalId, sourceId, summary.revision, userId]
    );
    if (!release)
      throw new ApiError(422, 'UNVERIFIED_SOURCE', 'The summary is unavailable for release.');
    if (record)
      await client.query(
        `INSERT INTO timeline_events (hospital_id, patient_link_id, admission_id, record_version_id, event_type, event_at, title)
       VALUES ($1, $2, $3, $4, 'DISCHARGE_SUMMARY', $5, 'Discharge summary')`,
        [hospitalId, patientId, admission.id, record.id, admission.dischargedAt]
      );
    await audit(
      client,
      staff,
      userId,
      'DISCHARGE_SUMMARY_RELEASED',
      'RECORD_RELEASE',
      release.id,
      context.requestId
    );
    return { ...release, status: 'RELEASED' };
  });
}

const assignedWard = `c.hospital_id = b.hospital_id AND c.ward_id = b.ward_id
  AND c.membership_id = $2 AND ${activeAssignment}`;

export function cleaningBeds({ cursor, limit, ...context }) {
  return scoped(context, 'WARD_STAFF', async (client, staff) => {
    const { rows } = await client.query(
      `SELECT b.id, b.label, b.version, w.name AS "wardName" FROM beds b
       JOIN wards w ON w.hospital_id = b.hospital_id AND w.id = b.ward_id AND w.active
       WHERE b.hospital_id = $1 AND b.active AND b.readiness = 'CLEANING'
         AND EXISTS (SELECT 1 FROM care_assignments c WHERE ${assignedWard})
         AND NOT EXISTS (SELECT 1 FROM bed_assignments ba
           WHERE ba.hospital_id = b.hospital_id AND ba.bed_id = b.id AND ba.ended_at IS NULL)
         AND ($3::uuid IS NULL OR b.id > $3) ORDER BY b.id LIMIT $4`,
      [staff.hospitalId, staff.membershipId, cursor ?? null, limit + 1]
    );
    return page(rows, limit);
  });
}

export function markReady({ bedId, expectedVersion, ...context }) {
  return scoped(context, 'WARD_STAFF', async (client, staff, userId) => {
    const { hospitalId } = staff;
    const {
      rows: [bed],
    } = await client.query(
      `SELECT b.version, b.readiness FROM beds b JOIN wards w
         ON w.hospital_id = b.hospital_id AND w.id = b.ward_id AND w.active
       JOIN care_assignments c ON ${assignedWard}
       WHERE b.hospital_id = $1 AND b.id = $3 AND b.active LIMIT 1 FOR UPDATE OF b FOR SHARE OF c`,
      [hospitalId, staff.membershipId, bedId]
    );
    if (!bed) throw new ApiError(404, 'BED_NOT_FOUND', 'Bed not found in an assigned ward.');
    versionCheck(bed.version, expectedVersion);
    const { rowCount } = await client.query(
      'SELECT 1 FROM bed_assignments WHERE hospital_id = $1 AND bed_id = $2 AND ended_at IS NULL',
      [hospitalId, bedId]
    );
    if (rowCount) throw new ApiError(409, 'BED_OCCUPIED', 'This bed is occupied.');
    if (bed.readiness !== 'CLEANING')
      throw new ApiError(409, 'INVALID_TRANSITION', 'This bed is no longer in cleaning.');
    const {
      rows: [updated],
    } = await client.query(
      "UPDATE beds SET readiness = 'READY' WHERE hospital_id = $1 AND id = $2 RETURNING id, readiness, version",
      [hospitalId, bedId]
    );
    await audit(client, staff, userId, 'BED_CLEANING_COMPLETED', 'BED', bedId, context.requestId);
    return updated;
  });
}
