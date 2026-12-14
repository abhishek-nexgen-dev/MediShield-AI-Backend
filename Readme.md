# MediShield AI Backend

Express and PostgreSQL API for the MediShield AI prototype. The current web application and its delivery checklist live in the [frontend repository](https://github.com/abhishek-nexgen-dev/MediShield-AI).

## Current development context

| Area | Current state |
| --- | --- |
| Authentication | General login, refresh, sign-out, current user, and password recovery APIs are available. The web staff flow uses a server-backed session for the active role and hospital, with switching limited to active memberships. |
| Hospital onboarding | Hospital registration creates an application and a pending applicant. The Super Admin can see details, record decisions, and approve an application to provision the hospital and activate the applicant. |
| Application deletion | An authorized Super Admin can remove an unprovisioned application from the queue. The application, reviews, and audit history are preserved. Deleted applications are excluded from the dashboard and queue. |
| Hospital operations | Hospital profile, dashboard, ward occupancy, and bed availability reads are available. Reception can look up, review, and register patients, request clinician approval, assign an approved patient to an available bed, and list active admissions. Inventory edits, wristbands, transfer, and discharge APIs are pending. |
| Patient portal | The frontend uses synthetic data. Patient verification, record linking, and APIs for released patient records are pending. |

## Resume work

1. Build admission wristband printing and reprinting using the persisted admission ID. Use the recorded scope in the [admission API guide](src/api/v1/Admission/admission.api.doc.md) and the [frontend to-do](https://github.com/abhishek-nexgen-dev/MediShield-AI/blob/main/todo.md#next-milestone-from-staff-sign-in-to-patient-admission).
2. During transfer or discharge, close the previous assignment and keep a cleaning bed unavailable until staff mark it ready. See the [backend schema](schema.sql).
3. Follow with transfer, discharge, and verified patient record access. The frontend to-do tracks the order and the acceptance checks. Update the matching API documentation as endpoints are added.

## Local verification

Use the repository's pnpm version and configure a disposable PostgreSQL database using the settings in [the environment example](.env.example). Run `pnpm install --frozen-lockfile` and `pnpm dev` for local development. The readiness endpoint is `GET /health/ready`. The schema initializes from the backend copy of `schema.sql`.

Run `pnpm test` and `pnpm lint`. Use fictional data and disable outbound email for integration tests. The [integrated web workflow](https://github.com/abhishek-nexgen-dev/MediShield-AI/blob/main/docs/architecture/integrated-workflow.md) records the combined onboarding, staff access, patient intake, and inventory checks.

## API references

- [Authentication and password reset](src/api/v1/Auth/auth.api.doc.md)
- [Hospital registration and profile](src/api/v1/Hospital/hospital.api.doc.md)
- [Super Admin applications and dashboard](src/api/v1/Platform/platform.api.doc.md)
- [Reception patient search, details, and registration](src/api/v1/Patient/patient.api.doc.md)
- [Ward occupancy and bed availability](src/api/v1/Hospital/ward-bed-inventory.api.doc.md)
- [Admission review and bed assignment](src/api/v1/Admission/admission.api.doc.md)
- [Fast2SMS WhatsApp notifications and reminders](src/api/v1/WhatsApp/whatsapp.api.doc.md)
