# Platform Super Admin API Documentation

Base URL: `/api/v1/platform`

> **Authorization:** Except for `POST /auth/login`, every endpoint requires `Authorization: Bearer <super_admin_access_token>` (or the `accessToken` HttpOnly cookie set on login) belonging to the sole active `PLATFORM_ADMIN`.  
> **Response Envelope:** All success responses follow `{"data": ..., "meta": {"requestId": "req_..."}}`. Errors follow `{"error": {"code": "...", "message": "...", "details": ..., "retryable": false}, "meta": {"requestId": "req_..."}}`.  
> **Important (`application.id` vs `hospital.id`):** New onboarding requests live in `hospital_applications` with `status: "SUBMITTED"` (use `offset=0` and `status=SUBMITTED`, not `status=PENDING`). Approving via `/accept` or `/review` creates the `hospitals` row and returns **`data.hospital.id`** — use that `hospital.id` for `/platform/hospitals/:hospitalId`.

---

## 1. Super Admin Login

Authenticates the sole `PLATFORM_ADMIN` using Argon2id password verification (or Supabase Auth) and issues JWT access and refresh tokens.

- **Method & Path:** `POST /api/v1/platform/auth/login`
- **Auth:** Public

### Request Body (`application/json`)

| Field | Type | Required | Rules |
| --- | --- | --- | --- |
| `email` | string (email) | Yes | Normalized to lowercase |
| `password` | string | Yes | Non-empty string |

### Example Request

```json
{
  "email": "superadmin@medishield.local",
  "password": "ChangeMeNow!12345"
}
```

### Success Response (`200 OK`)

```json
{
  "data": {
    "accessToken": "eyJhbGciOiJIUzI1NiIs...",
    "refreshToken": "eyJhbGciOiJIUzI1NiIs...",
    "user": {
      "id": "99999999-9999-4999-8999-999999999999",
      "email": "superadmin@medishield.local",
      "displayName": "Platform Super Admin",
      "role": "PLATFORM_ADMIN"
    }
  },
  "meta": {
    "requestId": "req_01"
  }
}
```

### Error Responses
- `401 INVALID_CREDENTIALS`: Email or password is incorrect.
- `403 ACCOUNT_INACTIVE`: Super Admin account is not `ACTIVE`.
- `422 VALIDATION_ERROR`: Invalid email format or missing password.

---

## 2. Platform Dashboard

Returns platform-wide aggregate counts grouped by status.

- **Method & Path:** `GET /api/v1/platform/dashboard`
- **Auth:** `Authorization: Bearer <super_admin_access_token>`

### Success Response (`200 OK`)

```json
{
  "data": {
    "hospitalsByStatus": {
      "ACTIVE": 4,
      "SETUP_PENDING": 1,
      "SUSPENDED": 0
    },
    "applicationsByStatus": {
      "SUBMITTED": 2,
      "PROVISIONED": 4,
      "REJECTED": 1
    },
    "usersByStatus": {
      "ACTIVE": 18,
      "PENDING": 2,
      "SUSPENDED": 0
    }
  },
  "meta": {
    "requestId": "req_02"
  }
}
```

---

## 3. List Hospital Applications

- **Method & Path:** `GET /api/v1/platform/hospital-applications`
- **Auth:** `Authorization: Bearer <super_admin_access_token>`

### Query Parameters

| Param | Type | Required | Default / Rules |
| --- | --- | --- | --- |
| `limit` | integer | No | `25` (1–100) |
| `offset` | integer | No | `0` (`>= 0`) |
| `status` | string | No | Optional status filter (`SUBMITTED`, `UNDER_REVIEW`, `PROVISIONED`, `REJECTED`, etc.) |

### Success Response (`200 OK`)

```json
{
  "data": {
    "items": [
      {
        "id": "b1f2c3d4-1111-4111-8111-111111111111",
        "legal_name": "Apex Care Hospital Pvt Ltd",
        "display_name": "Apex Care Hospital",
        "city": "Pune",
        "state": "Maharashtra",
        "country_code": "IN",
        "status": "SUBMITTED",
        "version": 1,
        "submitted_at": "2026-11-28T00:05:00.000Z",
        "created_at": "2026-11-28T00:05:00.000Z"
      }
    ],
    "limit": 25,
    "offset": 0
  },
  "meta": {
    "requestId": "req_03"
  }
}
```

---

## 4. Get Hospital Application by ID

- **Method & Path:** `GET /api/v1/platform/hospital-applications/:applicationId`
- **Auth:** `Authorization: Bearer <super_admin_access_token>`

### Path Parameters

| Param | Type | Required |
| --- | --- | --- |
| `applicationId` | string (UUID) | Yes |

### Success Response (`200 OK`)

```json
{
  "data": {
    "id": "b1f2c3d4-1111-4111-8111-111111111111",
    "legal_name": "Apex Care Hospital Pvt Ltd",
    "display_name": "Apex Care Hospital",
    "business_reference": "REG-MH-2026-001",
    "registration_authority": "Maharashtra Health Council",
    "contact_name": "Dr. Priya Sharma",
    "contact_email": "admin@apexcare.local",
    "contact_phone": "+919876543210",
    "requested_role": "HOSPITAL_ADMIN",
    "address_line1": "12 MG Road",
    "address_line2": null,
    "city": "Pune",
    "state": "Maharashtra",
    "postal_code": "411001",
    "country_code": "IN",
    "timezone": "Asia/Kolkata",
    "status": "SUBMITTED",
    "version": 1,
    "submitted_at": "2026-11-28T00:05:00.000Z",
    "decided_at": null,
    "created_by": "a9e8d7c6-2222-4222-8222-222222222222",
    "created_at": "2026-11-28T00:05:00.000Z",
    "updated_at": "2026-11-28T00:05:00.000Z",
    "applicant": {
      "id": "a9e8d7c6-2222-4222-8222-222222222222",
      "email": "admin@apexcare.local",
      "displayName": "Dr. Priya Sharma",
      "status": "PENDING",
      "requestedRole": "HOSPITAL_ADMIN"
    }
  },
  "meta": {
    "requestId": "req_04"
  }
}
```

### Error Responses
- `404 APPLICATION_NOT_FOUND`: Application ID does not exist.

---

## Delete a hospital application

`DELETE /api/v1/platform/hospital-applications/:applicationId` requires an active `PLATFORM_ADMIN` session. On `200 OK`, the response includes `data.deleted: true`, `data.applicationId`, and `data.legalName`. Deleted applications are excluded from list filters and dashboard counts. Detail, review, and repeat deletion requests return `404 APPLICATION_NOT_FOUND`.

Send `expectedVersion` as a positive integer in the JSON body to reject deletion if the application changed since it was loaded. The endpoint returns `409 APPLICATION_ALREADY_PROVISIONED` for provisioned applications and `409 VERSION_CONFLICT` for stale versions.

The server marks the record `WITHDRAWN` and sets `deleted_at`. It preserves the application and review history and writes an audit event with the acting administrator. Hospital schema initialization adds the nullable `deleted_at` column to existing databases.

---

## 5. Review Hospital Application (Generic)

Supports all review decisions (`UNDER_REVIEW`, `NEEDS_CHANGES`, `APPROVED`, `REJECTED`) with strict optimistic version locking.

- **Method & Path:** `POST /api/v1/platform/hospital-applications/:applicationId/review`
- **Auth:** `Authorization: Bearer <super_admin_access_token>`

### Request Body (`application/json`)

| Field | Type | Required | Rules |
| --- | --- | --- | --- |
| `decision` | string | Yes | `UNDER_REVIEW` \| `NEEDS_CHANGES` \| `APPROVED` \| `REJECTED` |
| `reason` | string | Yes | 3–1000 chars |
| `expectedVersion` | integer | Yes | Current `version` (`>= 1`) |

### Example Request

```json
{
  "decision": "APPROVED",
  "reason": "All registration documents verified.",
  "expectedVersion": 1
}
```

### Success Response (`200 OK`)

```json
{
  "data": {
    "application": {
      "id": "b1f2c3d4-1111-4111-8111-111111111111",
      "legal_name": "Apex Care Hospital Pvt Ltd",
      "status": "PROVISIONED",
      "requested_role": "HOSPITAL_ADMIN",
      "version": 2,
      "decided_at": "2026-11-28T00:10:00.000Z"
    },
    "applicantStatus": "ACTIVE",
    "hospital": {
      "id": "c3d4e5f6-3333-4333-8333-333333333333",
      "code": "HOSP-4F9A1C",
      "legal_name": "Apex Care Hospital Pvt Ltd",
      "display_name": "Apex Care Hospital",
      "status": "ACTIVE",
      "version": 1,
      "activated_at": "2026-11-28T00:10:00.000Z"
    },
    "membership": {
      "id": "d4e5f6a7-4444-4444-8444-444444444444",
      "hospital_id": "c3d4e5f6-3333-4333-8333-333333333333",
      "user_id": "a9e8d7c6-2222-4222-8222-222222222222",
      "status": "ACTIVE",
      "role": "HOSPITAL_ADMIN",
      "joined_at": "2026-11-28T00:10:00.000Z"
    },
    "emailNotification": {
      "sent": true,
      "messageId": "<msg-1@smtp.gmail.com>"
    }
  },
  "meta": {
    "requestId": "req_05"
  }
}
```

### Error Responses
- `404 APPLICATION_NOT_FOUND`
- `409 VERSION_CONFLICT`
- `409 APPLICATION_ALREADY_DECIDED`

---

## 6. Accept Hospital Application by ID

Convenience endpoint to approve and provision a hospital application by ID, activate the applicant's `HOSPITAL_ADMIN` account, and send the approval email.

- **Method & Path:** `POST /api/v1/platform/hospital-applications/:applicationId/accept`
- **Auth:** `Authorization: Bearer <super_admin_access_token>`

### Request Body (`application/json`)

| Field | Type | Required | Rules |
| --- | --- | --- | --- |
| `reason` | string | No | 3–1000 chars (default `"Application approved by Super Admin."`) |
| `expectedVersion` | integer | No | Optional optimistic lock version (`>= 1`) |

### Example Request

```json
{
  "reason": "Verified registration documents.",
  "expectedVersion": 1
}
```

### Success Response (`200 OK`)
Returns the same `data` payload as **Review (`APPROVED`)** above (`application`, `hospital`, `membership`, `emailNotification`).

---

## 7. Reject Hospital Application by ID

Convenience endpoint to reject a hospital application by ID and send the rejection email with the reason.

- **Method & Path:** `POST /api/v1/platform/hospital-applications/:applicationId/reject`
- **Auth:** `Authorization: Bearer <super_admin_access_token>`

### Request Body (`application/json`)

| Field | Type | Required | Rules |
| --- | --- | --- | --- |
| `reason` | string | Yes | 3–1000 chars |
| `expectedVersion` | integer | No | Optional optimistic lock version (`>= 1`) |

### Example Request

```json
{
  "reason": "Missing valid state health registration certificate.",
  "expectedVersion": 1
}
```

### Success Response (`200 OK`)

```json
{
  "data": {
    "application": {
      "id": "b1f2c3d4-1111-4111-8111-111111111111",
      "legal_name": "Apex Care Hospital Pvt Ltd",
      "status": "REJECTED",
      "requested_role": "HOSPITAL_ADMIN",
      "version": 2,
      "decided_at": "2026-11-28T00:12:00.000Z"
    },
    "emailNotification": {
      "sent": true,
      "messageId": "<msg-2@smtp.gmail.com>"
    }
  },
  "meta": {
    "requestId": "req_07"
  }
}
```

---

## 8. List All Hospitals

- **Method & Path:** `GET /api/v1/platform/hospitals`
- **Auth:** `Authorization: Bearer <super_admin_access_token>`

### Query Parameters

| Param | Type | Required | Default / Rules |
| --- | --- | --- | --- |
| `limit` | integer | No | `25` (1–100) |
| `offset` | integer | No | `0` (`>= 0`) |
| `status` | string | No | `SETUP_PENDING` \| `ACTIVE` \| `RESTRICTED` \| `SUSPENDED` \| `ARCHIVED` |

### Success Response (`200 OK`)

```json
{
  "data": {
    "items": [
      {
        "id": "c3d4e5f6-3333-4333-8333-333333333333",
        "code": "HOSP-4F9A1C",
        "legal_name": "Apex Care Hospital Pvt Ltd",
        "display_name": "Apex Care Hospital",
        "city": "Pune",
        "state": "Maharashtra",
        "status": "ACTIVE",
        "version": 1,
        "activated_at": "2026-11-28T00:10:00.000Z",
        "created_at": "2026-11-28T00:10:00.000Z"
      }
    ],
    "limit": 25,
    "offset": 0
  },
  "meta": {
    "requestId": "req_08"
  }
}
```

---

## 9. Get Hospital by ID

- **Method & Path:** `GET /api/v1/platform/hospitals/:hospitalId` (accepts either `hospital.id` or `application.id`)
- **Auth:** `Authorization: Bearer <super_admin_access_token>`

### Success Response (`200 OK`)

```json
{
  "data": {
    "id": "c3d4e5f6-3333-4333-8333-333333333333",
    "application_id": "b1f2c3d4-1111-4111-8111-111111111111",
    "code": "HOSP-4F9A1C",
    "legal_name": "Apex Care Hospital Pvt Ltd",
    "display_name": "Apex Care Hospital",
    "business_reference": "REG-MH-2026-001",
    "registration_authority": "Maharashtra Health Council",
    "contact_email": "admin@apexcare.local",
    "contact_phone": "+919876543210",
    "website_url": null,
    "address_line1": "12 MG Road",
    "address_line2": null,
    "city": "Pune",
    "state": "Maharashtra",
    "postal_code": "411001",
    "country_code": "IN",
    "timezone": "Asia/Kolkata",
    "status": "ACTIVE",
    "access_version": "1",
    "version": 1,
    "activated_at": "2026-11-28T00:10:00.000Z",
    "archived_at": null,
    "created_at": "2026-11-28T00:10:00.000Z",
    "updated_at": "2026-11-28T00:10:00.000Z"
  },
  "meta": {
    "requestId": "req_09"
  }
}
```

### Error Responses
- `404 HOSPITAL_NOT_FOUND`: Hospital ID does not exist.

---

## 10. Update Hospital Lifecycle Status

Transitions a hospital's status, increments `access_version` and `version`, and records `hospital_status_history` and `audit_events`.

- **Method & Path:** `PATCH /api/v1/platform/hospitals/:hospitalId/status`
- **Auth:** `Authorization: Bearer <super_admin_access_token>`

### Request Body (`application/json`)

| Field | Type | Required | Rules |
| --- | --- | --- | --- |
| `status` | string | Yes | `SETUP_PENDING` \| `ACTIVE` \| `RESTRICTED` \| `SUSPENDED` \| `ARCHIVED` |
| `reason` | string | Yes | 3–1000 chars |
| `expectedVersion` | integer | Yes | `>= 1` |

### Example Request

```json
{
  "status": "SUSPENDED",
  "reason": "Compliance audit hold.",
  "expectedVersion": 1
}
```

### Success Response (`200 OK`)

```json
{
  "data": {
    "id": "c3d4e5f6-3333-4333-8333-333333333333",
    "code": "HOSP-4F9A1C",
    "display_name": "Apex Care Hospital",
    "status": "SUSPENDED",
    "access_version": "2",
    "version": 2
  },
  "meta": {
    "requestId": "req_10"
  }
}
```

### Error Responses
- `404 HOSPITAL_NOT_FOUND`
- `409 VERSION_CONFLICT`

---

## 10A. Delete (Archive) Hospital by ID

Soft-deletes (archives) a hospital, increments `access_version` and `version`, and records `hospital_status_history` + `audit_events`. Request body is optional, and `:hospitalId` accepts either `hospital.id` or `application.id`.

- **Method & Path:** `DELETE /api/v1/platform/hospitals/:hospitalId`
- **Auth:** `Authorization: Bearer <super_admin_access_token>` (or `accessToken` cookie)

### Request Body (`application/json`, optional)

| Field | Type | Required | Rules |
| --- | --- | --- | --- |
| `reason` | string | No | 3–1000 chars (default `"Archived by Super Admin."`) |
| `expectedVersion` | integer | No | Optional optimistic lock version (`>= 1`) |

### Success Response (`200 OK`)

```json
{
  "data": {
    "id": "c3d4e5f6-3333-4333-8333-333333333333",
    "code": "HOSP-4F9A1C",
    "display_name": "Apex Care Hospital",
    "status": "ARCHIVED",
    "archived_at": "2026-11-28T01:50:00.000Z",
    "access_version": "2",
    "version": 2
  },
  "meta": {
    "requestId": "req_10a"
  }
}
```

### Error Responses
- `404 HOSPITAL_NOT_FOUND`
- `409 HOSPITAL_ALREADY_ARCHIVED`
- `409 VERSION_CONFLICT`

---

## 11. List Users

- **Method & Path:** `GET /api/v1/platform/users`
- **Query Params:** `limit` (1–100, default `25`), `offset` (`>= 0`, default `0`), `status` (optional: `PENDING`, `ACTIVE`, `SUSPENDED`, `BANNED`, `CLOSED`)

### Success Response (`200 OK`)

```json
{
  "data": {
    "items": [
      {
        "id": "a9e8d7c6-2222-4222-8222-222222222222",
        "email": "admin@apexcare.local",
        "phone_e164": "+919876543210",
        "display_name": "Dr. Priya Sharma",
        "status": "ACTIVE",
        "access_version": "2",
        "version": 2,
        "last_login_at": "2026-11-28T00:15:00.000Z",
        "created_at": "2026-11-28T00:05:00.000Z"
      }
    ],
    "limit": 25,
    "offset": 0
  },
  "meta": {
    "requestId": "req_11"
  }
}
```

---

## 12. Moderate User (Suspend / Ban)

Suspends or bans a user account, increments `access_version`, and records `moderation_actions` + `audit_events`. Protects the sole `PLATFORM_ADMIN` from suspension or ban.

- **Method & Path:** `POST /api/v1/platform/users/:userId/moderation`
- **Auth:** `Authorization: Bearer <super_admin_access_token>`

### Request Body (`application/json`)

| Field | Type | Required | Rules |
| --- | --- | --- | --- |
| `action` | string | Yes | `SUSPENDED` \| `BANNED` |
| `reason` | string | Yes | 3–1000 chars |
| `expectedVersion` | integer | Yes | `>= 1` |

### Example Request

```json
{
  "action": "SUSPENDED",
  "reason": "Policy violation pending investigation.",
  "expectedVersion": 2
}
```

### Success Response (`200 OK`)

```json
{
  "data": {
    "id": "a9e8d7c6-2222-4222-8222-222222222222",
    "email": "admin@apexcare.local",
    "display_name": "Dr. Priya Sharma",
    "status": "SUSPENDED",
    "access_version": "3",
    "version": 3
  },
  "meta": {
    "requestId": "req_12"
  }
}
```

### Error Responses
- `404 USER_NOT_FOUND`
- `409 VERSION_CONFLICT`
- `409 CANNOT_MODERATE_SOLE_SUPER_ADMIN`

---

## 13. Restore User

Restores a moderated user account back to `ACTIVE`.

- **Method & Path:** `POST /api/v1/platform/users/:userId/restore`
- **Auth:** `Authorization: Bearer <super_admin_access_token>`

### Request Body (`application/json`)

```json
{
  "reason": "Investigation cleared.",
  "expectedVersion": 3
}
```

### Success Response (`200 OK`)

```json
{
  "data": {
    "id": "a9e8d7c6-2222-4222-8222-222222222222",
    "email": "admin@apexcare.local",
    "display_name": "Dr. Priya Sharma",
    "status": "ACTIVE",
    "access_version": "4",
    "version": 4
  },
  "meta": {
    "requestId": "req_13"
  }
}
```

---

## 14. List Platform Audit Events

- **Method & Path:** `GET /api/v1/platform/audit`
- **Query Params:** `limit` (1–100, default `25`), `offset` (`>= 0`, default `0`)

### Success Response (`200 OK`)

```json
{
  "data": {
    "items": [
      {
        "id": "e5f6a7b8-5555-4555-8555-555555555555",
        "hospital_id": "c3d4e5f6-3333-4333-8333-333333333333",
        "actor_user_id": "99999999-9999-4999-8999-999999999999",
        "action": "HOSPITAL_APPLICATION_APPROVED",
        "resource_type": "HOSPITAL_APPLICATION",
        "resource_id": "b1f2c3d4-1111-4111-8111-111111111111",
        "request_id": "req_05",
        "outcome": "SUCCESS",
        "reason_code": null,
        "occurred_at": "2026-11-28T00:10:00.000Z",
        "redacted_metadata": {
          "hospitalCode": "HOSP-4F9A1C",
          "assignedRole": "HOSPITAL_ADMIN",
          "reason": "All registration documents verified."
        }
      }
    ],
    "limit": 25,
    "offset": 0
  },
  "meta": {
    "requestId": "req_14"
  }
}
```
