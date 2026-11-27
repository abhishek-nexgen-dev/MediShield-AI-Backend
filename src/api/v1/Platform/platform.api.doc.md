# Platform Super Admin API Documentation

Base URL: `/api/v1/platform`

> All endpoints except `POST /auth/login` require `Authorization: Bearer <access_token>` from the sole active `PLATFORM_ADMIN`.

---

## 1. Super Admin Login

- **Method & Path:** `POST /api/v1/platform/auth/login`
- **Auth:** Public
- **Request Body:** `{ "email": "superadmin@medishield.local", "password": "..." }`
- **Success (`200 OK`):** Returns `{ accessToken, refreshToken, user: { id, email, displayName, role: "PLATFORM_ADMIN" } }`.
- **Errors:** `401 INVALID_CREDENTIALS`, `403 ACCOUNT_INACTIVE`, `422 VALIDATION_ERROR`.

---

## 2. Platform Dashboard

- **Method & Path:** `GET /api/v1/platform/dashboard`
- **Auth:** `PLATFORM_ADMIN`
- **Success (`200 OK`):** Returns `hospitalsByStatus`, `applicationsByStatus`, and `usersByStatus` counts.

---

## 3. List Hospital Applications

- **Method & Path:** `GET /api/v1/platform/hospital-applications`
- **Query Params:** `limit` (1–100, default `25`), `offset` (`>= 0`, default `0`), `status` (optional)
- **Success (`200 OK`):** `{ "items": [...], "limit": 25, "offset": 0 }`

---

## 4. Get Hospital Application by ID

- **Method & Path:** `GET /api/v1/platform/hospital-applications/:applicationId`
- **Success (`200 OK`):** Returns the full `hospital_applications` record.
- **Errors:** `404 APPLICATION_NOT_FOUND`.

---

## 5. Review Hospital Application (Generic)

- **Method & Path:** `POST /api/v1/platform/hospital-applications/:applicationId/review`
- **Request Body:**

| Field | Type | Required | Rules |
| --- | --- | --- | --- |
| `decision` | string | Yes | `UNDER_REVIEW` \| `NEEDS_CHANGES` \| `APPROVED` \| `REJECTED` |
| `reason` | string | Yes | 3–1000 chars |
| `expectedVersion` | integer | Yes | `>= 1` |

- **Behavior:** On `APPROVED`, provisions `hospitals`, activates `users`, assigns `requested_role` (`HOSPITAL_ADMIN`) in `memberships`, and sends the approval email. On `REJECTED`, marks `REJECTED` and sends the rejection email.

---

## 6. Accept Hospital Application by ID

- **Method & Path:** `POST /api/v1/platform/hospital-applications/:applicationId/accept`
- **Request Body:** `{ "reason": "Optional note", "expectedVersion": 1 }` (both optional)
- **Success (`200 OK`):** Same as `review` with `decision: "APPROVED"`.

---

## 7. Reject Hospital Application by ID

- **Method & Path:** `POST /api/v1/platform/hospital-applications/:applicationId/reject`
- **Request Body:** `{ "reason": "Missing registration certificate", "expectedVersion": 1 }` (`reason` required, `expectedVersion` optional)
- **Success (`200 OK`):** Marks application `REJECTED` and sends rejection email with `reason`.

---

## 8. List All Hospitals

- **Method & Path:** `GET /api/v1/platform/hospitals`
- **Query Params:** `limit` (1–100, default `25`), `offset` (`>= 0`, default `0`), `status` (optional: `SETUP_PENDING` \| `ACTIVE` \| `RESTRICTED` \| `SUSPENDED` \| `ARCHIVED`)
- **Success (`200 OK`):** `{ "items": [...], "limit": 25, "offset": 0 }`

---

## 9. Get Hospital by ID

- **Method & Path:** `GET /api/v1/platform/hospitals/:hospitalId`
- **Success (`200 OK`):** Returns the hospital record.
- **Errors:** `404 HOSPITAL_NOT_FOUND`.

---

## 10. Update Hospital Lifecycle Status

- **Method & Path:** `PATCH /api/v1/platform/hospitals/:hospitalId/status`
- **Request Body:**

| Field | Type | Required | Rules |
| --- | --- | --- | --- |
| `status` | string | Yes | `SETUP_PENDING` \| `ACTIVE` \| `RESTRICTED` \| `SUSPENDED` \| `ARCHIVED` |
| `reason` | string | Yes | 3–1000 chars |
| `expectedVersion` | integer | Yes | `>= 1` |

- **Success (`200 OK`):** Updates `hospitals.status`, increments `access_version` & `version`, and records `hospital_status_history` + `audit_events`.

---

## 11. List Users & Moderate / Restore User

- **List Users:** `GET /api/v1/platform/users?limit=25&offset=0&status=ACTIVE`
- **Moderate User:** `POST /api/v1/platform/users/:userId/moderation`
  - **Body:** `{ "action": "SUSPENDED" | "BANNED", "reason": "...", "expectedVersion": 1 }`
  - **Protection:** Returns `409 CANNOT_MODERATE_SOLE_SUPER_ADMIN` if targeting the sole `PLATFORM_ADMIN`.
- **Restore User:** `POST /api/v1/platform/users/:userId/restore`
  - **Body:** `{ "reason": "...", "expectedVersion": 1 }`

---

## 12. List Platform Audit Events

- **Method & Path:** `GET /api/v1/platform/audit?limit=25&offset=0`
- **Success (`200 OK`):** Returns paginated `audit_events` ordered by `occurred_at DESC`.
