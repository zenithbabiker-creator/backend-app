# Backend Phase B5 — Media Storage and Upload Integrity

## Final Verdict

**`BLOCKED` — Live Self-Hosted PostgreSQL & S3-Compatible Storage Not Running in Container**

> **Infrastructure Constraint:** Zero Google Cloud and zero Firebase dependencies are used anywhere in this project. Media storage uses any self-hosted **S3-compatible object storage** (MinIO, Ceph RGW, Garage, SeaweedFS) signed with native AWS Signature Version 4 (`node:crypto`) alongside **self-hosted PostgreSQL**.

All Phase B5 code artifacts (PostgreSQL migration, extensible category registry, native SigV4 S3 adapter, magic-byte MIME validator, SHA-256 integrity checks distinguishing original vs compressed hashes, idempotency, resumable chunked uploads, failure logging with `retainLocalCopy: true`, authorized streaming downloads, unit tests, SQL-contract tests, and HTTP integration tests) are implemented and verified offline. Because neither a live PostgreSQL server nor a live S3-compatible server (e.g., MinIO) is running inside this container, end-to-end persistence against live PostgreSQL + S3 has not yet been executed.

## Implemented Components

| Area | File | Purpose |
| --- | --- | --- |
| Migration (UP) | `db/migrations/0002_phase_b5_media_storage.sql` | `media_categories` (extensible), `media_objects`, `media_upload_sessions`, `media_upload_parts`, `media_upload_failures` (`retain_local_copy = TRUE` enforced). |
| Migration (DOWN) | `db/migrations/0002_phase_b5_media_storage.down.sql` | Dependency-safe rollback script. |
| Types & Config | `server/media/types.ts` | Category rules (`VISIT_PHOTO`, `REQUEST_ATTACHMENT`, `FOLLOWUP_PHOTO`, extensible), size limits, and credential-safe `PublicMediaDto`. |
| Validation | `server/media/validation.ts` | Magic-byte detection (`image/jpeg`, `image/png`, `image/webp`, `application/pdf`), MIME-vs-content check, constant-time SHA-256 verification, `ATTACHMENT` → `REQUEST_ATTACHMENT` normalization. |
| S3 Adapter | `server/media/objectStorage.ts` | Self-hosted `S3CompatibleObjectStorage` (SigV4 multipart + single PUT/GET/DELETE) and `InMemoryObjectStorage` test double. Credentials are never exposed. |
| Repositories | `server/media/repository.ts`, `server/media/postgresStore.ts`, `server/media/inMemoryStore.ts` | Strictly parameterized PostgreSQL store and deterministic test double. |
| Service & Routes | `server/media/service.ts`, `server/media/routes.ts` | Single-shot upload (`POST /api/v1/media` and `/api/v1/field/media/upload`), resumable uploads (`/api/v1/media/uploads/*`), authorized downloads (`/api/v1/media/:mediaId/download`), admin failure logs (`/api/v1/admin/media/upload-failures`). |

## Comparison: Approved Contract vs Actual Android Client (`30dac24a`)

| Requirement | Actual Android Implementation | Gap & Required Android Change |
| --- | --- | --- |
| Relational & scientific metadata (`farmId`, `visitId`, `treatmentId`, `followUpId`, `requestId`, `slotType`, `capturedAt`, GPS, notes) | `VisitPhotoSyncPayload` / `AttachmentSyncPayload` / `FollowUpPhotoSyncPayload` are serialized in `sync_queue.payload_json` but **never sent** by `OfflineFirstSyncRepository.processQueueItem()`. | **REQUIRED:** Send metadata via `X-Metadata-Json` header (single-shot) or `POST /api/v1/media/uploads` JSON body (resumable). |
| Original vs compressed SHA-256 | Client sends both `X-Content-SHA256` and `X-Original-SHA256` (`SyncApiClient.kt:212-223`), though `X-Original-SHA256` was undocumented in `API_CONTRACT.md`. | **OK (Doc update):** Backend supports and stores both distinctly. Update Android docs. |
| EXIF preservation | `PhotoStorageManager.decodeOrientedBitmap()` strips EXIF GPS & capture timestamps on JPEG re-encode. | **REQUIRED:** Send `capturedAt`, `latitude`, `longitude`, and `gpsAccuracyMeters` explicitly in metadata payload. |
| Response validation (`accepted`) | `SyncApiClient.kt` ignores `accepted` and treats any HTTP `200..299` as success. | **REQUIRED:** Validate `accepted === true` and persist returned `mediaId` + `storageRef`. |
| Resumable interrupted uploads | Raw single-shot `POST` only; no chunking or session resume. | **RECOMMENDED:** Adopt `POST /api/v1/media/uploads` → `PUT /parts/:n` → `POST /complete` for large files on weak rural networks. |
| Client-side size/MIME preflight | No pre-upload file-size cap or MIME allowlist on `ATTACHMENT`. | **RECOMMENDED:** Check max limits and allowed types before queuing; handle `413`/`415`/`422` without deleting local originals. |
| Pre-upload photo deletion | `deleteLocalPhotoBeforeUpload` removes local files without cancelling queued `UPLOAD_VISIT_PHOTO` rows. | **REQUIRED:** Cancel/remove pending `sync_queue` entry when deleting a local photo before upload. |
| Authorized download | No media download endpoint implemented in `SyncApiClient.kt`. | **RECOMMENDED:** Use `GET /api/v1/media/:mediaId/download` with Bearer token for review thumbnails/attachments. |

## Unblock Steps (To Reach `PASS`)

1. Start self-hosted PostgreSQL 16 (`db/migrations/0001_*.sql` + `0002_*.sql`) and a self-hosted S3-compatible server (e.g., MinIO) with a private bucket.
2. Configure `PG*` and `S3_*` environment variables (never committed to source control).
3. Wire a `pg.Pool`-backed `SqlExecutor` into `PostgresMediaStore` and `S3CompatibleObjectStorage` into `createApp()`, then rerun the full Phase B5 suite against the live services.
