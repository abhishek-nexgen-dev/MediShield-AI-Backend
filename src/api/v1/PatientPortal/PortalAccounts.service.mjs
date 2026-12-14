import { randomBytes } from 'node:crypto';
import { query, withTransaction } from '../../../config/db.config.mjs';
import { mailTransporter } from '../../../config/mail.config.mjs';
import { ApiError } from '../../../utils/ApiError.mjs';
import { hashPassword } from '../../../utils/password.mjs';
import { sendMail } from '../Email/Email.service.mjs';
import { digest, limitPublicPortalAction, portalLock } from './PortalBudget.mjs';

export function requirePortalMail() {
  if (!mailTransporter)
    throw new ApiError(503, 'PORTAL_EMAIL_UNAVAILABLE', 'Patient portal email is unavailable.');
}

export async function beginSignup({ email, ip }) {
  requirePortalMail();
  await limitPublicPortalAction(ip, 'PORTAL_SIGNUP_ATTEMPT', 20);
  const token = randomBytes(32).toString('base64url');
  const deliver = await withTransaction(async (client) => {
    await portalLock(client, 'signup', email);
    const {
      rows: [state],
    } = await client.query(
      `SELECT EXISTS (SELECT 1 FROM users WHERE lower(email) = $1) AS registered,
       (SELECT count(*)::int FROM auth_challenges WHERE recipient_email = $1 AND purpose = 'PATIENT_PORTAL_EMAIL'
         AND created_at > now() - interval '15 minutes') AS sent`,
      [email]
    );
    if (state.registered || state.sent >= 3) return false;
    await client.query(
      `INSERT INTO auth_challenges (purpose, challenge_digest, recipient_email, expires_at)
       VALUES ('PATIENT_PORTAL_EMAIL', $1, $2, now() + interval '30 minutes')`,
      [digest(token), email]
    );
    return true;
  });
  if (deliver)
    void sendMail({
      to: email,
      subject: 'MediShield patient account verification',
      text: `Enter this code on the MediShield patient account verification page. It expires in 30 minutes.\n\n${token}\n\nIf you did not request this, ignore this email.`,
      html: `<p>Enter this code on the MediShield patient account verification page. It expires in 30 minutes.</p><p><strong>${token}</strong></p><p>If you did not request this, ignore this email.</p>`,
    });
  return { status: 'VERIFICATION_REQUIRED' };
}

const challengeSql = `SELECT recipient_email AS email FROM auth_challenges WHERE challenge_digest = $1
  AND purpose = 'PATIENT_PORTAL_EMAIL' AND consumed_at IS NULL AND expires_at > now()`;
const expiredChallenge = () =>
  new ApiError(410, 'CHALLENGE_EXPIRED', 'This code is invalid, expired, or already used.');

export async function verifySignup({ token, password, ip }) {
  await limitPublicPortalAction(ip, 'PORTAL_VERIFY_ATTEMPT', 20);
  const tokenDigest = digest(token);
  const {
    rows: [challenge],
  } = await query(challengeSql, [tokenDigest]);
  if (!challenge) throw expiredChallenge();
  const passwordHash = await hashPassword(password);
  return withTransaction(async (client) => {
    await portalLock(client, 'signup', challenge.email);
    const { rowCount } = await client.query(challengeSql, [tokenDigest]);
    if (!rowCount) throw expiredChallenge();
    const {
      rows: [user],
    } = await client.query(
      `INSERT INTO users (email, password_hash, display_name, status, email_verified_at)
       VALUES ($1, $2, 'Patient', 'ACTIVE', now()) ON CONFLICT DO NOTHING RETURNING id`,
      [challenge.email, passwordHash]
    );
    if (!user) throw expiredChallenge();
    const role = await client.query(
      `INSERT INTO portal_account_roles (user_id, role_id)
       SELECT $1, id FROM roles WHERE code = 'PATIENT' AND scope = 'PORTAL'`,
      [user.id]
    );
    if (!role.rowCount)
      throw new ApiError(503, 'PORTAL_UNAVAILABLE', 'Patient sign-in is unavailable.');
    await client.query(
      `UPDATE auth_challenges SET consumed_at = now(), user_id = $2
       WHERE recipient_email = $1 AND purpose = 'PATIENT_PORTAL_EMAIL' AND consumed_at IS NULL`,
      [challenge.email, user.id]
    );
    await client.query(
      `INSERT INTO audit_events (actor_user_id, action, resource_type, resource_id, outcome)
       VALUES ($1, 'PORTAL_ACCOUNT_VERIFIED', 'USER', $1, 'SUCCESS')`,
      [user.id]
    );
    return { status: 'VERIFIED_UNLINKED' };
  });
}
