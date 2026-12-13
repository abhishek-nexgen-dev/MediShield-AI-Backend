# Reception patient lookup and details

Base path `/api/v1/patients`. Both endpoints require an active `RECEPTIONIST` assignment in the selected hospital. Bearer access tokens and the staff session cookie are supported. Web requests include credentials and `X-Hospital-Context` set to the hospital displayed in the workspace. A mismatch returns `409 HOSPITAL_CONTEXT_CHANGED`. The server always derives database scope from the verified session.

Responses use `Cache-Control: no-store`. The lookup and detail endpoints share a limit of 60 accepted reads per receptionist and hospital in a rolling minute. Reads over the limit receive `429 RATE_LIMITED`. Authorized reads audit the actor, hospital, outcome, and matched local record when applicable. The audit excludes search text, MRNs, demographics, and supplied request IDs.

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

`GET /api/v1/patients/{patientId}` accepts the local UUID returned by lookup. The `data` envelope includes `hospitalId`, `id`, `mrn`, `displayName`, `identityStatus`, `patientStatus`, `dateOfBirth` (date only), `birthDateEstimated`, `phone`, and `email`. Missing date of birth and hospital contact fields are returned as `null`. Clinical records and global patient IDs are outside this contract.

Both endpoints return `401` for a missing or expired session, `403` for a role outside reception, and `422` for invalid input. A lookup sent in another media type returns `415 UNSUPPORTED_MEDIA_TYPE`. A request for a missing or out-of-scope detail returns the same `404 PATIENT_NOT_FOUND`.
