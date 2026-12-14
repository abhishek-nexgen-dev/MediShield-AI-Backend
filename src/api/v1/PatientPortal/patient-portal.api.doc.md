# Patient sign-in and hospital record linking

The verified web account is at `/patient-access`. It shows approved hospital links and the status of the patient's own requests. The clinical dashboard, released record views, caregiver grants, and uploads are tracked as later tasks.

## Patient accounts

| Method and path | Request | Result |
| --- | --- | --- |
| `POST /api/v1/patient-portal/accounts` | Send `email`. | `202 VERIFICATION_REQUIRED`. The response is the same for existing accounts. If the address can register, a verification code is emailed. |
| `POST /api/v1/patient-portal/accounts/verify` | Send `token`, `password`, and `confirmPassword`. Passwords must be 12 to 128 characters. | `200 VERIFIED_UNLINKED`. The code expires after 30 minutes and can be used once. |
| `POST /api/v1/auth/login` | Send `email`, `password`, and `contextType` set to `PATIENT`. | Returns account metadata and sets patient-specific HttpOnly session cookies. |
| `POST /api/v1/auth/refresh` | Send `contextType` set to `PATIENT` with the patient refresh cookie. | Rotates the patient cookies. |
| `POST /api/v1/patient-portal/logout` | Send an empty JSON object with the patient session. | Revokes that session and clears its cookies. |
| `GET /api/v1/patient-portal/me` | Use the patient session. | Returns the account email and active links to eligible hospital records. A newly verified account has an empty list. |
| `GET /api/v1/patient-portal/links/{linkId}` | Use the patient session and an active link belonging to that account. | Returns the hospital, the linked record's display name, and the verification timestamp. Unknown, foreign, and revoked links return `404 LINK_NOT_FOUND`. |

PostgreSQL stores verification-code digests. A pending email challenge does not create an account or reserve the email in the users table. The patient chooses their password only after they receive the code. Existing staff accounts keep their own session cookies. The active patient role and current session are checked on protected requests. Portal responses use `Cache-Control: no-store`. Browser writes require JSON and the configured CORS origin.

## Invite and review

A reviewer needs an active receptionist membership in the same hospital and an explicit `PATIENT_PORTAL_REVIEW` membership permission. The migration registers the permission. Grant it only to authorized intake identity reviewers using the hospital's approved staff provisioning process. The reviewer must independently check the patient's identity and their own email on the hospital record. Use an internal evidence reference for that check.

| Method and path | Who can use it | Request and result |
| --- | --- | --- |
| `GET /api/v1/patients/{patientId}/portal-linking` | Hospital reviewer | Shows the record version, email on file, and current invitation, request, or active link. |
| `POST /api/v1/patients/{patientId}/portal-invitations` | Hospital reviewer | Send the patient record's `expectedVersion`, `evidenceRef`, and explicit `identityConfirmed` and `contactConfirmed` values of `true`. If the record lacks an email, send the independently confirmed `verifiedEmail`. A verified portal account for the same email must exist. The recipient-bound code is emailed and expires in 24 hours. |
| `POST /api/v1/patient-portal/link-requests` | Intended patient account | Send `invitationToken`. Returns a request with status `PENDING`. An identical retry by the intended account returns the saved request. |
| `GET /api/v1/patient-portal/link-requests` | Patient account | Returns that account's requests. Use the returned `nextCursor` with the optional `cursor` and `limit` query parameters. |
| `POST /api/v1/patients/{patientId}/portal-link-requests/{requestId}/review` | Hospital reviewer | Send `decision` as `APPROVE` or `REJECT`, plus `expectedVersion`, `evidenceRef`, and `reason`. Approval also requires `identityConfirmed: true`. Approval returns an active link ID and version. |
| `POST /api/v1/patients/{patientId}/portal-links/{linkId}/revoke` | Hospital reviewer | Send the link's `expectedVersion` and a `reason`. Revocation removes the link from the portal and preserves the hospital record and review history. |

The email-only account starts with no medical record access. Matching the signup email to hospital demographics never authorizes a link. Approval rechecks the hospital, patient record, recipient, contact, account, and request version. The service audits issue, submission, review, view, and revoke actions. Codes and verification passwords are excluded from the audit.

## Local configuration

Use the backend SMTP settings in [the environment example](../../../../.env.example). Set `MAIL_ENABLED=true` and configure a sender and inbox appropriate to the environment. Local tests use a loopback SMTP inbox and fictional recipients. Production SMTP delivery depends on the configured sender.

The API initializes new databases from [schema.sql](../../../../schema.sql) and applies [migration 002](../../../../migrations/002-patient-portal-linking.sql) to existing full schemas. The read policies for portal links and requests use the authenticated patient account as transaction-local context.

For a fictional reviewer, run the following in a disposable database after looking up the active receptionist membership's UUID. Bind the membership UUID as `$1`.

```sql
INSERT INTO membership_permissions (hospital_id, membership_id, permission_id, allowed)
SELECT m.hospital_id, m.id, p.id, true
FROM memberships m JOIN roles r ON r.id = m.role_id
CROSS JOIN permissions p
WHERE m.id = $1 AND m.status = 'ACTIVE' AND r.code = 'RECEPTIONIST'
  AND p.code = 'PATIENT_PORTAL_REVIEW'
ON CONFLICT (membership_id, permission_id) DO UPDATE SET allowed = true;
```
