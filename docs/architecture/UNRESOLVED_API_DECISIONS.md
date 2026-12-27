# Unresolved API & Architecture Decisions — App-Agri-tech (Backend Phase B0)

> **Purpose:** Records every unresolved decision discovered during the read-only inspection of `https://github.com/zenithbabiker-creator/App-Agri-tech` (`main`, commit `30dac24a19f7a7bcfb3ca2135088b8e5f3792a0f`) that requires an explicit joint decision before Backend Phase B1 contract freeze and Android integration.
> **Rule:** Facts from the inspected source code are strictly separated from proposed options and recommendations. **None of these decisions are finalized or approved yet.**

---

## Decision Summary Matrix

| Decision ID | Title | Blocking Phase | Android Change Likely? | Default Recommended Direction |
| --- | --- | --- | --- | --- |
| `D-01` | Authentication, Token Lifecycle & Device Binding | **B1 (Blocker)** | **YES** | OAuth2/JWT short-lived access + rotating revocable refresh tokens + device registration + Keystore storage |
| `D-02` | Media Upload Metadata Transport & Storage Flow | **B1 (Blocker)** | **YES** | Two-step metadata + binary upload (or multipart/presigned) linking blob to entity metadata & `X-Original-SHA256` |
| `D-03` | Pull Pagination, Cursor Semantics & Clock-Skew Safety | **B1 (Blocker)** | **YES** | Opaque keyset cursor / monotonic `change_seq` with `limit`, `nextCursor`, `hasMore` |
| `D-04` | Idempotency Key Scope, Hash Validation & Retention TTL | **B1 (Blocker)** | `NO` (optional client UX) | Scoped `(tenant/user, idempotency_key)` + request SHA-256 + 180–365 day retention; never cache transient `401`/`403`/`5xx` |
| `D-05` | Push Response Envelope Validation & Versioning | **B1 (Blocker)** | **YES** | Require `accepted: true` on `2xx`, add `schemaVersion`/`clientVersion`, keep `payloadJson` string for v1 |
| `D-06` | Out-of-Order Child Push & Missing Parent Semantics | **B1 (Blocker)** | **YES** | Return retryable status for missing-parent pending cases OR enforce client-side topological queue ordering |
| `D-07` | Conflict (`HTTP 409`) Detection & Resolution Workflow | **B1/B2** | **YES** | Version/timestamp conflict detection + server conflict inbox + explicit resolution endpoints (never silent overwrite) |
| `D-08` | Multi-Device Ownership & Pull Scoping Model | **B1 (Blocker)** | **YES** | Scope pull by authenticated user/assignment/region (not solely `installationId`); decide whether farms/visits pull to new devices |
| `D-09` | Canonical `(entityType, operation)` Naming & `isCurrent` Boundary Semantics | **B1** | `OPTIONAL / JOINT` | Backend supports all 14 emitted verbs; server computes single active boundary; fix Android `API_CONTRACT.md` |
| `D-10` | Media Limits, Allowed MIME Types, Scanning & Retention Policy | **B1** | `OPTIONAL / JOINT` | Strict size cap, image/PDF allowlist + magic-byte check, durable object storage, immutable retention, signed URLs |
| `D-11` | Client Clock Skew & Chronological Validation Tolerance | **B1** | `NO` | Preserve client timestamps + record `server_received_at`; warn/flag rather than reject minor skew |
| `D-12` | Exported Room Schema (`5.json`) & Enum Evolution Contract | **B1** | **YES** | Commit `5.json` from Android CI; lock 22 enums; forbid unversioned breaking enum additions |

---

## Detailed Decision Records

### D-01 — Authentication, Token Lifecycle & Device Binding
- **Source File & Path:**
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/remote/SyncApiClient.kt:136-282`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/core/datastore/AppPreferencesDataStore.kt`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/domain/model/SyncModels.kt:64-78`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/domain/model/ReviewModels.kt:71-106`
- **Actual Observed Behavior (Verified Fact):** Zero authentication exists. Only `X-Installation-Id` (plain DataStore UUID v4) and free-text `representativeName` are sent. `401` and `403` map to `PermanentError` (`retryCount = 5`).
- **Status:** `MISSING`.
- **Backend Implications:** Without real auth, backend cannot enforce RBAC, protect farmer PII, attribute scientific records to real accounts, or prevent forged diagnoses.
- **Options:**
  1. **Recommended:** Standard username/phone + password (or SSO/IdP) issuing short-lived JWT access tokens (e.g., 15–60 min) + long-lived rotating refresh tokens (e.g., 30–90 days for offline field reps) bound to a registered `installationId` record. Store tokens on Android in Keystore-encrypted storage.
  2. API key per device (weak revocation/rotation, no user attribution on shared tablets — **not recommended**).
  3. mTLS client certificates (high provisioning friction for rural Android deployments — **not recommended** as sole auth).
- **Open Questions to Resolve:**
  - Who provisions Field Rep, Expert, and Admin accounts (admin-created only, no public self-signup)?
  - What refresh-token idle timeout matches rural offline fieldwork (e.g., 30 vs 90 days)?
  - How are lost/stolen tablets revoked remotely?
  - Are shared tablets allowed (requiring per-user sign-in/switch while preserving offline queue ownership)?
- **Android Changes Required:** `YES` (login/re-auth screen, Keystore-encrypted token storage, `Authorization: Bearer` header, `401` refresh logic distinct from `PermanentError`, device registration call).

---

### D-02 — Media Upload Metadata Transport & Storage Flow
- **Source File & Path:**
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/sync/OfflineFirstSyncRepository.kt:357-460`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/remote/SyncApiClient.kt:184-249`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/core/media/PhotoStorageManager.kt`
  - `android/docs/API_CONTRACT.md:45-58`
- **Actual Observed Behavior (Verified Fact):** `uploadMediaFile()` sends raw binary bytes and 8 headers (`Content-Type`, `Accept`, `Idempotency-Key`, `X-Installation-Id`, `X-Entity-Type`, `X-Entity-Id`, `X-Content-SHA256`, undocumented `X-Original-SHA256`). Full `*SyncPayload` JSON in `sync_queue.payload_json` is ignored. Compression strips EXIF metadata.
- **Status:** `MISSING` (incomplete contract).
- **Backend Implications:** Server cannot link an uploaded image to `farmId`, `visitId`, `slotType`, `requestId`, `treatmentId`, or `followUpId`, nor record GPS/capture time/notes/original file size/`isActive`.
- **Options:**
  1. **Recommended (minimal change to existing routes):** Two-step paired sync — Android pushes `VISIT_PHOTO` / `ATTACHMENT` / `FOLLOWUP_PHOTO` metadata JSON to `POST /api/v1/field/sync/push` (or a dedicated `/media/init` endpoint), and uploads binary bytes to `POST /api/v1/field/media/upload` referencing `X-Entity-Id` + checksums (order-independent link or metadata-first).
  2. `multipart/form-data` single request with `metadata` JSON part + `file` binary part (atomic per file, requires changing `HttpSyncApiClient` body encoding and higher memory/retry cost on flaky rural networks).
  3. Presigned object-storage upload (`POST /media/upload-url` → direct `PUT` to GCS/S3 → `POST /media/complete` with metadata; best scalability for large binaries, more client steps).
- **Open Questions to Resolve:**
  - Should Android keep uploading compressed copies (max 1600px, q78) only, or also offer optional full-resolution upload over Wi-Fi for lab/ML research?
  - Should EXIF tags (orientation/GPS/timestamp) be copied from original to compressed JPEG?
- **Android Changes Required:** `YES` (mandatory — cannot be solved solely on backend).

---

### D-03 — Pull Pagination, Cursor Semantics & Clock-Skew Safety
- **Source File & Path:**
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/remote/SyncApiClient.kt:88-93,252-279`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/sync/OfflineFirstSyncRepository.kt:286-330`
- **Actual Observed Behavior (Verified Fact):** Single unpaginated `GET /api/v1/field/reviews/pull?installationId=<uuid>&since=<epochMs>`. Advances `lastServerPullAtEpochMs` to `response.serverTimeEpochMs` even if records were silently dropped due to missing local parents.
- **Status:** `MISSING`.
- **Backend Implications:** Risk of timeouts, unbounded payloads, missed same-millisecond/concurrent-transaction writes, and permanently skipped reviews when `farmId`/`visitId` are not yet locally present.
- **Options:**
  1. **Recommended:** Opaque keyset cursor backed by monotonic server `change_seq` (`BIGSERIAL`) or `(server_updated_at, entity_id)` tuple. Response adds `nextCursor: String?`, `hasMore: Boolean`, optional `limit` query param (default e.g. `100`, max `500`), keeping legacy `?since=` read-only fallback with safe overlap window during migration.
  2. Separate pull endpoints per resource (`/diagnoses`, `/expert-reviews`, `/review-requests`) — cleaner REST, more round trips on high-latency rural links.
- **Open Questions to Resolve:**
  - Should pull remain a single combined feed or per-resource streams?
  - How should Android recover a previously dropped orphan review once its parent `visitId` finishes syncing? (Recommended: never advance cursor past dropped rows, or expose targeted `GET /api/v1/field/visits/{visitId}/reviews`.)
- **Android Changes Required:** `YES` (persist opaque `lastPullCursor`, loop while `hasMore == true`, stop silent drop + cursor advance).

---

### D-04 — Idempotency Key Scope, Hash Validation & Retention TTL
- **Source File & Path:**
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/remote/SyncApiClient.kt:146-148,215-218`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/local/dao/AuditAndSyncDao.kt:105-127`
- **Actual Observed Behavior (Verified Fact):** `Idempotency-Key` is `queueId` (UUID v7), retained across auto and manual retries; editing an entity creates a *new* `queueId` (no payload mutation under same key expected).
- **Status:** `UNCERTAIN` (server policy undefined).
- **Backend Implications:** Must prevent duplicate records, detect key reuse with altered payload, avoid permanently caching transient failures, and handle offline devices replaying old keys weeks later.
- **Proposed Resolution (Recommendation):**
  - Scope key by `(installation_id, idempotency_key)` (or `(organization_id, idempotency_key)` — UUID v7 collision probability is negligible across devices, scoping prevents cross-tenant probing).
  - Store SHA-256 of canonical request body (`payloadJson` or binary digest) alongside stored response.
  - Identical key + identical hash → replay original `2xx` + `remoteRef`.
  - Identical key + different hash → return `409 Conflict`.
  - Persist `2xx` and deterministic `409` idempotency outcomes for **at least 180 days** (recommended: 365 days / full growing season); never cache `401`, `403`, `408`, `429`, or `5xx`.
- **Android Changes Required:** `NO`.

---

### D-05 — Push Response Envelope Validation & Versioning
- **Source File & Path:**
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/remote/SyncApiClient.kt:15-30,165-172,234-241`
- **Actual Observed Behavior (Verified Fact):** `SyncPushResponseDto` has `accepted: Boolean = true`, which is ignored on `200..299`. Empty or unparseable `2xx` responses report `Success`. `SyncPushEnvelope` has no `schemaVersion`, `appVersion`, or `expectedVersion`.
- **Status:** `IMPLEMENTED` (with defect) / `MISSING` (versioning).
- **Options:**
  1. **Recommended:** Backend strictly returns valid JSON `{ accepted: true, remoteRef, message }` on `2xx` and non-2xx on all rejections; Android validates `parsed != null && parsed.accepted == true` and treats `accepted == false` or malformed JSON as error. Add optional headers `X-Schema-Version` and `X-App-Version` (compatible with existing `SyncPushEnvelope`).
  2. Replace `payloadJson: String` with nested JSON object in a future `/api/v2/field/sync/push` endpoint once v1 stabilizes.
- **Open Questions to Resolve:**
  - What should `remoteRef` represent for non-media entities (e.g., server record ID, server revision/ETag, or sync receipt ID)?
  - Should `payloadJson` stay a JSON string in v1 to avoid blocking Phase B1?
- **Android Changes Required:** `YES` (response validation fix + version headers).

---

### D-06 — Out-of-Order Child Push & Missing Parent Semantics
- **Source File & Path:**
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/sync/OfflineFirstSyncRepository.kt:168-283`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/local/dao/AuditAndSyncDao.kt:75-82`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/domain/model/SyncModels.kt:64-78`
- **Actual Observed Behavior (Verified Fact):** Up to 50 items processed ordered by `created_at ASC`. Failure of `CREATE_FARM` does not pause `CREATE_VISIT` or `CREATE_VISIT_SYMPTOM`. Returning `400`/`404`/`422` immediately exhausts retries (`retryCount = 5`).
- **Status:** `UNCERTAIN` (needs joint rule).
- **Options:**
  1. **Recommended:** Joint fix — (a) Android skips downstream items referencing a `FAILED`/`CONFLICT` parent in the current sync run, AND (b) backend returns `408`/`429`/`503` (retryable) with clear Arabic message when a child entity arrives before an expected parent? *(Note: `404` vs `409` vs `425`/`503` must be chosen carefully so truly invalid bogus `farmId`s don't retry forever while legitimate out-of-order uploads don't die permanently.)*
  2. Server staging/pending queue for orphan child payloads (adds high complexity and hides real FK errors — **not recommended**).
  3. Batch push endpoint accepting an ordered transaction array (bigger Android refactor; good candidate for v2).
- **Android Changes Required:** `YES` (dependency-aware queue ordering / pause on failed parent, plus `UPDATE_*` after `LOCAL_ONLY` draft fix).

---

### D-07 — Conflict (`HTTP 409`) Detection & Resolution Workflow
- **Source File & Path:**
  - `android/app/src/main/java/sd/potato/ews/fieldapp/domain/model/SyncModels.kt:64-78`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/sync/OfflineFirstSyncRepository.kt:207-243`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/local/dao/AuditAndSyncDao.kt:105-115`
- **Actual Observed Behavior (Verified Fact):** `409` isolates item to `CONFLICT` with zero auto-retry. Manual retry re-sends the exact same stale payload with the exact same `queueId` (which would hit `409` again forever unless the server state changed!).
- **Status:** `MISSING` (resolution workflow undefined).
- **Open Questions to Resolve:**
  - Exact conflict triggers: `updatedAtEpochMs` skew vs. server `row_version` vs. field-level diff vs. locked scientific state (`CLOSED` request)?
  - Should `409` response include a machine-readable `conflictCode` and current server record snapshot so the user/admin can compare both versions?
  - Who is authorized to resolve conflicts (Admin/Expert via Dashboard vs. Field Rep via Android)?
  - Should Android keep `CONFLICT` items out of `retryAllFailedItems` (currently yes) and expose a dedicated resolution screen?
- **Android Changes Required:** `YES` (for viewing server version & resolving conflicts instead of blindly re-sending identical stale payload).

---

### D-08 — Multi-Device Ownership & Pull Scoping Model
- **Source File & Path:**
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/remote/SyncApiClient.kt:252-265`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/core/id/UuidGenerator.kt`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/local/entity/FarmEntity.kt`
- **Actual Observed Behavior (Verified Fact):** Pull sends `installationId` (UUID v4 per install). No `userId` or `organizationId` exists. No pull endpoints exist for `farms`, `visits`, `treatments`, boundaries, or media refs.
- **Status:** `MISSING`.
- **Open Questions to Resolve:**
  - Is a Field Rep strictly tied to one device, or can they replace a phone / collaborate on shared farms?
  - Should pull return reviews for: (a) farms created by the authenticated user, (b) farms assigned to the user's state/locality, or (c) all farms in the user's organization?
  - Will Phase B2/Android Phase 7 require full down-sync of `farms`, `visits`, and `treatments` to restore a replacement device?
- **Android Changes Required:** `YES` (stop scoping pull solely to `installationId`; add full restore sync if required).

---

### D-09 — Canonical `(entityType, operation)` Naming & `isCurrent` Boundary Semantics
- **Source File & Path:**
  - `android/docs/API_CONTRACT.md:21-25`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/repository/OfflineFirstSpatialRepository.kt:102`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/local/dao/SpatialDao.kt:30-37`
- **Actual Observed Behavior (Verified Fact):** Code emits 14 verb-prefixed operations (and `REVIEW_REQUEST_RESPONSE`, not `REVIEW_REQUEST`). Saving a new `FarmBoundary` always writes `isCurrent = true` without updating older rows to `false`.
- **Status:** `IMPLEMENTED` (doc mismatch & boundary flag defect).
- **Proposed Resolution (Recommendation):**
  - Keep all 14 emitted operation strings as canonical v1 (do **not** force a breaking rename to `CREATE | UPDATE | RESPOND`).
  - On backend, enforce **at most one `is_current = true`** row per `farm_id` in `farm_boundaries` (transactional demotion of older rows ordered by `created_at` / server acceptance, keeping full history).
  - Fix `android/docs/API_CONTRACT.md` in an Android PR.
- **Android Changes Required:** `OPTIONAL / JOINT` (recommended bugfix for `isCurrent` and docs).

---

### D-10 — Media Limits, Allowed MIME Types, Scanning & Retention Policy
- **Source File & Path:**
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/remote/SyncApiClient.kt:184-249`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/local/entity/ReviewEntities.kt` (`attachments.mime_type`)
- **Actual Observed Behavior (Verified Fact):** No client-side file size limit or MIME allowlist is enforced on `ATTACHMENT`. Raw bytes are streamed with `Content-Type: mimeType`.
- **Status:** `MISSING`.
- **Open Questions to Resolve:**
  - Max bytes per upload (e.g., 10 MB vs 25 MB)?
  - Allowed MIME types for `VISIT_PHOTO`/`FOLLOWUP_PHOTO` (e.g., `image/jpeg`, `image/png`, `image/webp`) and `ATTACHMENT` (plus `application/pdf`?)?
  - Malware/content scanning requirement (sync vs async quarantine state)?
  - Storage provider (GCS / S3 / MinIO), encryption-at-rest, backup/retention duration (scientific archive — years?), and signed URL TTL for Expert/Admin reads?
- **Android Changes Required:** `OPTIONAL / JOINT` (client-side size/MIME validation + displaying server rejection messages).

---

### D-11 — Client Clock Skew & Chronological Validation Tolerance
- **Source File & Path:**
  - `android/app/src/main/java/sd/potato/ews/fieldapp/domain/model/VisitModels.kt:80-87`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/domain/model/TreatmentModels.kt:107-146`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/domain/model/ReviewModels.kt:87-105`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/core/export/CsvReportExporter.kt` (`Africa/Khartoum`)
- **Actual Observed Behavior (Verified Fact):** All timestamps are device-generated Unix epoch ms (`System.currentTimeMillis()`). Client rules allow a `24h` (`86_400_000L`) grace tolerance between related dates (e.g., visit vs symptom onset, treatment vs visit).
- **Status:** `UNCERTAIN` (server validation policy undefined).
- **Backend Implications:** Rural offline phones frequently have skewed clocks (wrong date/year/timezone). Using client `updatedAtEpochMs` naively for conflict resolution or hard-rejecting future timestamps can silently drop real field data.
- **Proposed Resolution (Recommendation):**
  - Always store client timestamps (`*_at_epoch_ms`) **and** server-assigned `server_received_at` / `server_updated_at` separately.
  - Use server-assigned `row_version` / `change_seq` for sync cursors and conflict detection (not device clock alone).
  - Flag severe clock skew (e.g., `|sentAtEpochMs - serverTime| > 24h`) as metadata warning rather than rejecting scientific records.
- **Android Changes Required:** `NO` (optional warning banner when `|serverTimeEpochMs - localNow|` exceeds threshold).

---

### D-12 — Exported Room Schema (`5.json`) & Enum Evolution Contract
- **Source File & Path:**
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/local/AppDatabase.kt`
  - `android/app/build.gradle.kts:55`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/local/converter/RoomTypeConverters.kt`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/sync/OfflineFirstSyncRepository.kt:599-601`
  - `ci-reports/phase-1.2-room-schema-verification.md`
- **Actual Observed Behavior (Verified Fact):** `android/app/schemas/` does **not** exist in GitHub at commit `30dac24a`. Local Gradle/KSP builds have not committed `5.json`. Both `RoomTypeConverters` and `parseEnum()` silently coerce unknown enum strings to `null`/fallback defaults.
- **Status:** `MISSING` (`5.json` artifact absent) / `IMPLEMENTED` (silent coercion risk).
- **Open Questions to Resolve:**
  - Confirm green Android GitHub Actions run URL and commit exported `5.json` to Android repo as a schema baseline.
  - Governance rule for adding new enum values (e.g., new `ConditionCategory` or `DiagnosisStatus`): require API version bump or client capability header before emitting new values to older clients.
- **Android Changes Required:** `YES` (commit `5.json`; handle unknown enums safely without silently changing meaning).

---

## 3. Recommended Sequencing Before Backend Phase B1 Coding

1. **Resolve P0 Blockers Jointly:** Sign off on `D-01` (Auth/RBAC/Tokens), `D-02` (Media metadata transport), `D-03` (Pull cursor pagination), `D-04` (Idempotency TTL & scoping), `D-05` (Push validation & versioning), `D-06` (Out-of-order parent handling), and `D-08` (Pull ownership scoping).
2. **Freeze OpenAPI v1 Contract:** Produce formal OpenAPI specification + canonical JSON Schemas for all 11 `*SyncPayload` models, exact 14 emitted operation strings, and exact 22 enums (verifying `WEAK_APPROXIMATE`).
3. **Android Repo Parallel Follow-Up Tasks (Separate PRs, Out of Backend Repo Scope):** Fix `OnConflictStrategy.REPLACE` FK hazard, validate `SyncPushResponseDto.accepted`, implement `D-01`/`D-02`/`D-03` client support, fix missing `UPDATE_FARM`/`UPDATE_VISIT` queue entries and orphaned photo-delete queue entry, update `android/docs/API_CONTRACT.md`, and commit exported `5.json`.
