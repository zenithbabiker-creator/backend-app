# Backend Phase B7 — Offline Synchronization, Idempotency & Conflict Resolution

## Final Verdict

**`BLOCKED` — Live Self-Hosted PostgreSQL Runtime Not Running in Container**

> **Infrastructure Constraint:** Zero Google Cloud and zero Firebase dependencies are used anywhere in this project. All persistence schemas target **self-hosted PostgreSQL**.

All Phase B7 backend deliverables (PostgreSQL migration, exact Android `SyncPushEnvelope` push router & batch router, canonical JSON SHA-256 idempotency ledger, optimistic concurrency checks, non-LWW scientific conflict matrix, monotonic `changeSeq` pull feed, user-scoped opaque cursors, pull recovery checkpoints, deletion tombstones, sync rate limiter with `Retry-After`, conflict/operation observability, and unit + HTTP integration tests) are implemented and verified offline. Because no live PostgreSQL instance is running inside this container, end-to-end transactional SQL execution (`BIGSERIAL`, `UNIQUE`, `FOR UPDATE`, rollback isolation) could not be tested against a running database engine.

## Exact Android Contract Support (`30dac24a`)

- **Push:** `POST /api/v1/field/sync/push` (single `SyncPushEnvelope` with double-serialized `payloadJson` string and triple-serialized `geometryGeoJson` string) and `POST /api/v1/field/sync/push/batch` (`200` if all accepted, `207 Multi-Status` when any item is rejected/conflicted).
- **Supported Operations:** `CREATE_FARM`, `UPDATE_FARM`, `CREATE_FARM_BOUNDARY`, `CREATE_AFFECTED_AREA`, `CREATE_VISIT`, `UPDATE_VISIT`, `CREATE_VISIT_SYMPTOM`, `SUBMIT_REVIEW_REQUEST_RESPONSE`, `CREATE_TREATMENT`, `UPDATE_TREATMENT`, `CREATE_TREATMENT_FOLLOWUP`.
- **Media Guard:** `UPLOAD_VISIT_PHOTO`, `UPLOAD_REQUEST_ATTACHMENT`, and `UPLOAD_FOLLOWUP_PHOTO` sent to `/field/sync/push` are explicitly rejected (`400`, `accepted: false`) directing clients to `/api/v1/field/media/upload` or `/api/v1/media/uploads`.
- **Pull:** `GET /api/v1/field/reviews/pull` & `GET /api/v1/sync/pull` supporting opaque user-scoped `cursor`, backward-compatible inclusive `?since=<epochMs>`, `limit`, `hasMore`, `nextCursor`, `version`, `tombstones`, and `GET /api/v1/sync/checkpoints/:installationId`.
- **Strict Rejection Contract:** Rejected operations ALWAYS return non-2xx HTTP status (`400`, `401`, `403`, `404`, `409`, `429`) with `{ accepted: false, error: { ... } }` — never HTTP `200` with `accepted: false`.

## Explicit Conflict Resolution Matrix (No Blind Last-Write-Wins)

| Scenario | Resolution |
| --- | --- |
| Identical push replay (same `Idempotency-Key` & canonical payload hash) | `200 OK`, `{ accepted: true, replayed: true }` with original `remoteRef` & `version`. |
| Reused `Idempotency-Key` with changed payload | `409 Conflict`, logged in `sync_conflicts` (`IDEMPOTENCY_PAYLOAD_MISMATCH`). |
| Concurrent `UPDATE_FARM` with stale `expectedVersion` | `409 Conflict`, logged (`CONCURRENT_FARM_UPDATE`). Never overwrites `diagnosisSummaryStatus`. |
| `UPDATE_VISIT` modifying scientific fields | `409 Conflict`, logged (`IMMUTABLE_VISIT_CONFLICT`). Historical visit preserved untouched. |
| `UPDATE_VISIT` with `expertReviewStatus = PENDING_SYNC` | Appends `visit_review_status_events` row without mutating the historical visit. |
| `CREATE_FARM` matching nearby/similar farm | Accepts new farm with its own stable UUID (`autoMerged: false`) and attaches `duplicateCandidates[]` advisory metadata. |
| `SUBMIT_REVIEW_REQUEST_RESPONSE` on `CLOSED` request | `409 Conflict`, logged (`REVIEW_REQUEST_CLOSED`). Non-closed responses append to `review_request_response_history`. |
| Media idempotency conflict (different `contentSha256`) | `409 Conflict` (enforced in Phase B5). |
| Representative attempting diagnosis/expert mutations | `403 Forbidden` (server-authoritative expert diagnosis preserved). |
| Cross-user pull cursor reuse | `403 Forbidden` (cursor includes user `scopeHash`). |

## Unblock Steps (To Reach `PASS`)

1. Apply `db/migrations/0001_*.sql`, `0002_*.sql`, and `0003_phase_b7_sync_engine.sql` to self-hosted PostgreSQL 16 + PostGIS.
2. Bind a `pg.Pool`-backed `PostgresSyncStore` implementation inside a transactional unit of work (`BEGIN`/`COMMIT`/`ROLLBACK`) and rerun all Phase B7 tests against the live database.
