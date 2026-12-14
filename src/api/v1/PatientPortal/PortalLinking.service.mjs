import { randomBytes } from 'node:crypto';
import { withTransaction } from '../../../config/db.config.mjs';
import { ApiError } from '../../../utils/ApiError.mjs';
import { sendMail } from '../Email/Email.service.mjs';
import { requirePortalMail } from './PortalAccounts.service.mjs';
import { digest, portalLock } from './PortalBudget.mjs';

const reviewPermission = 'PATIENT_PORTAL_REVIEW';
const portalRole = `EXISTS (SELECT 1 FROM portal_account_roles a JOIN roles r ON r.id = a.role_id
  WHERE a.user_id = u.id AND a.status = 'ACTIVE' AND r.code = 'PATIENT')`;
const eligiblePatient = `l.archived_at IS NULL AND l.identity_status NOT IN ('REJECTED','MERGED')
  AND p.status IN ('PROVISIONAL','ACTIVE')`;
const safeRequestId = /^req_[a-f0-9-]{36}$/i;

async function audit(
  client,
  { hospitalId, userId, membershipId, requestId },
  action,
  id,
  metadata = {}
) {
  await client.query(
    `INSERT INTO audit_events (hospital_id, actor_user_id, actor_membership_id, action,
       resource_type, resource_id, request_id, outcome, redacted_metadata)
     VALUES ($1,$2,$3,$4,'PATIENT_PORTAL',$5,$6,'SUCCESS',$7)`,
    [
      hospitalId,
      userId,
      membershipId ?? null,
      action,
      id,
      safeRequestId.test(requestId) ? requestId : null,
      metadata,
    ]
  );
}

function hospitalScope(client, hospitalId) {
  return client.query("SELECT set_config('medishield.hospital_id', $1, true)", [hospitalId]);
}

function reviewerScope(context, work) {
  const staff = context.auth?.staffContext;
  if (staff?.role !== 'RECEPTIONIST')
    throw new ApiError(403, 'PORTAL_REVIEW_DENIED', 'An authorized intake reviewer is required.');
  if (context.expectedHospitalId && context.expectedHospitalId !== staff.hospitalId)
    throw new ApiError(409, 'HOSPITAL_CONTEXT_CHANGED', 'The selected hospital changed.');
  const actor = { ...staff, userId: context.auth.user.id, requestId: context.requestId };
  return withTransaction(async (client) => {
    await hospitalScope(client, actor.hospitalId);
    const { rowCount } = await client.query(
      `SELECT 1 FROM membership_permissions mp JOIN permissions p ON p.id = mp.permission_id
       WHERE mp.hospital_id = $1 AND mp.membership_id = $2 AND p.code = $3 AND mp.allowed
       FOR SHARE OF mp`,
      [actor.hospitalId, actor.membershipId, reviewPermission]
    );
    if (!rowCount)
      throw new ApiError(403, 'PORTAL_REVIEW_DENIED', 'An authorized intake reviewer is required.');
    return { hospitalId: actor.hospitalId, ...(await work(client, actor)) };
  });
}

function patientScope({ patientAuth, requestId }, work) {
  return withTransaction(async (client) => {
    await client.query("SELECT set_config('medishield.portal_user_id', $1, true)", [
      patientAuth.id,
    ]);
    return work(client, { userId: patientAuth.id, email: patientAuth.email, requestId });
  });
}

async function localPatient(client, hospitalId, patientId, lock = false) {
  const {
    rows: [patient],
  } = await client.query(
    `SELECT l.id, lower(nullif(trim(l.email), '')) AS email, l.version, l.identity_status AS "identityStatus",
        coalesce(l.local_display_name, p.display_name, concat_ws(' ',p.given_name,p.family_name)) AS "displayName"
     FROM hospital_patient_links l JOIN patients p ON p.id = l.patient_id
     WHERE l.hospital_id = $1 AND l.id = $2 AND ${eligiblePatient} ${lock ? 'FOR UPDATE OF l FOR SHARE OF p' : ''}`,
    [hospitalId, patientId]
  );
  if (!patient) throw new ApiError(404, 'PATIENT_NOT_FOUND', 'Patient record not found.');
  return patient;
}

function checkVersion(current, expected) {
  if (current !== expected)
    throw new ApiError(409, 'VERSION_CONFLICT', 'Refresh the record before retrying.');
}

export function reviewerState({ patientId, ...context }) {
  return reviewerScope(context, async (client, { hospitalId }) => {
    const patient = await localPatient(client, hospitalId, patientId);
    const params = [hospitalId, patientId];
    const {
      rows: [state],
    } = await client.query(
      `SELECT
       EXISTS (SELECT 1 FROM invitations WHERE hospital_id = $1 AND patient_link_id = $2
          AND purpose = 'PORTAL_LINK' AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at > now()) AS "invitationPending",
       (SELECT json_build_object('id', id, 'version', version) FROM patient_portal_links
         WHERE hospital_id = $1 AND patient_link_id = $2 AND status = 'ACTIVE' AND revoked_at IS NULL) AS link,
       (SELECT json_build_object('id', q.id, 'version', q.version, 'createdAt', q.created_at, 'email', u.email)
         FROM portal_link_requests q JOIN users u ON u.id = q.user_id
         WHERE q.hospital_id = $1 AND q.patient_link_id = $2 AND q.status = 'PENDING'
         ORDER BY q.created_at DESC, q.id DESC LIMIT 1) AS request`,
      params
    );
    return { patient, ...state };
  });
}

const recipientMismatch = () =>
  new ApiError(
    403,
    'RECIPIENT_MISMATCH',
    'This invitation does not belong to your patient account.'
  );
const invitationExpired = () =>
  new ApiError(410, 'INVITATION_EXPIRED', 'This invitation is invalid, expired, or already used.');

export async function issueInvitation({
  patientId,
  expectedVersion,
  evidenceRef,
  verifiedEmail,
  ...context
}) {
  const token = randomBytes(32).toString('base64url');
  const invitation = await reviewerScope(context, async (client, actor) => {
    requirePortalMail();
    const { hospitalId, userId } = actor;
    const patient = await localPatient(client, hospitalId, patientId, true);
    checkVersion(patient.version, expectedVersion);
    if (patient.email && verifiedEmail && patient.email !== verifiedEmail)
      throw new ApiError(
        422,
        'CONTACT_MISMATCH',
        'The independently verified email must match the hospital record.'
      );
    const email = patient.email ?? verifiedEmail;
    if (!email)
      throw new ApiError(
        422,
        'CONTACT_REQUIRED',
        'A verified patient email on the hospital record is required.'
      );
    const {
      rows: [recipient],
    } = await client.query(
      `SELECT u.id FROM users u WHERE lower(u.email) = $1 AND u.email_verified_at IS NOT NULL
        AND u.status = 'ACTIVE' AND ${portalRole} FOR SHARE OF u`,
      [email]
    );
    if (!recipient)
      throw new ApiError(
        422,
        'PORTAL_ACCOUNT_REQUIRED',
        'Ask the patient to verify their portal account for the email on file.'
      );
    const {
      rows: [state],
    } = await client.query(
      `SELECT EXISTS (SELECT 1 FROM invitations WHERE hospital_id = $1 AND patient_link_id = $2
           AND purpose = 'PORTAL_LINK' AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at > now()) AS "hasInvitation",
        EXISTS (SELECT 1 FROM patient_portal_links WHERE hospital_id = $1 AND patient_link_id = $2
          AND status = 'ACTIVE' AND revoked_at IS NULL) AS "hasLink",
        EXISTS (SELECT 1 FROM portal_link_requests WHERE hospital_id = $1 AND patient_link_id = $2
          AND status = 'PENDING') AS "hasRequest"`,
      [hospitalId, patientId]
    );
    if (state.hasInvitation || state.hasRequest || state.hasLink)
      throw new ApiError(
        409,
        'LINKING_IN_PROGRESS',
        'An invitation, pending review, or active link already exists.'
      );

    // The reviewer confirms the patient's identity and email through the hospital's process.
    await client.query(
      `UPDATE hospital_patient_links SET identity_status = 'VERIFIED', email = $4,
        identity_verified_at = now(), verified_by = $3 WHERE hospital_id = $1 AND id = $2`,
      [hospitalId, patientId, userId, email]
    );
    const {
      rows: [saved],
    } = await client.query(
      `INSERT INTO invitations (hospital_id, patient_link_id, recipient_user_id, recipient_email,
          token_digest, purpose, scope, expires_at, invited_by)
       VALUES ($1,$2,$3,$4,$5,'PORTAL_LINK','{"scope":"SELF"}',now()+interval '24 hours',$6)
       RETURNING id, expires_at AS "expiresAt"`,
      [hospitalId, patientId, recipient.id, email, digest(token), userId]
    );
    await audit(client, actor, 'PORTAL_INVITATION_ISSUED', saved.id, { evidenceRef });
    return { ...saved, email };
  });
  const delivery = await sendMail({
    to: invitation.email,
    subject: 'MediShield patient portal invitation',
    text: `Open your MediShield patient account and enter this hospital invitation code. It expires in 24 hours.\n\n${token}`,
    html: `<p>Open your MediShield patient account and enter this hospital invitation code. It expires in 24 hours.</p><p><strong>${token}</strong></p>`,
  });
  if (!delivery.sent) {
    await withTransaction(async (client) => {
      await client.query(
        `UPDATE invitations SET revoked_at = now()
         WHERE hospital_id = $1 AND id = $2 AND consumed_at IS NULL AND revoked_at IS NULL`,
        [invitation.hospitalId, invitation.id]
      );
    });
    throw new ApiError(
      503,
      'PORTAL_EMAIL_UNAVAILABLE',
      'The invitation could not be delivered. Try again.'
    );
  }
  return {
    hospitalId: invitation.hospitalId,
    id: invitation.id,
    expiresAt: invitation.expiresAt,
    status: 'PENDING',
  };
}

export function acceptInvitation({ invitationToken, ...context }) {
  return patientScope(context, async (client, actor) => {
    const tokenDigest = digest(invitationToken);
    const {
      rows: [candidate],
    } = await client.query(
      `SELECT i.id, i.hospital_id, i.patient_link_id, i.recipient_user_id, i.recipient_email
       FROM invitations i JOIN hospitals h ON h.id = i.hospital_id AND h.status = 'ACTIVE'
       WHERE i.token_digest = $1 AND i.purpose = 'PORTAL_LINK' AND i.patient_link_id IS NOT NULL AND i.revoked_at IS NULL`,
      [tokenDigest]
    );
    if (!candidate) throw invitationExpired();
    if (
      candidate.recipient_user_id !== actor.userId ||
      candidate.recipient_email !== actor.email.toLowerCase()
    )
      throw recipientMismatch();
    const hospitalId = candidate.hospital_id;
    await hospitalScope(client, hospitalId);
    const patient = await localPatient(client, hospitalId, candidate.patient_link_id, true);
    if (patient.email !== candidate.recipient_email || patient.identityStatus !== 'VERIFIED')
      throw invitationExpired();
    const {
      rows: [prior],
    } = await client.query(
      `SELECT id, status FROM portal_link_requests WHERE hospital_id = $1 AND patient_link_id = $2
       AND invitation_id = $3 AND user_id = $4`,
      [hospitalId, patient.id, candidate.id, actor.userId]
    );
    if (prior) return { ...prior, replayed: true };
    const { rowCount } = await client.query(
      `UPDATE invitations SET consumed_at = now(), accepted_by = $3 WHERE id = $1 AND hospital_id = $2
       AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at > now()`,
      [candidate.id, hospitalId, actor.userId]
    );
    if (!rowCount) throw invitationExpired();
    const {
      rows: [created],
    } = await client.query(
      `INSERT INTO portal_link_requests (hospital_id, patient_link_id, invitation_id, user_id)
       VALUES ($1,$2,$3,$4) RETURNING id, status`,
      [hospitalId, patient.id, candidate.id, actor.userId]
    );
    await audit(client, { ...actor, hospitalId }, 'PORTAL_LINK_REQUESTED', created.id);
    return created;
  });
}

export function reviewRequest({
  patientId,
  linkRequestId,
  decision,
  expectedVersion,
  evidenceRef,
  reason,
  ...context
}) {
  return reviewerScope(context, async (client, actor) => {
    const { hospitalId } = actor;
    const patient = await localPatient(client, hospitalId, patientId, true);
    const {
      rows: [request],
    } = await client.query(
      `SELECT q.id, q.user_id, q.status, q.version, i.recipient_user_id, i.recipient_email
       FROM portal_link_requests q JOIN invitations i ON i.id = q.invitation_id
         AND i.hospital_id = q.hospital_id AND i.patient_link_id = q.patient_link_id AND i.purpose = 'PORTAL_LINK'
       WHERE q.hospital_id = $1 AND q.patient_link_id = $2 AND q.id = $3 FOR UPDATE OF q`,
      [hospitalId, patientId, linkRequestId]
    );
    if (!request) throw new ApiError(404, 'LINK_REQUEST_NOT_FOUND', 'Link request not found.');
    checkVersion(request.version, expectedVersion);
    if (request.status !== 'PENDING')
      throw new ApiError(409, 'LINK_REQUEST_CLOSED', 'This request has already been reviewed.');

    let link = null;
    if (decision === 'APPROVE') {
      if (
        request.user_id !== request.recipient_user_id ||
        patient.email !== request.recipient_email ||
        patient.identityStatus !== 'VERIFIED'
      )
        throw new ApiError(
          422,
          'IDENTITY_REVIEW_REQUIRED',
          'The current hospital identity or verified email no longer matches this invitation.'
        );
      const { rowCount } = await client.query(
        `SELECT u.id FROM users u WHERE id = $1 AND lower(email) = $2 AND status = 'ACTIVE'
           AND email_verified_at IS NOT NULL AND ${portalRole} FOR SHARE OF u`,
        [request.user_id, patient.email]
      );
      if (!rowCount)
        throw new ApiError(
          422,
          'PORTAL_ACCOUNT_REQUIRED',
          'The intended patient account is unavailable.'
        );
      await portalLock(client, 'hospital-account', `${hospitalId}:${request.user_id}`);
      const existing = await client.query(
        `SELECT 1 FROM patient_portal_links WHERE hospital_id = $1 AND status = 'ACTIVE'
          AND revoked_at IS NULL AND (patient_link_id = $2 OR user_id = $3)`,
        [hospitalId, patientId, request.user_id]
      );
      if (existing.rowCount)
        throw new ApiError(
          409,
          'DUPLICATE_LINK',
          'An active link already exists for this account or record.'
        );
      const saved = await client.query(
        `INSERT INTO patient_portal_links (hospital_id, patient_link_id, user_id, request_id, verified_at, verified_by)
         VALUES ($1,$2,$3,$4,now(),$5) RETURNING id, status, version`,
        [hospitalId, patientId, request.user_id, request.id, actor.userId]
      );
      link = saved.rows[0];
    }
    const {
      rows: [updated],
    } = await client.query(
      `UPDATE portal_link_requests SET status = $3, reviewed_by = $4, reviewed_at = now(),
        reason = $5, evidence_reference = $6 WHERE hospital_id = $1 AND id = $2 RETURNING status, version`,
      [hospitalId, request.id, link ? 'APPROVED' : 'REJECTED', actor.userId, reason, evidenceRef]
    );
    await audit(client, actor, link ? 'PORTAL_LINK_APPROVED' : 'PORTAL_LINK_REJECTED', request.id);
    return link ? { linkId: link.id, status: link.status, version: link.version } : updated;
  });
}

export function revokeLink({ patientId, linkId, expectedVersion, reason, ...context }) {
  return reviewerScope(context, async (client, actor) => {
    const { hospitalId } = actor;
    const {
      rows: [link],
    } = await client.query(
      `SELECT version, status, request_id FROM patient_portal_links
       WHERE hospital_id = $1 AND patient_link_id = $2 AND id = $3 FOR UPDATE`,
      [hospitalId, patientId, linkId]
    );
    if (!link) throw new ApiError(404, 'LINK_NOT_FOUND', 'Link not found.');
    checkVersion(link.version, expectedVersion);
    if (link.status !== 'ACTIVE')
      throw new ApiError(409, 'LINK_ALREADY_CLOSED', 'The portal link is already closed.');
    const {
      rows: [updated],
    } = await client.query(
      `UPDATE patient_portal_links SET status = 'REVOKED', revoked_at = now(), revocation_reason = $3
       WHERE hospital_id = $1 AND id = $2 RETURNING id,status,version`,
      [hospitalId, linkId, reason]
    );
    if (link.request_id)
      await client.query(
        `UPDATE portal_link_requests SET status = 'REVOKED' WHERE hospital_id = $1 AND id = $2`,
        [hospitalId, link.request_id]
      );
    await audit(client, actor, 'PORTAL_LINK_REVOKED', linkId);
    return updated;
  });
}

const activeLinks = `FROM patient_portal_links pl
 JOIN hospitals h ON h.id = pl.hospital_id AND h.status = 'ACTIVE'
 JOIN hospital_patient_links l ON l.hospital_id = pl.hospital_id AND l.id = pl.patient_link_id
 JOIN patients p ON p.id = l.patient_id
 WHERE pl.user_id = $1 AND pl.status = 'ACTIVE' AND pl.revoked_at IS NULL
 AND l.identity_status = 'VERIFIED' AND ${eligiblePatient}`;

export function portalMe(context) {
  return patientScope(context, async (client, actor) => {
    const { rows } = await client.query(
      `SELECT pl.id, pl.hospital_id AS "hospitalId", h.display_name AS "hospitalName", pl.status
       ${activeLinks} ORDER BY pl.id`,
      [actor.userId]
    );
    return { userId: actor.userId, email: actor.email, links: rows };
  });
}

export function portalLink({ linkId, ...context }) {
  return patientScope(context, async (client, actor) => {
    const {
      rows: [link],
    } = await client.query(
      `SELECT pl.id, h.display_name AS "hospitalName", pl.hospital_id AS "hospitalId",
        coalesce(l.local_display_name,p.display_name,concat_ws(' ',p.given_name,p.family_name)) AS "displayName",
        pl.verified_at AS "verifiedAt", pl.status ${activeLinks} AND pl.id = $2`,
      [actor.userId, linkId]
    );
    if (!link) throw new ApiError(404, 'LINK_NOT_FOUND', 'Link not found.');
    await audit(client, { ...actor, hospitalId: link.hospitalId }, 'PORTAL_LINK_VIEWED', linkId);
    return link;
  });
}

export function portalRequests({ cursor, limit, ...context }) {
  return patientScope(context, async (client, actor) => {
    const { rows } = await client.query(
      `SELECT q.id, q.status, h.display_name AS "hospitalName", q.created_at AS "createdAt"
       FROM portal_link_requests q JOIN hospitals h ON h.id = q.hospital_id
       WHERE q.user_id = $1 AND ($2::uuid IS NULL OR (q.created_at,q.id) < (
         SELECT created_at,id FROM portal_link_requests WHERE user_id = $1 AND id = $2
       )) ORDER BY q.created_at DESC,q.id DESC LIMIT $3`,
      [actor.userId, cursor ?? null, limit + 1]
    );
    const items = rows.slice(0, limit);
    return { items, nextCursor: rows.length > limit ? items.at(-1).id : null };
  });
}
