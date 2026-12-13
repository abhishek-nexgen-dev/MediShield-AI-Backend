import { withTransaction } from '../../../config/db.config.mjs';
import { ApiError } from '../../../utils/ApiError.mjs';
import { inventoryCte } from './Hospital.inventory.service.mjs';

export async function getDashboard(staff) {
  if (staff?.role !== 'HOSPITAL_ADMIN') {
    throw new ApiError(
      403,
      'FORBIDDEN',
      'Only the selected hospital administrator can view this dashboard.'
    );
  }

  const { hospitalId } = staff;
  return withTransaction(async (client) => {
    await client.query("SELECT set_config('medishield.hospital_id', $1, true)", [hospitalId]);
    const result = await client.query(
      `
      WITH ${inventoryCte}, recent_events AS (
        (SELECT 'ADMITTED' AS type, admitted_at AS occurred_at
         FROM admissions
         WHERE hospital_id = $1 AND admitted_at IS NOT NULL
         ORDER BY admitted_at DESC LIMIT 8)
        UNION ALL
        (SELECT 'DISCHARGED' AS type, discharged_at AS occurred_at
         FROM admissions
         WHERE hospital_id = $1 AND discharged_at IS NOT NULL
         ORDER BY discharged_at DESC LIMIT 8)
        ORDER BY occurred_at DESC, type
        LIMIT 8
      )
      SELECT
        json_build_object(
          'total', count(*),
          'occupied', count(*) FILTER (WHERE status = 'OCCUPIED'),
          'available', count(*) FILTER (WHERE status = 'AVAILABLE'),
          'cleaning', count(*) FILTER (WHERE status = 'CLEANING'),
          'unavailable', count(*) FILTER (WHERE status IN ('MAINTENANCE', 'OUT_OF_SERVICE'))
        ) AS beds,
        (SELECT count(*)::int FROM admissions
         WHERE hospital_id = $1 AND status IN ('ACTIVE', 'DISCHARGE_PENDING')) AS "activeAdmissions",
        (SELECT coalesce(json_agg(json_build_object('type', type, 'occurredAt', occurred_at)
                 ORDER BY occurred_at DESC, type), '[]'::json)
         FROM recent_events) AS "recentActivity"
      FROM inventory
      `,
      [hospitalId]
    );
    return { hospitalId, ...result.rows[0] };
  });
}
