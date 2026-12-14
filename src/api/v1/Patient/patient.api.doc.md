# Reception patient lookup, details, and registration

Base path `/api/v1/patients`. These endpoints require an active `RECEPTIONIST` assignment in the selected hospital. Bearer access tokens and the staff session cookie are supported. Web requests include credentials and `X-Hospital-Context` set to the hospital displayed in the workspace. A mismatch returns `409 HOSPITAL_CONTEXT_CHANGED`. The server always derives database scope from the verified session.

Responses use `Cache-Control: no-store`. Lookup, detail, and registration requests share a limit of 60 audited operations per receptionist and hospital in a rolling minute. Requests over the limit receive `429 RATE_LIMITED`. Audits record the actor, hospital, outcome, and local record when applicable. The audit excludes search text, MRNs, demographics, and supplied request IDs.

## Search by hospital patient ID or MRN

`POST /api/v1/patients/lookup` accepts `application/json`.

```json
{
  "identifierType": "MRN",
  "identifier": "MRN-DEMO-001"
}
```

Use `PATIENT_ID` for the UUID of the hospital’s patient link and `MRN` for its medical record number. MRNs are matched exactly after trimming input and folding case. Each result includes `hospitalId`, `matchStatus`, and `candidates` in the `data` envelope.

| Match status | Meaning |
| --- | --- |
| `CANDIDATE` | One active link matched. Its local ID, MRN, display name, and identity status are returned. |
| `NO_MATCH` | No record matched in the authorized scope. The candidate list is empty. |
| `AMBIGUOUS` | More than one local link matched, such as imported MRNs that differ only by case. The candidate list is empty. Reception can ask for the full hospital patient ID. |

Archived links, rejected or merged links, and merged or archived patient records are excluded. An identifier belonging to another hospital produces the same result as a missing identifier.

## Patient details for intake

`GET /api/v1/patients/{patientId}` accepts the local UUID returned by lookup or registration. The `data` envelope includes `hospitalId`, `id`, `mrn`, `displayName`, `identityStatus`, `patientStatus`, `dateOfBirth` (date only), `birthDateEstimated`, `sexAtBirth`, `phone`, and `email`. Optional demographics and hospital contact fields are returned as `null` when absent. Clinical records and global patient IDs are outside this contract.

Both endpoints return `401` for a missing or expired session, `403` for a role outside reception, and `422` for invalid input. A lookup sent in another media type returns `415 UNSUPPORTED_MEDIA_TYPE`. A request for a missing or out-of-scope detail returns the same `404 PATIENT_NOT_FOUND`.

## Register a provisional patient

`POST /api/v1/patients` accepts JSON and requires a UUID v4 in the `Idempotency-Key` header. `givenName` is required. Optional fields are `familyName`, `dateOfBirth` in `YYYY-MM-DD` format, `birthDateEstimated` (requires a date when true), `sexAtBirth`, `phone` in E.164 format, and `email`.

On `201 Created`, `data` includes `hospitalId`, the hospital patient `id`, the generated `mrn`, `identityStatus: "PROVISIONAL"`, and `version`. The API saves the person, hospital link, and audit entry in one transaction. Repeating the same key and normalized payload with the same account and hospital returns `200` with the same patient ID. A different payload on that key returns `409 IDEMPOTENCY_CONFLICT`.

The API checks for a possible duplicate in eligible records at the selected hospital. It compares the normalized name and checks for matching dates of birth, a missing date on either record, or a matching local phone or email. An overlapping registration is checked after the first transaction commits. A `409 POSSIBLE_DUPLICATE` response includes `hospitalId`, up to five `candidates` with their local summary and date of birth, and `moreCandidates`. It leaves the existing records intact and creates no patient. Reception can review an exact match and continue from that record.

The admission handoff passes the returned local ID to the protected reception route and reloads the patient from the selected hospital. Registration creates a provisional patient. The [admission workflow](../Admission/admission.api.doc.md) handles clinician approval and bed assignment.
