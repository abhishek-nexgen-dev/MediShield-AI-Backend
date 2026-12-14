# Admission review and bed assignment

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

## Database and verification

New databases include the request’s ward reference in `schema.sql`. The API bootstrap applies the [additive migration](../../../../migrations/001-reception-requested-ward.sql) to existing schemas that have the reception queue. It preserves older rows with a null ward reference. The API uses existing ward and bed inventory and PostgreSQL assignment constraints.

Use a disposable database and fictional staff and patients. Give one doctor an active `care_assignments` record for the test ward and give two staff members active receptionist memberships in that hospital. Verify that an unassigned doctor cannot approve, the receptionist cannot approve, the same key replays, and two independently approved patients competing for one bed leave exactly one admission and assignment. Check that the losing approval remains unconsumed and that another hospital cannot see the new admission.
