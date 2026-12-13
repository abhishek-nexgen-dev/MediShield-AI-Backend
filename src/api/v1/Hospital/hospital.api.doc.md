# Hospital Onboarding & Review API Documentation

Base URL: `/api/v1` (mounted on both `/api/v1/hospitals` and `/api/v1/hospital`)

> **Important (`application.id` vs `hospital.id`):**
> 1. `POST /api/v1/hospitals/apply` creates a `SUBMITTED` row in `hospital_applications` and returns **`data.application.id`** (not a `hospitalId`).
> 2. Before approval, use `application.id` with `DELETE /api/v1/hospitals/applications/:applicationId` or `/api/v1/platform/hospital-applications/:applicationId/...`.
> 3. Only after Super Admin approves (`POST .../accept` or `.../review`), a row is created in `hospitals` and **`data.hospital.id`** is returned. Use **`hospital.id`** for `GET/PATCH/DELETE /api/v1/hospitals/:hospitalId`.

---

## 0. Find All Hospitals (Public)

Returns a public list of hospitals with minimal summary fields (`id`, `display_name`, `city`, `state`, `status`).

- **Method & Path:** `GET /api/v1/hospitals`
- **Auth:** Public (no token required)

### Query Parameters

| Param | Type | Required | Default / Rules |
| --- | --- | --- | --- |
| `limit` | integer | No | `25` (1–100) |
| `offset` | integer | No | `0` (`>= 0`) |
| `status` | string | No | Optional status filter |

### Success Response (`200 OK`)

```json
{
  "data": {
    "hospitals": [
      {
        "id": "0e41ba5b-4931-46f3-90b7-e88d01bd90b7",
        "display_name": "Apex Care Hospital",
        "city": "Pune",
        "state": "Maharashtra",
        "status": "ACTIVE"
      }
    ],
    "limit": 25,
    "offset": 0
  },
  "meta": {
    "requestId": "req_..."
  }
}
```

---

## 1. Apply for Hospital Onboarding

Submits a new hospital onboarding application, creates a `PENDING` applicant user with an Argon2id-hashed password and `requested_role`, and records an audit event.

- **Method & Path:** `POST /api/v1/hospitals/apply`
- **Auth:** Public (no token required)

### Request Body (`application/json`)

| Field | Type | Required | Rules / Default |
| --- | --- | --- | --- |
| `legalName` | string | Yes | 2–200 chars |
| `displayName` | string | No | 2–200 chars (defaults to `legalName`) |
| `businessReference` | string | No | 2–100 chars (unique across open applications) |
| `registrationAuthority` | string | No | 2–150 chars |
| `contactName` | string | Yes | 2–120 chars |
| `contactEmail` | string (email) | Yes | Unique across `users` |
| `contactPhone` | string | No | E.164 format (e.g. `+919876543210`) |
| `password` | string | Yes | 12–128 chars |
| `confirmPassword` | string | Yes | Must match `password` |
| `addressLine1` | string | No | Max 255 chars |
| `addressLine2` | string | No | Max 255 chars |
| `city` | string | Yes | 2–100 chars |
| `state` | string | No | Max 100 chars |
| `postalCode` | string | No | Max 20 chars |
| `countryCode` | string | No | 2-letter ISO code (default `IN`) |
| `timezone` | string | No | Max 64 chars (default `Asia/Kolkata`) |

### Example Request

```json
{
  "legalName": "Apex Care Hospital Pvt Ltd",
  "displayName": "Apex Care Hospital",
  "businessReference": "REG-MH-2026-001",
  "registrationAuthority": "Maharashtra Health Council",
  "contactName": "Dr. Priya Sharma",
  "contactEmail": "admin@apexcare.local",
  "contactPhone": "+919876543210",
  "password": "StrongHospitalPass!123",
  "confirmPassword": "StrongHospitalPass!123",
  "addressLine1": "12 MG Road",
  "city": "Pune",
  "state": "Maharashtra",
  "postalCode": "411001",
  "countryCode": "IN",
  "timezone": "Asia/Kolkata"
}
```

### Success Response (`201 Created`)

```json
{
  "data": {
    "application": {
      "id": "b1f2c3d4-...",
      "legal_name": "Apex Care Hospital Pvt Ltd",
      "display_name": "Apex Care Hospital",
      "contact_name": "Dr. Priya Sharma",
      "contact_email": "admin@apexcare.local",
      "requested_role": "HOSPITAL_ADMIN",
      "city": "Pune",
      "state": "Maharashtra",
      "country_code": "IN",
      "timezone": "Asia/Kolkata",
      "status": "SUBMITTED",
      "version": 1,
      "submitted_at": "2026-11-28T00:05:00.000Z",
      "created_at": "2026-11-28T00:05:00.000Z"
    },
    "applicant": {
      "id": "a9e8d7c6-...",
      "email": "admin@apexcare.local",
      "displayName": "Dr. Priya Sharma",
      "status": "PENDING",
      "requestedRole": "HOSPITAL_ADMIN"
    }
  },
  "meta": {
    "requestId": "req_..."
  }
}
```

### Error Responses

- `422 VALIDATION_ERROR`: Missing/invalid fields or `confirmPassword` mismatch.
- `409 EMAIL_ALREADY_EXISTS`: `contactEmail` is already registered.
- `409 APPLICATION_ALREADY_EXISTS`: An open application exists for `businessReference`.

---

## 1A. Delete Hospital Application by ID

Removes an unprovisioned onboarding application from the queue and keeps its review and audit history. An unassigned pending applicant account with no remaining applications is closed and can be reused on a later submission.

- **Method & Path:** `DELETE /api/v1/hospitals/applications/:applicationId`. The singular `/api/v1/hospital/applications/:applicationId` alias uses the same authorization and behavior. The Super Admin UI uses the [platform endpoint](../Platform/platform.api.doc.md#delete-a-hospital-application).
- **Auth:** `PLATFORM_ADMIN` bearer token or session cookie
- **Optional body:** `expectedVersion` as a positive integer to prevent deletion after a concurrent update.
- **Success Response (`200 OK`):**

```json
{
  "data": {
    "deleted": true,
    "applicationId": "0e41ba5b-4931-46f3-90b7-e88d01bd90b7",
    "legalName": "Apex Care Hospital Pvt Ltd"
  },
  "meta": {
    "requestId": "req_..."
  }
}
```

- **Error Responses:** `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 APPLICATION_NOT_FOUND`, `409 APPLICATION_ALREADY_PROVISIONED`, `409 VERSION_CONFLICT`.

---

## 2. Super Admin Review (Approve / Reject)

Allows the sole `PLATFORM_ADMIN` to review a submitted hospital application.

- **Method & Path:** `POST /api/v1/platform/hospital-applications/:applicationId/review`
- **Auth:** `Authorization: Bearer <super_admin_access_token>` (`PLATFORM_ADMIN` role required)

### Request Body (`application/json`)

| Field | Type | Required | Rules |
| --- | --- | --- | --- |
| `decision` | string | Yes | `APPROVED` \| `REJECTED` \| `NEEDS_CHANGES` \| `UNDER_REVIEW` |
| `reason` | string | Yes | 3–1000 chars |
| `expectedVersion` | integer | Yes | Current `version` of the application (`>= 1`) |

### Behavior on `APPROVED`

1. Provisions a new row in `hospitals` (`status = 'ACTIVE'`, generated `code` e.g. `HOSP-A1B2C3`).
2. Records `hospital_status_history` and default `hospital_settings`.
3. Activates the applicant in `users` (`status = 'ACTIVE'`, `email_verified_at = now()`).
4. Creates an active row in `memberships` assigning `requested_role` (e.g. `HOSPITAL_ADMIN`).
5. Updates `hospital_applications.status` to `PROVISIONED`.
6. Sends an **Approval Email** via Nodemailer (Gmail SMTP) to `contactEmail`.

### Behavior on `REJECTED`

1. Updates `hospital_applications.status` to `REJECTED`.
2. Records the decision and reason in `onboarding_reviews` and `audit_events`.
3. Sends a **Rejection Email** (with `reason`) via Nodemailer (Gmail SMTP) to `contactEmail`.

### Success Response (`200 OK` on `APPROVED`)

```json
{
  "data": {
    "application": {
      "id": "b1f2c3d4-...",
      "legal_name": "Apex Care Hospital Pvt Ltd",
      "status": "PROVISIONED",
      "requested_role": "HOSPITAL_ADMIN",
      "version": 2,
      "decided_at": "2026-11-28T00:10:00.000Z"
    },
    "hospital": {
      "id": "c3d4e5f6-...",
      "code": "HOSP-4F9A1C",
      "legal_name": "Apex Care Hospital Pvt Ltd",
      "display_name": "Apex Care Hospital",
      "status": "ACTIVE",
      "version": 1,
      "activated_at": "2026-11-28T00:10:00.000Z"
    },
    "membership": {
      "id": "d4e5f6a7-...",
      "hospital_id": "c3d4e5f6-...",
      "user_id": "a9e8d7c6-...",
      "status": "ACTIVE",
      "role": "HOSPITAL_ADMIN",
      "joined_at": "2026-11-28T00:10:00.000Z"
    },
    "emailNotification": {
      "sent": true,
      "messageId": "<...@smtp.gmail.com>"
    }
  },
  "meta": {
    "requestId": "req_..."
  }
}
```

### Error Responses

- `401 UNAUTHORIZED` / `403 FORBIDDEN`: Missing or non-`PLATFORM_ADMIN` token.
- `404 APPLICATION_NOT_FOUND`: Application ID not found.
- `409 VERSION_CONFLICT`: `expectedVersion` does not match current application version.
- `409 APPLICATION_ALREADY_DECIDED`: Application is already `PROVISIONED`, `REJECTED`, or `WITHDRAWN`.

---

## 3. Get Hospital Profile

- **Method & Path:** `GET /api/v1/hospitals/:hospitalId`
- **Auth:** `Authorization: Bearer <access_token>` (`HOSPITAL_ADMIN` of that hospital or `PLATFORM_ADMIN`)
- **Success Response (`200 OK`):** Returns the hospital profile object.

---

### Staff operational dashboard

`GET /api/v1/hospital-admin/dashboard` requires an active staff session with the `HOSPITAL_ADMIN` role. The API uses the selected hospital from that session. The web dashboard loads the existing hospital profile separately for location and time zone.

The response envelope contains `data.hospitalId`, `data.activeAdmissions`, `data.beds`, and `data.recentActivity`.

| Field | Definition |
| --- | --- |
| `activeAdmissions` | Number of admissions with `ACTIVE` or `DISCHARGE_PENDING` status. |
| `beds.total` | Active beds in active wards. |
| `beds.occupied` | Beds in that inventory with an open assignment. |
| `beds.available` | Unoccupied beds with `READY` readiness. |
| `beds.cleaning` | Unoccupied beds with `CLEANING` readiness. |
| `beds.unavailable` | Unoccupied beds in maintenance or out of service. |
| `recentActivity` | Up to eight events ordered newest first. Each event contains `type` (`ADMITTED` or `DISCHARGED`) and `occurredAt`. |

An empty hospital returns zero counts and an empty activity list. The endpoint returns `401` for an invalid or missing session and `403` for a role outside the selected hospital administrator context.

## 4. Update Hospital Profile

Updates editable hospital profile fields with optimistic locking.

- **Method & Path:** `PATCH /api/v1/hospitals/:hospitalId`
- **Auth:** `Authorization: Bearer <access_token>` (`HOSPITAL_ADMIN` of that hospital or `PLATFORM_ADMIN`)

### Request Body (`application/json`)

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `expectedVersion` | integer | Yes | Current `version` (`>= 1`) |
| `displayName` | string | No | 2–200 chars |
| `contactEmail` | string (email) | No | Valid email |
| `contactPhone` | string \| null | No | E.164 format |
| `websiteUrl` | string \| null | No | `http`/`https` URL |
| `addressLine1` | string \| null | No | Max 255 chars |
| `addressLine2` | string \| null | No | Max 255 chars |
| `city` | string | No | 2–100 chars |
| `state` | string \| null | No | Max 100 chars |
| `postalCode` | string \| null | No | Max 20 chars |
| `timezone` | string | No | Max 64 chars |

### Error Responses

- `403 FORBIDDEN`: Caller is not an active `HOSPITAL_ADMIN` for this hospital or `PLATFORM_ADMIN`.
- `404 HOSPITAL_NOT_FOUND`: Hospital not found.
- `409 VERSION_CONFLICT`: `expectedVersion` mismatch.
- `409 HOSPITAL_ARCHIVED`: Cannot update an archived hospital.

---

## 5. Delete (Archive) Hospital

Soft-deletes (archives) a hospital, increments `access_version`, and records status history and audit events. Accepts either `hospital.id` or `application.id` as `:hospitalId`.

- **Method & Path:** `DELETE /api/v1/hospitals/:hospitalId`
- **Auth:** `Authorization: Bearer <super_admin_access_token>` (**`PLATFORM_ADMIN` only**)

### Request Body (`application/json`, optional)

| Field | Type | Required | Rules |
| --- | --- | --- | --- |
| `reason` | string | No | 3–1000 chars (default `"Archived by administrator."`) |
| `expectedVersion` | integer | No | Optional optimistic lock version (`>= 1`) |

### Success Response (`200 OK`)

```json
{
  "data": {
    "id": "c3d4e5f6-...",
    "code": "HOSP-4F9A1C",
    "display_name": "Apex Care Hospital",
    "status": "ARCHIVED",
    "archived_at": "2026-11-28T00:20:00.000Z",
    "access_version": "2",
    "version": 2
  },
  "meta": {
    "requestId": "req_..."
  }
}
```

---

## 6. Super Admin — Accept Application by ID

Convenience endpoint to approve and provision a hospital application by ID.

- **Method & Path:** `POST /api/v1/platform/hospital-applications/:applicationId/accept`
- **Auth:** `Authorization: Bearer <super_admin_access_token>` (`PLATFORM_ADMIN`)
- **Request Body (`application/json`):**
  - `reason` (string, optional, default `"Application approved by Super Admin."`)
  - `expectedVersion` (integer, optional)
- **Success Response (`200 OK`):** Same as `review` with `decision: "APPROVED"` (provisions hospital, activates user + `HOSPITAL_ADMIN` membership, sends approval email).

---

## 7. Super Admin — Reject Application by ID

Convenience endpoint to reject a hospital application by ID.

- **Method & Path:** `POST /api/v1/platform/hospital-applications/:applicationId/reject`
- **Auth:** `Authorization: Bearer <super_admin_access_token>` (`PLATFORM_ADMIN`)
- **Request Body (`application/json`):**
  - `reason` (string, required, 3–1000 chars)
  - `expectedVersion` (integer, optional)
- **Success Response (`200 OK`):** Updates application status to `REJECTED` and sends rejection email with `reason`.

---

## 8. Super Admin — Get Application, List Hospitals, Get Hospital by ID

- **Get Application by ID:** `GET /api/v1/platform/hospital-applications/:applicationId` (`PLATFORM_ADMIN`)
- **Get All Hospitals:** `GET /api/v1/platform/hospitals?limit=25&offset=0&status=ACTIVE` (`PLATFORM_ADMIN`)
- **Get Hospital by ID:** `GET /api/v1/platform/hospitals/:hospitalId` (`PLATFORM_ADMIN`)
  - Returns `200 OK` with hospital details, or `404 HOSPITAL_NOT_FOUND` if missing.
