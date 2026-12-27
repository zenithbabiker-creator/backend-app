# Security Summary

**Reviewed Files**: 20+ backend routes, middleware, storage, domain, sync, scientific validation, migration, and deployment config files  
**Issues Resolved**: 4  

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Rate-Limit Bypass | `server/sync/routes.ts` | 57 | Sync rate limiting used the client-supplied `X-Installation-Id` header ahead of the token-verified installation ID, allowing header rotation to open new request buckets. | Medium | Fixed | Keyed sync rate limits strictly on the authenticated user ID and token-verified installation ID. |
| Missing Cache Controls on Protected Data | `server/auth/middleware.ts` | 40 | `Cache-Control: no-store` was only applied to `/auth` and `/admin` routes, leaving farm, visit, sync, and media responses without explicit no-store headers. | Low | Fixed | Extended `no-store` and `no-cache` headers to all protected API prefixes (`/field`, `/sync`, `/farms`, `/visits`, `/media`). |
| Unvalidated Tombstone Body Shape | `server/sync/routes.ts` | 201 | `POST /admin/sync/tombstones` read fields from `req.body` without confirming it was a plain JSON object. | Low | Fixed | Added an explicit plain-object check returning a clean `400 VALIDATION_ERROR` response for arrays or non-objects. |
| Ephemeral Store Production Guard | `server/app.ts` | 145 | The server only exposed `/health` returning `{ status: 'ok' }` regardless of whether in-memory stores were active in production. | Medium | Fixed | Added `GET /ready` returning HTTP `503` when `NODE_ENV=production` is running on in-memory adapters. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Credentials & Secrets | `server/auth/config.ts`, `.env.example` | Secrets are loaded from server environment variables (`process.env`) with zero hardcoded keys; signing secrets are not stored in `.env.example`. |
| Database Queries | `server/media/postgresStore.ts`, `server/domain/postgresStore.ts` | Queries use bound parameterized placeholders (`$1`, `$2`, ...); zero string-interpolated user values in SQL. |
| Access Control & Ownership | `server/auth/middleware.ts`, `server/media/service.ts` | Protected routes verify bearer tokens, enforce roles, and check farm-level scope before returning records or downloading media binaries. |
| Safe File Uploads & Downloads | `server/media/routes.ts`, `server/media/service.ts` | Uploads stream with hard byte caps (`413`), check file signatures and SHA-256 hashes, and downloads use server-generated filenames with `nosniff`. |
| Strict CORS & Error Envelopes | `server/auth/middleware.ts`, `server/auth/errors.ts` | Origins are checked against an explicit allowlist (no wildcard `*`) and error responses never expose stack traces or storage credentials. |
| Dependency Audit | `bun.lock` | `bun audit` checked 258 packages and reported 0 vulnerabilities. |

---

## PoC Verification

### Sync Rate-Limit Header Rotation
#### Summary
| Field | Value |
|---|---|
| Issue Type | Rate-Limit Bypass |
| Impact | Medium |
| Affected File | `server/sync/routes.ts:57` |
| Test Scenario | Authenticated caller sends repeated `GET /api/v1/sync/pull` requests while rotating `X-Installation-Id` across values under a 2-request limit. |

#### How It Was Fixed
The sync rate limiter now builds its tracking key strictly from the verified token claims (`actor.userId` and `actor.installationId ?? 'default'`), ignoring any unverified `X-Installation-Id` request header.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Request enters `GET /api/v1/sync/pull` after `requireAuth` validates the bearer token. | Verified `req.auth` populated |
| 2 | `enforceSyncRateLimit` computes `${actor.userId}:${actor.installationId ?? 'default'}`. | Header value ignored |
| 3 | Rotating header shares the same 2-request bucket; subsequent call exceeds limit. | **Handled Safely (`429` + `Retry-After`)** |

#### Conclusion
**Fix Verified** — Rotating `X-Installation-Id` can no longer create fresh sync rate-limit buckets. Verified by `tests/backend/security_readiness.test.ts` (61/61 tests passing).

### Production Readiness Guard on Ephemeral Stores
#### Summary
| Field | Value |
|---|---|
| Issue Type | Misconfigured Production Persistence |
| Impact | Medium |
| Affected File | `server/app.ts:145` |
| Test Scenario | `GET /ready` called with `NODE_ENV=production` while in-memory adapters remain attached. |

#### How It Was Fixed
Added a dedicated `GET /ready` endpoint that inspects active persistence and object-storage adapters and returns HTTP `503` whenever production runs on in-memory stores.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `GET /ready` executes on `server/app.ts`. | Checks adapter instances |
| 2 | `isProduction && usesInMemoryPersistence` evaluates to `true`. | Readiness fails closed |
| 3 | Response returned with status `503` and `persistenceMode: "in-memory"`. | **Handled Safely** |

#### Conclusion
**Fix Verified** — Load balancers and orchestrators will refuse to route production traffic to an ephemeral in-memory instance. Verified by `tests/backend/security_readiness.test.ts`.
