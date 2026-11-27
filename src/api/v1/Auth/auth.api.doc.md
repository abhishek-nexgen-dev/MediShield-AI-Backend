# Authentication & Password Reset API Documentation (All Roles)

Base URL: `/api/v1/auth`

---

## 1. Universal Login (`POST /api/v1/auth/login`)

Authenticates any active user (`PLATFORM_ADMIN`, `HOSPITAL_ADMIN`, `DOCTOR`, `NURSE`, `RECEPTIONIST`, `WARD_STAFF`, `LAB_TECH`, etc.) using Argon2id password verification and issues JWT access & refresh tokens backed by a `sessions` row.

### Request Body (`application/json`)

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `email` | string (email) | Yes | Normalized to lowercase |
| `password` | string | Yes | Plaintext password |
| `hospitalId` | string (UUID) | No | Optional hospital context selector for multi-hospital staff |

### Success Response (`200 OK`)

```json
{
  "data": {
    "accessToken": "eyJ...",
    "refreshToken": "eyJ...",
    "user": {
      "id": "22222222-...",
      "email": "admin@apexcare.local",
      "displayName": "Dr. Priya",
      "status": "ACTIVE"
    },
    "context": {
      "contextType": "STAFF",
      "role": "HOSPITAL_ADMIN",
      "hospitalId": "11111111-...",
      "hospitalCode": "HOSP-4F9A1C",
      "hospitalName": "Apex Care Hospital",
      "membershipId": "44444444-..."
    }
  },
  "meta": {
    "requestId": "req_..."
  }
}
```

### Error Responses
- `401 INVALID_CREDENTIALS`: Unknown email or wrong password.
- `403 ACCOUNT_PENDING`: Account awaiting Super Admin approval.
- `403 ACCOUNT_INACTIVE`: Account is `SUSPENDED`, `BANNED`, or `CLOSED`.
- `403 NO_ACTIVE_ROLE_CONTEXT`: No active platform role or active hospital membership.

---

## 2. Refresh Token (`POST /api/v1/auth/refresh`)

- **Request Body:** `{ "refreshToken": "<token>" }`
- **Success (`200 OK`):** `{ "data": { "accessToken": "...", "refreshToken": "..." } }`

---

## 3. Logout (`POST /api/v1/auth/logout`)

- **Auth:** `Authorization: Bearer <access_token>`
- **Request Body:** `{ "refreshToken": "..." }` (optional; if omitted, revokes all active sessions for the user)
- **Success (`200 OK`):** `{ "data": { "loggedOut": true } }`

---

## 4. Current User (`GET /api/v1/auth/me`)

- **Auth:** `Authorization: Bearer <access_token>`
- **Success (`200 OK`):** Returns `user`, `platformRoles`, and `hospitalMemberships`.

---

## 5. Forgot Password (`POST /api/v1/auth/password/forgot`)

Sends a one-time 15-minute password reset token via Nodemailer (Gmail SMTP). Never discloses whether an email exists.

- **Request Body:** `{ "email": "user@hospital.local" }`
- **Success (`200 OK`):** `{ "data": { "message": "If an account exists for that email, a password reset token has been sent." } }`

---

## 6. Reset Password (`POST /api/v1/auth/password/reset`)

Consumes the one-time token, hashes `newPassword` with Argon2id, increments `access_version`, and revokes all active sessions.

- **Request Body:**

| Field | Type | Required | Rules |
| --- | --- | --- | --- |
| `token` | string | Yes | One-time token from email |
| `newPassword` | string | Yes | 12–128 chars |
| `confirmPassword` | string | Yes | Must match `newPassword` |

- **Success (`200 OK`):** `{ "data": { "message": "Password has been reset successfully. Please sign in with your new password." } }`
- **Errors:** `400 INVALID_OR_EXPIRED_TOKEN`, `403 ACCOUNT_RESTRICTED`, `422 VALIDATION_ERROR`.
