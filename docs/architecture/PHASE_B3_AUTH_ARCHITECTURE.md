# Phase B3 — Authentication, User Management & Authorization Architecture

## 1. Overview

This module implements the Central Backend authentication, device binding, session lifecycle, RBAC, resource-level authorization, audit logging, and brute-force protection layer for **App-Agri-tech** without creating any frontend screens.

- **Roles Supported:** `FIELD_REPRESENTATIVE`, `AGRICULTURAL_EXPERT`, `ADMINISTRATOR` (matching Android `FieldEnums.kt`).
- **Storage Adapter:** Abstract `AuthStore`, `ResourceScopeStore`, and `AuditStore` interfaces (`server/auth/store.ts`, `server/auth/audit.ts`) currently backed by isolated in-memory adapters ready for self-hosted PostgreSQL replacement. No Google Cloud or Firebase services are used.
- **No External Auth Dependencies:** Uses Node.js 22 built-in `node:crypto` (`scrypt`, `HMAC-SHA256`, `SHA-256`, `timingSafeEqual`, `randomBytes`) and Express `4.21.x`.

## 2. Implemented Endpoints

### Auth & Session Lifecycle (`/api/v1/auth`)
| Method | Path | Auth | Behavior |
| --- | --- | --- | --- |
| `GET` | `/api/v1/auth/bootstrap-status` | Public | Returns `{ initialized: boolean }`. |
| `POST` | `/api/v1/auth/bootstrap-admin` | Public (one-time) | Creates initial `ADMINISTRATOR`; permanently locks (`409 BOOTSTRAP_LOCKED`) once any admin exists. Rate-limited. |
| `POST` | `/api/v1/auth/login` | Public | Verifies `scrypt` password with constant-time dummy check on missing user, checks `ACTIVE` status, binds/checks UUID v4 `installationId`, issues short-lived HS256 JWT + opaque refresh token. Rate-limited with exponential lockout. |
| `POST` | `/api/v1/auth/refresh` | Refresh token | Rotates refresh token in-place, stores only SHA-256 hash, detects reuse of rotated/revoked token (revokes entire token family & session + logs `REFRESH_TOKEN_REUSE_DETECTED`), checks device binding. Rate-limited. |
| `POST` | `/api/v1/auth/logout` | Access or refresh token | Revokes current session and linked refresh tokens. |
| `POST` | `/api/v1/auth/logout-all` | Bearer | Increments `tokenVersion` and revokes all active sessions for caller. |
| `GET` | `/api/v1/auth/me` | Bearer | Returns safe public user DTO, `sessionId`, `installationId`. |
| `POST` | `/api/v1/auth/change-password` | Bearer | Verifies current password, enforces strength policy, updates hash, revokes all sessions. Rate-limited. |
| `GET` | `/api/v1/auth/sessions` | Bearer | Lists caller's sessions (never exposes tokens/hashes). |
| `DELETE` | `/api/v1/auth/sessions/:sessionId` | Bearer | Revokes caller's own session (`403` for foreign session). |

### Device / Installation Management (`/api/v1/devices`)
| Method | Path | Auth | Behavior |
| --- | --- | --- | --- |
| `POST` | `/api/v1/devices/register` | Bearer | Registers/updates UUID v4 `installationId` bound to caller; blocks hijacking or un-revoking revoked devices. |
| `GET` | `/api/v1/devices` | Bearer | Own devices for reps/experts; all devices for admins. |
| `POST` | `/api/v1/devices/:installationId/revoke` | Bearer | Own device or admin; marks `REVOKED` and kills bound sessions immediately. |

### Protected Domain Routes (Resource-Level Authorization)
- **Field (`/api/v1/field/*`):** `GET/POST /farms`, `GET/PATCH /farms/:farmId`, `POST /review-requests/:requestId/respond`. Ownership is strictly derived from `req.auth.userId` — client `employeeId`, `ownerUserId`, or `role` fields are ignored for non-admins. Closed requests return `409`.
- **Expert (`/api/v1/expert/*`):** `GET /cases`, `GET /cases/:farmId`, `POST /cases/:farmId/diagnoses`, `POST /cases/:farmId/review-requests`, `POST /review-requests/:requestId/close`. Scoped strictly to assigned states or assigned `farmId`s. `expertUserId` is strictly derived from `req.auth.userId`. Representatives and Administrators are denied scientific diagnosis authoring (`403`).
- **Admin (`/api/v1/admin/*`):** User lifecycle CRUD (`create`, `list`, `get`, `update`, `activate`, `suspend`, `deactivate`, `reset-password`), session inspection & revocation, device inspection & revocation, expert case assignment (`POST /assignments/expert`), and filtered audit log queries (`GET /audit-logs`). Self-suspension/deactivation and demoting/suspending the last active admin are blocked (`409`).

## 3. Consistent Error Envelope

All errors return:
```json
{
  "error": {
    "code": "INVALID_CREDENTIALS",
    "message": "Invalid email or password.",
    "requestId": "uuid",
    "timestamp": "2026-12-25T10:00:00.000Z"
  }
}
```
Codes: `AUTH_REQUIRED` (401), `INVALID_CREDENTIALS` (401), `TOKEN_EXPIRED` (401), `TOKEN_INVALID` (401), `SESSION_REVOKED` (401), `REFRESH_TOKEN_INVALID` (401), `REFRESH_TOKEN_EXPIRED` (401), `REFRESH_TOKEN_REVOKED` (401), `DEVICE_REVOKED` (401), `DEVICE_MISMATCH` (401), `ACCOUNT_INACTIVE` (403), `FORBIDDEN` (403), `RESOURCE_OUT_OF_SCOPE` (403), `NOT_FOUND` (404), `CONFLICT` (409), `BOOTSTRAP_LOCKED` (409), `VALIDATION_ERROR` (400), `RATE_LIMITED` (429), `INTERNAL_ERROR` (500).

## 4. Security Safeguards & Production Readiness Note

- Passwords hashed with `scrypt` (`N=16384, r=8, p=1`, unique 16-byte random salt, 64-byte key) + `timingSafeEqual`.
- Refresh tokens stored strictly as SHA-256 hashes; raw tokens are never logged or returned after issuance.
- Access tokens default to 15-minute TTL, HS256 strictly enforced (`alg: 'none'` rejected), verified against live session/device/`tokenVersion` on every request so revocation, suspension, and role changes take effect immediately.
- Audit logger automatically redacts sensitive keys (`password`, `token`, `hash`, `secret`, `authorization`, `cookie`).
- **Deployment prerequisite:** Swap `InMemoryAuthStore` / `InMemoryResourceScopeStore` / `InMemoryAuditStore` with a PostgreSQL adapter and configure `JWT_ACCESS_SECRET` + `ALLOWED_ORIGINS` (and optionally `INITIAL_ADMIN_EMAIL` / `INITIAL_ADMIN_PASSWORD`) via environment secrets before production launch.
