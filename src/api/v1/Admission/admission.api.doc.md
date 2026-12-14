# Admission review, bed assignment, and wristbands

All endpoints use the selected hospital from the staff session. The web client supplies `X-Hospital-Context`. A stale hospital selection returns `409 HOSPITAL_CONTEXT_CHANGED`. Responses use `Cache-Control: no-store`.

## Request and record a clinician decision

| Endpoint | Who can use it | Request and result |
| --- | --- | --- |
| `POST /api/v1/reception/queue` | Receptionist | Send the local `patientId`, `wardId`, and `identityConfirmed: true` after checking the patient. The service assigns an active doctor with a current assignment to that ward and returns the request ID, ward ID, and `IN_REVIEW` status. Retrying an open request for the same patient and ward returns the existing request. |
| `GET /api/v1/reception/queue` | Receptionist or assigned doctor | Reception sends `patientId` and receives the current request and approval ID if available. Doctors receive up to `limit` pending requests assigned to them in their current wards. The default limit is 20 and the maximum is 100. |
| `POST /api/v1/reception/queue/{visitId}/admission-decisions` | Assigned doctor | Send the requested `wardId`, `expectedVersion`, and `decision` as `APPROVE_ADMISSION` or `REJECT_ADMISSION`. The service checks current ward assignment and returns the saved decision ID and status. |

The intake workflow uses the patient’s hospital link and records the receptionist’s identity confirmation. Provisional demographic records remain provisional. Clinician approval anchors the patient to the requested ward. Reception sees the approval and the inventory for that ward once the doctor makes a decision.

## Admit a patient

`POST /api/v1/admissions` requires a receptionist session, a UUID v4 `Idempotency-Key` header, and JSON with `patientId`, `admissionDecisionId`, and `bedId`. A successful request returns `201` with the admission ID, encounter number, patient ID, bed ID, status, version, and admission timestamp. Retrying the same request under the same account and hospital returns the saved admission with `200`. A changed payload on that key receives `409 IDEMPOTENCY_CONFLICT`.

The API checks the patient, active admission, clinician approval, approved ward, and bed readiness again inside PostgreSQL. It saves the admission, bed assignment, decision consumption, queue status, and audit event in one transaction. Simultaneous requests for one bed leave a single admission and assignment. The losing request receives `409 BED_OCCUPIED` and retains its unused approval. Cleaning, maintenance, and out-of-service beds return `409 BED_UNAVAILABLE`. Hidden patient, request, and bed records use scoped `404` responses.

`GET /api/v1/admissions` returns the selected hospital’s active and discharge-pending admissions for reception. It includes the admission ID, local patient identity, and current ward and bed if assigned. Optional `patientId` filters the list. Use `limit` and the returned `nextCursor` for pagination.

## Admission details and wristbands

Use an active `RECEPTIONIST` session. Issuance and reprints require a private `WRISTBAND_TOKEN_KEY` of at least 32 characters. Keep the same key across restarts and API instances. Set `WRISTBAND_TTL_HOURS` to a positive whole number of hours to set the lifetime of newly issued wristbands. The default is 168 hours. After a key change, existing unexpired bands can still resolve by digest and must be replaced if a new print is needed.

| Endpoint | Request and result |
| --- | --- |
| `GET /api/v1/admissions/{admissionId}` | Returns `200` with intake and current bed details. `wristband` is either `null` or contains `id`, `expiresAt`, and `expired`. |
| `POST /api/v1/admissions/{admissionId}/wristbands` | Send `{}` to issue the first wristband. To replace the recorded band, send `replaceExisting` set to `true` and its `expectedWristbandId`. Returns `201` with `id`, `admissionId`, `expiresAt`, and `qrPayload`. |
| `POST /api/v1/admissions/{admissionId}/wristbands/reprint` | Send the current `wristbandId`. Returns `200` with the original ID, expiry, and payload. |
| `POST /api/v1/wristbands/resolve` | Send the decoded `qrPayload` as JSON. Returns `200` with `admissionId`, hospital-local `patientId`, `displayName`, and `bandStatus` set to `ACTIVE`. |

The QR contains an opaque `ms:wristband:<token>` payload. PostgreSQL stores its SHA-256 digest. Issuance, replacement, reprint preparation, and successful resolution are audited. Concurrent issuance requests leave one current band, and replacement revokes the old code in the same transaction. The resolver requires a staff session. Issuance and reprint require an eligible active or discharge-pending admission.

| Error | Meaning |
| --- | --- |
| `404 ADMISSION_NOT_FOUND` or `404 INVALID_OR_OUT_OF_SCOPE_BAND` | The record is missing or outside the selected hospital. |
| `409 ACTIVE_WRISTBAND_EXISTS` | The admission already has a current band. Refresh the details and prepare a reprint or replacement. |
| `409 WRISTBAND_CHANGED` | The expected band has changed. Refresh the details. |
| `409 WRISTBAND_KEY_CHANGED` | The key differs from the one used at issuance. Replace the wristband before printing. |
| `410 BAND_EXPIRED_OR_REVOKED` | The band is expired or revoked, or its admission is closed. |
| `422 ADMISSION_CLOSED` | The admission is ineligible for issue or reprint. |
| `503 WRISTBANDS_UNCONFIGURED` | The backend has no issuance key. |

## Transfer, discharge, and visit history

These endpoints use the selected hospital and return `Cache-Control: no-store`. Reads with pagination accept `cursor` and `limit`, with a default of 20 and a maximum of 100. Use `nextCursor` to request the next page. A doctor needs an active assignment to the admission or its current ward. For discharged visits, the last bed assignment identifies the ward.

| Endpoint | Who can use it | Request and result |
| --- | --- | --- |
| `GET /api/v1/patients/{patientId}/visits` | Receptionist | Lists the local patient’s visits, including closed ones, with admission and discharge times. |
| `GET /api/v1/admissions/{admissionId}/bed-history` | Receptionist or assigned doctor | Lists timestamped bed assignments with ward and bed labels. An open assignment has a null end time. |
| `POST /api/v1/admissions/{admissionId}/transfer` | Receptionist | Send `targetWardId`, `targetBedId`, `reason`, and the admission’s `expectedVersion`. Returns the new assignment location and admission version. |
| `GET /api/v1/doctor/admissions` | Assigned doctor | Lists assigned active, discharge-pending, and discharged admissions. `GET /api/v1/admissions/{admissionId}` also supplies the most recent discharge summary to the assigned doctor. Reception receives operational admission data. |
| `POST /api/v1/admissions/{admissionId}/discharge-summaries` | Assigned doctor | Send `reason` to create a draft. The same draft and reason replay with `200`. |
| `PATCH /api/v1/discharge-summaries/{summaryId}` | Assigned doctor | Send the summary’s `expectedVersion`, `summaryText`, and `dischargeInstructions`. Optional fields are `diagnosisSummary` and `followUpInstructions`. Returns the updated draft. |
| `POST /api/v1/discharge-summaries/{summaryId}/sign` | Assigned doctor | Send the summary’s `expectedVersion` and `reviewed` set to `true`. A UUID v4 `Idempotency-Key` is required. Returns the signed summary, which is protected from edits. |
| `POST /api/v1/admissions/{admissionId}/discharge` | Assigned doctor | Send the admission’s `expectedVersion` and signed `summaryId` with a UUID v4 `Idempotency-Key`. Returns the admission’s status, discharge time, and version. |
| `POST /api/v1/patients/{patientId}/record-releases` | Assigned doctor | For a discharged visit, send `sourceType` as `DISCHARGE_SUMMARY`, the summary ID as `sourceId`, its returned `version` as `sourceVersion`, `audience` as `PATIENT`, and a `reason`. Returns the release ID and status. An existing active release replays with `200`. |
| `GET /api/v1/ward/beds/cleaning` | Assigned ward staff | Lists unoccupied beds in cleaning in assigned wards. Each item has a bed ID, label, ward, and version. |
| `POST /api/v1/beds/{bedId}/readiness` | Assigned ward staff | Send `status` as `READY`, the bed’s `expectedVersion`, and a `reason`. Returns the new readiness and version. |

Transfer closes the old assignment and makes the new one in the same transaction. It blocks reserved, in-progress, and review-required doses. Signing and discharge also block scheduled doses. These operations return `409 ACTIVE_DOSE_REVIEW_REQUIRED` while review is needed. Discharge also requires the latest signed summary, ends device assignments, revokes the wristband, and completes a linked reception queue entry. Transfer and discharge put the vacated bed into `CLEANING` if its stored readiness was `READY`. Beds in maintenance or out of service retain that status. Cleaning beds remain unavailable until ward staff mark them ready.

Version conflicts return `409 VERSION_CONFLICT`. Idempotent sign and discharge retries with the same actor, key, and payload return the saved result. A changed payload returns `409 IDEMPOTENCY_CONFLICT`. Concurrent transfer attempts to one bed leave a single open assignment. The other staff member sees `409 BED_OCCUPIED`. Release records are persisted for future verified patient access.

## Database and verification

New databases include the request’s ward reference in `schema.sql`. The API bootstrap applies the [additive migration](../../../../migrations/001-reception-requested-ward.sql) to existing schemas that have the reception queue. It preserves older rows with a null ward reference. The API uses existing ward and bed inventory and PostgreSQL assignment constraints.

Use a disposable database and fictional staff and patients. Give one doctor an active `care_assignments` record for the test ward and give two staff members active receptionist memberships in that hospital. Verify that an unassigned doctor cannot approve, the receptionist cannot approve, the same key replays, and two independently approved patients competing for one bed leave exactly one admission and assignment. Check that the losing approval remains unconsumed and that another hospital cannot see the new admission.

With wristbands enabled, verify same-code reprint, concurrent issuance, explicit replacement, rejection of an expired or closed wristband, and hospital isolation. The browser check exercises the print document with fictional records. Physical printer verification remains pending.
