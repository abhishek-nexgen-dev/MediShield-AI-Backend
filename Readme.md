# MediShield AI Backend

Express and PostgreSQL API for the MediShield AI prototype. The current web application and its delivery checklist live in the [frontend repository](https://github.com/abhishek-nexgen-dev/MediShield-AI).

## Current development context

| Area | Current state |
| --- | --- |
| Authentication | General login, refresh, sign-out, current user, and password recovery APIs are available. Staff login accepts a hospital selection and returns the authorized role and hospital context. The frontend staff sign-in is a preview. |
| Hospital onboarding | Hospital registration creates an application and a pending applicant. The Super Admin can see details, record decisions, and approve an application to provision the hospital and activate the applicant. |
| Application deletion | An authorized Super Admin can remove an unprovisioned application from the queue. The application, reviews, and audit history are preserved. Deleted applications are excluded from the dashboard and queue. |
| Hospital operations | Hospital profile APIs are available. Staff dashboard totals, patient lookup and creation, ward and bed management, admission, transfer, and discharge APIs are pending. |
| Patient portal | The frontend uses synthetic data. Patient verification, record linking, and APIs for released patient records are pending. |

## Resume work

1. Start with the frontend staff sign-in integration. Reuse login, current user, refresh, and sign-out. Verify that staff can select only an authorized hospital and that invalid credentials and expired sessions are handled. See the [authentication contract](src/api/v1/Auth/auth.api.doc.md) and [frontend to-do](https://github.com/abhishek-nexgen-dev/MediShield-AI/blob/main/todo.md#next-milestone-from-staff-sign-in-to-patient-admission).
2. Add hospital-scoped dashboard totals, patient search and creation, and then ward and bed availability before the admission API. Test with fictional data across two hospitals and enforce the staff role and hospital scope on each request.
3. Create an admission and assign its bed in one transaction. The database schema links admissions and beds to the same hospital and prevents overlapping assignments. Verify that simultaneous requests for the same bed create one admission and assignment. During transfer or discharge, close the previous assignment and keep a cleaning bed unavailable until staff mark it ready. See the [backend schema](schema.sql).
4. Follow with transfer, discharge, and verified patient record access. The frontend to-do tracks the order and the acceptance checks. Update the matching API documentation as endpoints are added.

## Local verification

Use the repository's pnpm version and configure a disposable PostgreSQL database using the settings in [the environment example](.env.example). Run `pnpm install --frozen-lockfile` and `pnpm dev` for local development. The readiness endpoint is `GET /health/ready`. The schema initializes from the backend copy of `schema.sql`.

Run `pnpm test` and `pnpm lint`. Use fictional data and disable outbound email for integration tests. The application deletion workflow was checked through desktop and mobile browser tests, and a database upgrade check verified that the deletion column is added while preserving existing applications.

## API references

- [Authentication and password reset](src/api/v1/Auth/auth.api.doc.md)
- [Hospital registration and profile](src/api/v1/Hospital/hospital.api.doc.md)
- [Super Admin applications and dashboard](src/api/v1/Platform/platform.api.doc.md)
