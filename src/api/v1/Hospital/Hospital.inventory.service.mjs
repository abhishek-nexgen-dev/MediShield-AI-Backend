import { withTransaction } from '../../../config/db.config.mjs';
import { ApiError } from '../../../utils/ApiError.mjs';

// Occupancy comes from an open assignment. Readiness is independent of occupancy.
export const inventoryCte = `
  inventory AS (
    SELECT b.id, b.ward_id AS "wardId", w.name AS "wardName", w.code AS "wardCode",
           b.label, b.bed_type AS "bedType", b.readiness,
           CASE
             WHEN a.id IS NOT NULL THEN 'OCCUPIED'
             WHEN b.readiness = 'READY' THEN 'AVAILABLE'
             ELSE b.readiness
           END AS status
    FROM beds b
    JOIN wards w ON w.hospital_id = b.hospital_id AND w.id = b.ward_id
    LEFT JOIN bed_assignments a ON a.hospital_id = b.hospital_id AND a.bed_id = b.id
      AND a.ended_at IS NULL
    WHERE b.hospital_id = $1 AND b.active AND w.active
  )
`;

async function withInventoryAccess({ staff, expectedHospitalId }, read) {
  if (!staff || !['HOSPITAL_ADMIN', 'RECEPTIONIST'].includes(staff.role)) {
    throw new ApiError(
      403,
      'SCOPE_DENIED',
      'Hospital administration or reception access is required.'
    );
  }
  const { hospitalId } = staff;
  if (expectedHospitalId && expectedHospitalId !== hospitalId) {
    throw new ApiError(409, 'HOSPITAL_CONTEXT_CHANGED', 'The selected hospital has changed.');
  }
  return withTransaction(async (client) => {
    await client.query("SELECT set_config('medishield.hospital_id', $1, true)", [hospitalId]);
    return { hospitalId, ...(await read(client, hospitalId)) };
  });
}

function page(rows, limit) {
  const items = rows.slice(0, limit);
  return { items, nextCursor: rows.length > limit ? items.at(-1).id : null };
}

export function listWards({ limit, cursor, ...context }) {
  return withInventoryAccess(context, async (client, hospitalId) => {
    const { rows } = await client.query(
      `
      WITH ${inventoryCte}, ward_page AS (
        SELECT w.id, w.name, w.code, w.ward_type AS "wardType", w.floor, d.name AS department
        FROM wards w
        JOIN departments d ON d.hospital_id = w.hospital_id AND d.id = w.department_id
        WHERE w.hospital_id = $1 AND w.active
          AND ($2::uuid IS NULL OR (w.code, w.id) > (
            SELECT c.code, c.id FROM wards c WHERE c.hospital_id = $1 AND c.id = $2
          ))
        ORDER BY w.code, w.id LIMIT $3
      )
      SELECT w.*, json_build_object(
        'total', count(b.id),
        'occupied', count(*) FILTER (WHERE b.status = 'OCCUPIED'),
        'available', count(*) FILTER (WHERE b.status = 'AVAILABLE'),
        'cleaning', count(*) FILTER (WHERE b.status = 'CLEANING'),
        'maintenance', count(*) FILTER (WHERE b.status = 'MAINTENANCE'),
        'outOfService', count(*) FILTER (WHERE b.status = 'OUT_OF_SERVICE')
      ) AS beds
      FROM ward_page w
      LEFT JOIN inventory b ON b."wardId" = w.id
      GROUP BY w.id, w.name, w.code, w."wardType", w.floor, w.department
      ORDER BY w.code, w.id
      `,
      [hospitalId, cursor ?? null, limit + 1]
    );
    return page(rows, limit);
  });
}

export function listBeds({ wardId, status, readiness, cursor, limit, ...context }) {
  return withInventoryAccess(context, async (client, hospitalId) => {
    const {
      rows: [result],
    } = await client.query(
      `
      WITH ${inventoryCte}, selected_ward AS (
        SELECT id, code, name FROM wards WHERE hospital_id = $1 AND id = $2 AND active
      ), bed_page AS (
        SELECT * FROM inventory i
        WHERE ($2::uuid IS NULL OR i."wardId" IN (SELECT id FROM selected_ward))
          AND ($3::text IS NULL OR i.status = $3)
          AND ($4::text IS NULL OR i.readiness = $4)
          AND ($5::uuid IS NULL OR (i."wardCode", i.label, i.id) > (
            SELECT w.code, b.label, b.id FROM beds b
            JOIN wards w ON w.hospital_id = b.hospital_id AND w.id = b.ward_id
            WHERE b.hospital_id = $1 AND b.id = $5
              AND ($2::uuid IS NULL OR b.ward_id = $2)
          ))
        ORDER BY i."wardCode", i.label, i.id LIMIT $6
      )
      SELECT
        (SELECT row_to_json(w) FROM selected_ward w) AS ward,
        (SELECT coalesce(json_agg(b ORDER BY b."wardCode", b.label, b.id), '[]'::json) FROM bed_page b) AS beds
      `,
      [
        hospitalId,
        wardId ?? null,
        status === 'ALL' ? null : status,
        readiness ?? null,
        cursor ?? null,
        limit + 1,
      ]
    );
    if (wardId && !result.ward) throw new ApiError(404, 'WARD_NOT_FOUND', 'Ward not found.');
    return { ward: result.ward, ...page(result.beds, limit) };
  });
}
