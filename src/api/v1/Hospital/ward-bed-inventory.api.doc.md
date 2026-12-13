# Ward and bed inventory

These read-only endpoints require an active `HOSPITAL_ADMIN` or `RECEPTIONIST` assignment. They use the hospital in the verified staff session. The browser sends `X-Hospital-Context` and includes the staff cookies. A mismatched context returns `409 HOSPITAL_CONTEXT_CHANGED`. Bearer tokens are supported. Responses use `Cache-Control: no-store`.

All routes return `data.hospitalId`, `data.items`, and `data.nextCursor`. Pass the returned cursor to continue using the same filters. The default page size is 20 and the maximum is 100. A null cursor marks the last page.

| Endpoint | Filters and rows |
| --- | --- |
| `GET /api/v1/wards` | Lists active wards ordered by code and ID. Each row has ID, code, name, ward type, floor, department, and bed counts by effective status. Active wards with zero beds are included. |
| `GET /api/v1/wards/{wardId}/beds` | Lists active beds in the specified active ward. Defaults to all statuses. The response includes `data.ward` with its ID, code, and name. |
| `GET /api/v1/beds/availability` | Lists active beds in active wards across the selected hospital. Accepts an optional `wardId`. By default it returns available beds. If readiness is supplied without a status, it returns all effective statuses at that readiness. |

Bed endpoints accept `status` (`ALL`, `AVAILABLE`, `OCCUPIED`, `CLEANING`, `MAINTENANCE`, or `OUT_OF_SERVICE`) and `readiness` (`READY`, `CLEANING`, `MAINTENANCE`, or `OUT_OF_SERVICE`). Both filters apply when specified. Beds are ordered by ward code, label, and ID. Each row has bed ID, label, type, and ward identity, plus effective status and stored readiness.

An open bed assignment means effective status is `OCCUPIED`. A ready bed without an open assignment is `AVAILABLE`. Other unoccupied beds use their stored readiness as the effective status. Ward and dashboard counts use these mutually exclusive categories. The web out-of-service filter uses stored readiness, so it also shows a bed that still has an open assignment. Bed responses contain inventory fields only.

The API returns `401` for an invalid session, `403 SCOPE_DENIED` for other roles, `404 WARD_NOT_FOUND` for an inactive, missing, or out-of-scope ward, and `422 VALIDATION_ERROR` for invalid filters. A valid cursor that cannot be found in the current scope gives an empty page. A listing is a snapshot. Admission code must check bed availability in its assignment transaction.

## Isolated test data

After booting the backend against a fresh disposable database, connect psql to that database and apply [the fictional inventory fixture](./__tests__/fixtures/ward-inventory.sql) with `\i src/api/v1/Hospital/__tests__/fixtures/ward-inventory.sql` from the backend root. Assign test staff to Fiction Alpha and Fiction Beta. Alpha includes occupied, ready, cleaning, maintenance, and out-of-service beds, an active ward with zero beds, and an inactive ward. Beta has no available beds. Fiction Hidden provides records for hospital isolation checks.
