import { createHash } from 'node:crypto';
import { withTransaction } from '../../../config/db.config.mjs';
import { ApiError } from '../../../utils/ApiError.mjs';

export const digest = (value) => createHash('sha256').update(value).digest();

export function portalLock(client, scope, key) {
  return client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    `portal:${scope}:${key}`,
  ]);
}

export function limitPublicPortalAction(ip, action, maximum) {
  const ipHash = digest(ip ?? 'unknown');
  return withTransaction(async (client) => {
    await portalLock(client, action, ipHash.toString('hex'));
    const {
      rows: [budget],
    } = await client.query(
      `SELECT count(*)::int AS count FROM audit_events
       WHERE ip_hash = $1 AND action = $2 AND occurred_at > now() - interval '15 minutes'`,
      [ipHash, action]
    );
    if (budget.count >= maximum)
      throw new ApiError(429, 'RATE_LIMITED', 'Too many requests. Try again in 15 minutes.');
    await client.query(
      `INSERT INTO audit_events (ip_hash, action, resource_type, outcome)
       VALUES ($1, $2, 'PATIENT_PORTAL', 'ATTEMPTED')`,
      [ipHash, action]
    );
  });
}
