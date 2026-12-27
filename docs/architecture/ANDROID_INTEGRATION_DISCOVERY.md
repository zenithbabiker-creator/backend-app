# Android Integration Discovery — App-Agri-tech (Backend Phase B0)

> **Status:** Discovery Document — **NOT** an integration readiness declaration.
> **Scope:** Read-only inspection of the Android Field Representative repository (`SYSTEM A`) as the sole technical reference for designing the new Central Backend (`SYSTEM B`). No APIs, database schemas, authentication flows, or application code were implemented in this phase.

---

## 1. Inspection Provenance & Reference Baseline

| Item | Verified Value |
| --- | --- |
| Reference Repository | `https://github.com/zenithbabiker-creator/App-Agri-tech` |
| Branch | `main` |
| Exact Commit SHA | `30dac24a19f7a7bcfb3ca2135088b8e5f3792a0f` |
| Commit Date | `2026-12-24 15:06:18 +0200` |
| Commit Message | `fix(mapper): correct locationCapturedAt mapping in FarmEntityMapper` |
| Inspection Mode | Read-only detached checkout (`/tmp/app-agri-tech-ref`); zero edits, branches, commits, or PRs created on Android repo |
| Kotlin Source Count | `94` main `.kt` files under `android/app/src/main`, `13` unit test `.kt` files under `android/app/src/test` |
| Android App Config | `applicationId = "sd.potato.ews.fieldapp"`, `minSdk = 26`, `targetSdk = 35`, `compileSdk = 35`, `versionCode = 6`, `versionName = "0.6.0-phase6"` (`android/app/build.gradle.kts:11-18`) |
| Room Schema Version | `5` (`exportSchema = true`, `JournalMode.WRITE_AHEAD_LOGGING`) — **Note:** `android/app/schemas/` does **not** exist on disk at this commit (`5.json` not yet exported/committed). |
| Local Verification Limitation | Source code was verified statically. Gradle/KSP/JUnit/GitHub Actions builds were **not** executed in this Phase B0 discovery container; no remote CI run URL is recorded in `ci-reports/phase-1.2-github-actions-results.md`. |

### Facts vs. Recommendations Convention

Throughout this document and its companion registers:
- **Verified Fact** = directly observed in source code at commit `30dac24a19f7a7bcfb3ca2135088b8e5f3792a0f`.
- **Status Classification:** `IMPLEMENTED` | `MISSING` | `UNCERTAIN`.
- **Recommendation** = proposed backend or joint resolution; requires explicit decision before Phase B1 implementation.

---

## 2. Executive Verification of Prior Audit Findings

All seven focus findings from prior API audits were independently re-verified directly against commit `30dac24a19f7a7bcfb3ca2135088b8e5f3792a0f`:

| Prior Audit Hypothesis | Verification Result at `30dac24a` | Primary Source Evidence |
| --- | --- | --- |
| Authentication and token lifecycle are unresolved | **CONFIRMED (`MISSING`)** — Zero `Authorization` headers, tokens, login, logout, refresh, or credential storage exist anywhere in `android/app/src/main/`. | `SyncApiClient.kt:136-282`, `AppPreferencesDataStore.kt`, `grep` returned zero auth/token matches. |
| Media metadata transport is incomplete | **CONFIRMED (`MISSING` / partial)** — `payloadJson` containing full media metadata (`farmId`, `visitId`, `slotType`, `gps`, `capturedAt`, `notes`, `fileSizeBytes`, `mimeType`, etc.) is stored in `sync_queue` but **completely ignored** by `OfflineFirstSyncRepository.processQueueItem()` when calling `uploadMediaFile()`. Also, header `X-Original-SHA256` IS sent in code but **omitted** from `android/docs/API_CONTRACT.md`. | `OfflineFirstSyncRepository.kt:357-415`, `SyncApiClient.kt:212-223`, `android/docs/API_CONTRACT.md:47-55`. |
| Pull pagination and cursors are unresolved | **CONFIRMED (`MISSING`)** — `GET /api/v1/field/reviews/pull` accepts only `installationId` and optional `since` (epoch ms). No `cursor`, `limit`, `page`, or `hasMore` exist in DTOs or client loop. | `SyncApiClient.kt:88-93`, `SyncApiClient.kt:252-279`, `OfflineFirstSyncRepository.kt:290-329`. |
| Actual operation names differ from simplified API examples | **CONFIRMED (`IMPLEMENTED`, doc mismatch)** — `android/docs/API_CONTRACT.md:23` states `"CREATE | UPDATE | RESPOND"`. Actual repositories emit **14 distinct verb-prefixed operation names** (e.g., `CREATE_FARM`, `SUBMIT_REVIEW_REQUEST_RESPONSE`, `UPLOAD_VISIT_PHOTO`). | `OfflineFirstFarmRepository.kt:198`, `OfflineFirstSpatialRepository.kt:173,261`, `OfflineFirstVisitRepository.kt:166,263,372`, `OfflineFirstReviewRepository.kt:160,257`, `OfflineFirstTreatmentRepository.kt:159,267,353`. |
| Idempotency and retry semantics need explicit decisions | **CONFIRMED (`IMPLEMENTED` locally, server semantics unresolved)** — Client sends `Idempotency-Key: <queueId>` (UUID v7) and preserves `queueId` across auto and manual retries; `MAX_AUTO_RETRIES = 5`; `409` isolates to `CONFLICT`; `408/429/5xx` retry; other `4xx` stop auto-retry (`retryCount = 5`). No server-side response replay, conflict merge endpoint, or stale `UPLOADING` recovery exists. | `SyncModels.kt:42-93`, `AuditAndSyncDao.kt:75-127`, `OfflineFirstSyncRepository.kt:112-283`. |
| Android currently has push response validation limitations | **CONFIRMED (`IMPLEMENTED` with defect)** — `SyncPushResponseDto` declares `val accepted: Boolean = true`, but **neither `pushEntity()` nor `uploadMediaFile()` checks `parsed?.accepted`**. Any HTTP `200..299` (even `{"accepted": false}`, blank body, or invalid JSON) is classified as `SyncHttpOutcome.Success`. | `SyncApiClient.kt:26-30`, `SyncApiClient.kt:165-172`, `SyncApiClient.kt:234-241`. |
| `payloadJson` is a JSON string, not a nested JSON object | **CONFIRMED (`IMPLEMENTED`)** — `SyncPushEnvelope.payloadJson` is typed as `String`. Additionally, spatial geometry fields (`boundaryGeoJson`, `geometryGeoJson`) are also JSON strings, creating **triple-serialized GeoJSON** on the wire. | `SyncApiClient.kt:15-24`, `SpatialEntityMapper.kt:13-43`, `FarmEntityMapper.kt:28`. |

### Additional Critical Defects Discovered in Source (Not Previously Highlighted)

1. **`OnConflictStrategy.REPLACE` + `ON DELETE RESTRICT` pull rollback hazard** — `ReviewDao.kt:30,45,78` uses `REPLACE` (`DELETE` + `INSERT` in SQLite). If a pulled `review_request` has local `attachments`, or a pulled `diagnosis` has local `treatments`, SQLite will reject the `DELETE` due to `ON DELETE RESTRICT` FK constraints, aborting the entire pull transaction.
2. **Silent drop of pulled expert records while advancing `lastServerPullAtEpochMs`** — `OfflineFirstSyncRepository.kt:299-329` skips any pulled `diagnosis`, `expertReview`, or `reviewRequest` if its `farmId` or `visitId` is not yet locally present, yet **still updates `lastServerPullAtEpochMs = response.serverTimeEpochMs`**.
3. **Orphaned `sync_queue` entry on pre-upload photo deletion** — `OfflineFirstVisitRepository.kt:386-435` marks `visit_photos.is_active = false` and deletes local files, but never cancels/removes the queued `UPLOAD_VISIT_PHOTO` row in `sync_queue`.
4. **Missing `sync_queue` entries on cascading entity updates** —
   - `OfflineFirstSpatialRepository.kt:145` updates `farms` (`syncStatus = PENDING_UPLOAD`, `boundaryGeoJson`, `farmAreaHectares`, optional lat/lon) without enqueueing `UPDATE_FARM`.
   - `OfflineFirstReviewRepository.kt:121` updates `visits` (`expertReviewStatus = PENDING_SYNC`, `syncStatus = PENDING_UPLOAD`) without enqueueing `UPDATE_VISIT`.
5. **Draft `VISIT` (`LOCAL_ONLY`) transitions straight to `UPDATE_VISIT` on first upload** — `OfflineFirstVisitRepository.kt:94-103,166-195` inserts a `sync_queue` row with `syncStatus = LOCAL_ONLY` when `markReadyForExpert == false`. Editing later with `markReadyForExpert == true` queues a *new* `UPDATE_VISIT` row without ever sending `CREATE_VISIT`.
6. **Multiple `farm_boundaries.is_current = true` rows** — `OfflineFirstSpatialRepository.kt:102` always inserts `isCurrent = true` without flipping prior boundaries for that farm to `false`.
7. **Stale `UPLOADING` queue items have no recovery path** — `AuditAndSyncDao.kt:75-82` only polls `PENDING_UPLOAD` and `FAILED`.
8. **`affected_areas.visit_id` has no SQLite foreign key** — `SpatialEntities.kt:55-64` and `DatabaseMigrations.kt` define FK only to `farms`, not `visits`.

---

## 3. Detailed Discovery by Area (13 Required Inspection Areas)

### 3.1 Actual Room Entities and Relationships

- **Source Files:**
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/local/AppDatabase.kt`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/local/DatabaseMigrations.kt`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/local/converter/RoomTypeConverters.kt`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/local/entity/{FarmEntity,DeviceEntity,AuditLogEntity,SyncQueueEntity,SpatialEntities,VisitEntities,ReviewEntities,TreatmentEntities}.kt`
- **Status:** `IMPLEMENTED` (schema v5 in code); `MISSING` (committed Room exported schema `5.json` not present in repo).
- **Verified Facts — 16 Entities Registered in `AppDatabase` (`version = 5`, `exportSchema = true`):**

| # | Table | PK | Foreign Keys (`ON UPDATE NO ACTION ON DELETE RESTRICT`) | Nullable Links / Notable Schema Details | Sync Direction |
| --- | --- | --- | --- | --- | --- |
| 1 | `farms` | `farm_id` | None (root) | `short_code`, `latitude/longitude`, `boundary_geojson`, `planting_date`, `diagnosis_summary_status` | Push (`FARM`) |
| 2 | `devices` | `installation_id` | None | `operator_name`, `operator_role`, `device_manufacturer`, `device_model`, `android_sdk_int` | **Local only** (never queued) |
| 3 | `audit_log` | `audit_id` | None | `entity_type`, `entity_id` (inconsistently stores `farmId` across most repos, `item.entityId` on `SYNC_CONFLICT`), `details_json` | **Local only** (never queued) |
| 4 | `sync_queue` | `queue_id` | None | `entity_type`, `entity_id`, `operation`, `payload_json`, `sync_status`, `retry_count`, `last_error` | Local engine |
| 5 | `farm_boundaries` | `boundary_id` | `farm_id → farms` | `geometry_type`, `geometry_geojson`, `centroid_lat/lon`, `computed_area_hectares`, `is_current` | Push (`FARM_BOUNDARY`) |
| 6 | `affected_areas` | `area_id` | `farm_id → farms` (**NO FK on `visit_id`**) | `visit_id` (nullable, indexed only), `area_type`, `geometry_geojson`, `centroid_lat/lon`, `drawing_quality` | Push (`AFFECTED_AREA`) |
| 7 | `visits` | `visit_id` | `farm_id → farms` | `growth_stage`, `symptom_status`, `symptom_severity`, `first_symptom_observed_at`, `expert_review_status` | Push (`VISIT`) |
| 8 | `visit_symptoms` | `symptom_id` | `farm_id → farms`, `visit_id → visits` | `category`, `description`, `affected_part`, `notes` | Push (`VISIT_SYMPTOM`) |
| 9 | `visit_photos` | `photo_id` | `farm_id → farms`, `visit_id → visits` | `slot_type`, `local_file_path`, `compressed_file_path`, `file_size_bytes`, `sha256_checksum`, `remote_file_ref`, `is_active` | Media upload (`VISIT_PHOTO`) |
| 10 | `diagnoses` | `diagnosis_id` | `farm_id → farms`, `visit_id → visits` | `diagnosis_status`, `disease_or_stress_name`, `condition_category`, `expert_examined_at`, `diagnosis_confirmed_at`, `diagnosis_method`, `confidence_level` | Pull only (`upsertFromServerSync`) |
| 11 | `expert_reviews` | `review_id` | `farm_id → farms`, `visit_id → visits` | `workflow_status`, `expert_name`, `reviewed_at`, `summary_notes` | Pull only (`upsertFromServerSync`) |
| 12 | `review_requests` | `request_id` | `farm_id → farms`, `visit_id → visits` | `request_number`, `requested_at`, `requested_details`, `status`, `rep_response_text`, `responded_at`, `responded_by` | Pull + Push response (`REVIEW_REQUEST_RESPONSE`) |
| 13 | `attachments` | `attachment_id` | `farm_id → farms`, `visit_id → visits`, `request_id → review_requests` | `request_id` (nullable in schema despite FK), `mime_type`, `file_size_bytes`, `sha256_checksum`, `remote_file_ref` | Media upload (`ATTACHMENT`) |
| 14 | `treatments` | `treatment_id` | `farm_id → farms`, `visit_id → visits`, `diagnosis_id → diagnoses` | `visit_id` & `diagnosis_id` nullable; `treatment_type`, `status`, `source`, `dosage`, `water_volume_liters`, `cost_sdg`, `planned_at`, `applied_at` | Push (`TREATMENT`) |
| 15 | `treatment_followups` | `followup_id` | `farm_id → farms`, `treatment_id → treatments` | `followed_up_at`, `outcome`, `symptom_status_after`, `symptom_severity_after`, `observations`, `next_followup_due_at` | Push (`TREATMENT_FOLLOWUP`) |
| 16 | `followup_photos` | `photo_id` | `farm_id → farms`, `treatment_id → treatments`, `followup_id → treatment_followups` | `local_file_path`, `compressed_file_path`, `file_size_bytes`, `sha256_checksum`, `remote_file_ref` | Media upload (`FOLLOWUP_PHOTO`) |

- **Verified Facts — Migrations & `RoomTypeConverters`:**
  - `DatabaseMigrations.kt` defines `MIGRATION_1_2`, `MIGRATION_2_3`, `MIGRATION_3_4`, `MIGRATION_4_5`. Table names and FK definitions in migrations match the `@Entity` annotations for all 12 migrated tables.
  - Zero calls to `fallbackToDestructiveMigration()` exist in `AppDatabase.kt`.
  - `RoomTypeConverters.kt` persists all 22 enums as `.name` strings (`String?`), returning `null` silently on unknown strings via `runCatching { Enum.valueOf(it) }.getOrNull()`.
  - `Room` schema JSON export (`android/app/schemas/.../5.json`) is configured in `android/app/build.gradle.kts:55` (`arg("room.schemaLocation", "$projectDir/schemas")`), **not** yet generated/committed.
- **Backend Implications:**
  - Mirror all domain tables in PostgreSQL + PostGIS (`geometry(Geometry, 4326)` for spatial columns).
  - Preserve `ON DELETE RESTRICT` semantics (never hard-delete parent farms/visits/requests/diagnoses/treatments).
  - Decide whether `affected_areas.visit_id` should have a real FK in PostgreSQL (recommended: nullable FK with `ON DELETE RESTRICT`).
  - Provide backend tables for server-side concerns missing in Room: `users`, `device_registrations`, `sync_idempotency_keys`, `sync_conflicts`, `media_objects`, and server-side `audit_log`.
- **Proposed Resolution:** Create backend SQL schema independently from Room v5 entities + joint contract review; commit Android `5.json` after first green CI build to verify column parity.
- **Android Changes Required:** `YES` (fix `OnConflictStrategy.REPLACE` on `ReviewRequestDao` / `DiagnosisDao` to use non-destructive upsert or `UPDATE`, and optionally add FK on `affected_areas.visit_id` in a future schema bump).

---

### 3.2 Repository Interfaces and Implementations

- **Source Files:**
  - Domain interfaces: `android/app/src/main/java/sd/potato/ews/fieldapp/domain/repository/{Farm,Spatial,Visit,Review,Treatment,Sync}Repository.kt`
  - Implementations: `android/app/src/main/java/sd/potato/ews/fieldapp/data/repository/OfflineFirst{Farm,Spatial,Visit,Review,Treatment}Repository.kt`, `android/app/src/main/java/sd/potato/ews/fieldapp/data/sync/OfflineFirstSyncRepository.kt`
- **Status:** `IMPLEMENTED` (with notable queue-consistency defects noted below).
- **Verified Facts:**
  - All writes run inside `database.withTransaction { ... }` and atomically write domain row + `audit_log` row + `sync_queue` row — **except** for the gaps below:
    1. `OfflineFirstFarmRepository.kt:178` upserts `devices` locally (`syncStatus = LOCAL_ONLY`) with **no** `sync_queue` entry.
    2. `OfflineFirstSpatialRepository.kt:102` sets `isCurrent = true` on new boundaries without setting previous boundaries to `false`, and line `145` updates `farms` without enqueueing `UPDATE_FARM`.
    3. `OfflineFirstVisitRepository.kt:94-103,166-195` writes `sync_queue.syncStatus = LOCAL_ONLY` for draft visits (`markReadyForExpert == false`). Later editing with `markReadyForExpert == true` inserts a new `UPDATE_VISIT` queue item while the original `CREATE_VISIT` stays `LOCAL_ONLY` forever.
    4. `OfflineFirstVisitRepository.kt:386-435` (`deleteLocalPhotoBeforeUpload`) deletes files and sets `isActive = false`, without removing/cancelling the pending `UPLOAD_VISIT_PHOTO` row in `sync_queue`.
    5. `OfflineFirstReviewRepository.kt:121` updates `visits.expertReviewStatus = PENDING_SYNC` and `syncStatus = PENDING_UPLOAD` without enqueueing `UPDATE_VISIT`.
    6. `OfflineFirstFarmRepository.kt:57` / `FarmEntityMapper.kt:57`: verified commit `30dac24` fix maps `locationCapturedAtEpochMs = locationCapturedAt` cleanly.
  - `DiagnosisDao` and `ExpertReviewDao` expose read-only flows to repositories/UI; mutations occur solely via `OfflineFirstSyncRepository` calling `upsertFromServerSync()`.
  - `audit_log.entity_id` stores `farmId` for `FARM_BOUNDARY`, `AFFECTED_AREA`, `VISIT`, `VISIT_SYMPTOM`, `VISIT_PHOTO`, `REVIEW_REQUEST`, `ATTACHMENT`, `TREATMENT`, `TREATMENT_FOLLOWUP`, `FOLLOWUP_PHOTO`, but stores `item.entityId` for `SYNC_CONFLICT` (`OfflineFirstSyncRepository.kt:228`).
- **Backend Implications:**
  - Backend **must** accept `UPDATE_VISIT` (and `UPDATE_FARM` / `UPDATE_TREATMENT`) even if no prior `CREATE_*` was received, OR Android must fix draft queueing.
  - Backend **must** NOT rely on `FARM_BOUNDARY` alone to update `farms.boundary_geojson` / `farms.farm_area_hectares`, nor wait for `UPDATE_VISIT` when `SUBMIT_REVIEW_REQUEST_RESPONSE` arrives — unless Android adds those missing queue entries.
  - Backend must derive `is_current` boundary deterministically (e.g., latest `created_at` or explicit server flag) rather than trusting `isCurrent = true` on every row.
  - Backend should expect `devices` to be absent from `/sync/push` until a device registration endpoint exists.
- **Proposed Resolution:** Document explicit server-side upsert/projection rules in Backend Phase B1 and track Android bugfixes separately.
- **Android Changes Required:** `YES` (recommended for boundary `is_current`, missing `UPDATE_FARM`/`UPDATE_VISIT` queue entries, draft `CREATE_VISIT` queueing, and photo-delete queue cancellation).

---

### 3.3 API DTOs and Serialization

- **Source Files:**
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/remote/SyncApiClient.kt:15-93`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/mapper/{Farm,Spatial,Visit,Review,Treatment}EntityMapper.kt`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/core/di/AppContainer.kt:29-32`
- **Status:** `IMPLEMENTED`.
- **Verified Facts:**
  - Serializer: `kotlinx.serialization.json.Json` with `encodeDefaults = true` and `ignoreUnknownKeys = true`.
  - **Transport Envelope DTOs (`SyncApiClient.kt`):**
    - `SyncPushEnvelope`: `{ queueId: String, entityType: String, entityId: String, operation: String, installationId: String, payloadJson: String, sentAtEpochMs: Long }`.
    - `SyncPushResponseDto`: `{ accepted: Boolean = true, remoteRef: String? = null, message: String? = null }`.
    - `ServerPullResponseDto`: `{ serverTimeEpochMs: Long, diagnoses: List<ServerDiagnosisDto>, expertReviews: List<ServerExpertReviewDto>, reviewRequests: List<ServerReviewRequestDto> }`.
    - **Missing from `SyncPushEnvelope`:** `schemaVersion`, `clientAppVersion`, `entityUpdatedAtEpochMs`, `expectedVersion`/`etag`, `userId`, and `operationId` (reuses `queueId`).
  - **Verified Response Validation Defect (`SyncApiClient.kt:165-172, 234-241`):**
    - `parsed?.accepted` is **never inspected**.
    - If HTTP status is `200..299`, an empty body, malformed JSON, or `{"accepted": false, "message": "rejected"}` is all treated as `SyncHttpOutcome.Success(remoteRef = parsed?.remoteRef)`.
  - **Verified `Server*Dto` Defaults (`SyncApiClient.kt:33-86`):**
    - `ServerDiagnosisDto`: `diseaseOrStressName = null`, `conditionCategory = "UNKNOWN"`, `diagnosisMethod = "UNKNOWN"`, `confidenceLevel = "UNKNOWN"`, `installationId = "server"`, `createdBy = "expert"`, `updatedBy = "expert"`.
    - `ServerExpertReviewDto`: `expertName = null`, `summaryNotes = null`, `installationId = "server"`, `createdBy = "expert"`, `updatedBy = "expert"`.
    - `ServerReviewRequestDto`: `expertName = null`, `repResponseText = null`, `respondedAtEpochMs = null`, `respondedBy = null`, `installationId = "server"`, `createdBy = "expert"`, `updatedBy = "expert"`.
  - **Verified `*SyncPayload` serialization:** All timestamps are Unix epoch milliseconds (`Long`); all enums are serialized as uppercase `.name` strings (`String` / `String?`); nullable optional fields serialize as JSON `null` because `encodeDefaults = true`.
- **Backend Implications:**
  - Always return `application/json` with `{ "accepted": true, "remoteRef": "...", "message": "..." }` on `2xx`, and **always use non-2xx HTTP status codes** (`400`, `401`, `403`, `404`, `409`, `422`, `5xx`) for rejections — never return `200` with `accepted: false`.
  - Treat `payloadJson` as a JSON string to be parsed and validated against per-`entityType` strict schemas (do not assume nested JSON object).
  - Add versioning (`schemaVersion` / contract version header or path) before evolving payload shapes.
- **Proposed Resolution:** Keep `2xx` = accepted strictly on the backend in B1; jointly fix Android to validate `accepted == true` and require valid JSON body (plus add `schemaVersion`).
- **Android Changes Required:** `YES` (validate `parsed != null && parsed.accepted` on `2xx` in `HttpSyncApiClient`).

---

### 3.4 Actual Operation Names and Payload Structures

- **Source Files:** `android/app/src/main/java/sd/potato/ews/fieldapp/data/repository/OfflineFirst*.kt`, `android/app/src/main/java/sd/potato/ews/fieldapp/data/mapper/*EntityMapper.kt`, `android/docs/API_CONTRACT.md:21-25`
- **Status:** `IMPLEMENTED` (mismatch with `android/docs/API_CONTRACT.md`).
- **Verified Facts — Complete Emitted `entityType` × `operation` Matrix:**

| `entityType` | Emitted `operation` | `entityId` Value | Transport Endpoint | Payload Class (inside `payloadJson` String) |
| --- | --- | --- | --- | --- |
| `FARM` | `CREATE_FARM`, `UPDATE_FARM` | `farmId` (UUID v7) | `POST /api/v1/field/sync/push` | `FarmSyncPayload` (30 fields) |
| `FARM_BOUNDARY` | `CREATE_FARM_BOUNDARY` | `boundaryId` (UUID v7) | `POST /api/v1/field/sync/push` | `FarmBoundarySyncPayload` (17 fields) |
| `AFFECTED_AREA` | `CREATE_AFFECTED_AREA` | `areaId` (UUID v7) | `POST /api/v1/field/sync/push` | `AffectedAreaSyncPayload` (18 fields) |
| `VISIT` | `CREATE_VISIT`, `UPDATE_VISIT` | `visitId` (UUID v7) | `POST /api/v1/field/sync/push` | `VisitSyncPayload` (20 fields) |
| `VISIT_SYMPTOM` | `CREATE_VISIT_SYMPTOM` | `symptomId` (UUID v7) | `POST /api/v1/field/sync/push` | `VisitSymptomSyncPayload` (12 fields) |
| `REVIEW_REQUEST_RESPONSE` | `SUBMIT_REVIEW_REQUEST_RESPONSE` | `requestId` (UUID) | `POST /api/v1/field/sync/push` | `ReviewRequestResponseSyncPayload` (11 fields) |
| `TREATMENT` | `CREATE_TREATMENT`, `UPDATE_TREATMENT` | `treatmentId` (UUID v7) | `POST /api/v1/field/sync/push` | `TreatmentSyncPayload` (25 fields) |
| `TREATMENT_FOLLOWUP` | `CREATE_TREATMENT_FOLLOWUP` | `followUpId` (UUID v7) | `POST /api/v1/field/sync/push` | `TreatmentFollowUpSyncPayload` (16 fields) |
| `VISIT_PHOTO` | `UPLOAD_VISIT_PHOTO` | `photoId` (UUID v7) | `POST /api/v1/field/media/upload` | **IGNORED** (stored as `VisitPhotoSyncPayload`, 20 fields, never sent!) |
| `ATTACHMENT` | `UPLOAD_REQUEST_ATTACHMENT` | `attachmentId` (UUID v7) | `POST /api/v1/field/media/upload` | **IGNORED** (stored as `AttachmentSyncPayload`, 17 fields, never sent!) |
| `FOLLOWUP_PHOTO` | `UPLOAD_FOLLOWUP_PHOTO` | `photoId` (UUID v7) | `POST /api/v1/field/media/upload` | **IGNORED** (stored as `FollowUpPhotoSyncPayload`, 16 fields, never sent!) |

- **Documentation Discrepancy Verified:**
  - `android/docs/API_CONTRACT.md:21` lists `REVIEW_REQUEST` as a push `entityType`, but **no repository ever emits `entityType = "REVIEW_REQUEST"`** (only `REVIEW_REQUEST_RESPONSE` is emitted).
  - `android/docs/API_CONTRACT.md:23` lists `"operation": "CREATE | UPDATE | RESPOND"`, which matches **zero** emitted strings.
  - `ci-reports/phase-1-backend-handoff.md` correctly lists the 14 emitted operation strings (matching source code).
- **Double/Triple Serialization Verified:**
  - `SyncPushEnvelope.payloadJson` is a JSON-encoded string (double-serialized JSON).
  - Inside `FarmSyncPayload.boundaryGeoJson`, `FarmBoundarySyncPayload.geometryGeoJson`, and `AffectedAreaSyncPayload.geometryGeoJson`, GeoJSON is *also* a JSON-encoded string (**triple-serialized** inside `SyncPushEnvelope`).
- **Complete Payload Field Check (`*EntityMapper.kt`):**
  - `FarmSyncPayload`: `farmId`, `shortCode`, `farmNameOrCode`, `farmerNameOrIdentifier`, `state`, `locality`, `areaName`, `latitude`, `longitude`, `gpsAccuracyMeters`, `locationQuality`, `locationCapturedAtEpochMs`, `registeredAtEpochMs`, `registeredByName`, `farmAreaHectares`, `boundaryGeoJson`, `boundarySource`, `boundaryQuality`, `plantingDateEpochMs`, `plantingDatePrecision`, `plantingDateSource`, `cropType`, `potatoVariety`, `notes`, `diagnosisSummaryStatus`, `installationId`, `createdAtEpochMs`, `updatedAtEpochMs`, `createdBy`, `updatedBy`.
  - `FarmBoundarySyncPayload`: `boundaryId`, `farmId`, `label`, `geometryType`, `geometryGeoJson`, `centroidLat`, `centroidLon`, `computedAreaHectares`, `source`, `quality`, `notes`, `isCurrent`, `installationId`, `createdAtEpochMs`, `updatedAtEpochMs`, `createdBy`, `updatedBy`.
  - `AffectedAreaSyncPayload`: `areaId`, `farmId`, `visitId`, `areaType`, `geometryType`, `geometryGeoJson`, `centroidLat`, `centroidLon`, `computedAreaHectares`, `drawingQuality`, `description`, `notes`, `recordedAtEpochMs`, `installationId`, `createdAtEpochMs`, `updatedAtEpochMs`, `createdBy`, `updatedBy`.
  - `VisitSyncPayload`: `visitId`, `farmId`, `visitedAtEpochMs`, `recordedByName`, `latitude`, `longitude`, `gpsAccuracyMeters`, `locationQuality`, `locationCapturedAtEpochMs`, `growthStage`, `symptomStatus`, `symptomSeverity`, `firstSymptomObservedAtEpochMs`, `notes`, `expertReviewStatus`, `installationId`, `createdAtEpochMs`, `updatedAtEpochMs`, `createdBy`, `updatedBy`. 
  - `VisitSymptomSyncPayload`: `symptomId`, `farmId`, `visitId`, `category`, `description`, `affectedPart`, `notes`, `installationId`, `createdAtEpochMs`, `updatedAtEpochMs`, `createdBy`, `updatedBy`.
  - `VisitPhotoSyncPayload`: `photoId`, `farmId`, `visitId`, `slotType`, `fileSizeBytes`, `sha256Checksum`, `capturedAtEpochMs`, `latitude`, `longitude`, `gpsAccuracyMeters`, `notes`, `capturedBy`, `uploadStatus`, `remoteFileRef`, `isActive`, `installationId`, `createdAtEpochMs`, `updatedAtEpochMs`, `createdBy`, `updatedBy`.
  - `ReviewRequestResponseSyncPayload`: `requestId`, `requestNumber`, `farmId`, `visitId`, `status`, `repResponseText`, `respondedAtEpochMs`, `respondedBy`, `installationId`, `updatedAtEpochMs`, `updatedBy`.
  - `AttachmentSyncPayload`: `attachmentId`, `farmId`, `visitId`, `requestId`, `fileSizeBytes`, `sha256Checksum`, `mimeType`, `notes`, `capturedAtEpochMs`, `capturedBy`, `uploadStatus`, `remoteFileRef`, `installationId`, `createdAtEpochMs`, `updatedAtEpochMs`, `createdBy`, `updatedBy`.
  - `TreatmentSyncPayload`: `treatmentId`, `farmId`, `visitId`, `diagnosisId`, `treatmentType`, `status`, `source`, `productName`, `activeIngredient`, `dosage`, `dosageUnit`, `applicationMethod`, `waterVolumeLiters`, `targetAreaDescription`, `appliedByName`, `costSdg`, `weatherCondition`, `plannedAtEpochMs`, `appliedAtEpochMs`, `notes`, `installationId`, `createdAtEpochMs`, `updatedAtEpochMs`, `createdBy`, `updatedBy`.
  - `TreatmentFollowUpSyncPayload`: `followUpId`, `farmId`, `treatmentId`, `followedUpAtEpochMs`, `outcome`, `symptomStatusAfter`, `symptomSeverityAfter`, `observations`, `sideEffectsObserved`, `nextFollowUpDueAtEpochMs`, `recordedByName`, `installationId`, `createdAtEpochMs`, `updatedAtEpochMs`, `createdBy`, `updatedBy`.
  - `FollowUpPhotoSyncPayload`: `photoId`, `farmId`, `treatmentId`, `followUpId`, `fileSizeBytes`, `sha256Checksum`, `notes`, `capturedAtEpochMs`, `capturedBy`, `uploadStatus`, `remoteFileRef`, `installationId`, `createdAtEpochMs`, `updatedAtEpochMs`, `createdBy`, `updatedBy`.
- **Backend Implications:**
  - Canonical backend router must dispatch strictly on the actual emitted `(entityType, operation)` pairs — never the simplified `API_CONTRACT.md` examples.
  - Validate `diagnosisSummaryStatus` in `FarmSyncPayload` is ignored/non-authoritative when sent by `FIELD_REPRESENTATIVE` (must remain server-controlled).
  - Note `localFilePath` and `compressedFilePath` are properly excluded from all media `*SyncPayload` classes (good privacy/decoupling).
- **Proposed Resolution:** Freeze the canonical v1 `(entityType, operation)` table in Backend OpenAPI spec and update `android/docs/API_CONTRACT.md` in a separate Android PR.
- **Android Changes Required:** `OPTIONAL / JOINT` (docs update mandatory in Android repo; wire format simplification to JSON object optional for v2).

---

### 3.5 Sync Queue Behavior

- **Source Files:**
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/local/entity/SyncQueueEntity.kt`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/local/dao/AuditAndSyncDao.kt:44-127`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/sync/OfflineFirstSyncRepository.kt:112-355`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/sync/SyncWorker.kt`
- **Status:** `IMPLEMENTED` (with ordering, recovery, and batch-size limitations).
- **Verified Facts:**
  - Actionable query: `SELECT * FROM sync_queue WHERE sync_status IN ('PENDING_UPLOAD', 'FAILED') ORDER BY created_at ASC LIMIT 50`.
  - No dependency-aware halting: if `CREATE_FARM` fails (e.g., `500` or `409`), the loop continues to send child `CREATE_VISIT`, `CREATE_FARM_BOUNDARY`, `CREATE_VISIT_SYMPTOM`, etc., in the same run.
  - Queue items marked `LOCAL_ONLY` (draft visits) are counted by `observePendingCount()` (`AuditAndSyncDao.kt:69`), **not** picked up by `getActionableItemsOnce()`.
  - No recovery for items stuck in `UPLOADING` after app crash/OS kill.
  - No single-run mutex/lock inside `OfflineFirstSyncRepository.runSyncOnce()` (relies on WorkManager `ExistingWorkPolicy.KEEP` for background runs; manual sync button could race with background worker).
  - WorkManager scheduling (`SyncWorker.kt`): periodic every `6 HOURS` (backoff `15 MINUTES` exponential), immediate one-time (backoff `1 MINUTE` exponential), requires `NetworkType.CONNECTED`. `SyncWorker.doWork()` returns `Result.retry()` if `report.failedCount > 0 && runAttemptCount < 3` (or exception with `runAttemptCount < 5`).
  - `lastSyncAtEpochMs` is always updated at end of `runSyncOnce()` even when pushes or pull failed (`OfflineFirstSyncRepository.kt:326`).
  - `CONFLICT` writes an `audit_log` entry with `action = "SYNC_CONFLICT"` and `detailsJson = {"queueId": "...", "error": "..."}`; never auto-retried.
  - `queue_id` uniqueness is enforced by PK, and each edit creates a **new** `queue_id` (no coalescing/deduplication of multiple pending updates to the same entity).
- **Backend Implications:**
  - Backend **must** handle out-of-order/orphan child arrivals gracefully (return `409` or `422` retryable-later vs. permanent — see `UNRESOLVED_API_DECISIONS.md` D-06; returning `400`/`422` would permanently exhaust retries in Android!).
  - Backend **must** expect concurrent duplicate pushes of the same `queueId` (manual + periodic race) and enforce atomic idempotency (`INSERT ... ON CONFLICT (idempotency_key)` / DB unique constraint + transaction).
  - Backend **must** handle rapid sequential `UPDATE_FARM` / `UPDATE_VISIT` / `UPDATE_TREATMENT` messages with distinct `queueId`s using entity `updatedAtEpochMs` / version checks.
- **Proposed Resolution:** Atomic server-side idempotency store + explicit parent-missing status policy + Android improvements for `UPLOADING` recovery, mutex, and queue dependency handling.
- **Android Changes Required:** `YES` (stale `UPLOADING` recovery, mutex/single-flight sync, parent-dependency handling, `LOCAL_ONLY` count clarity).

---

### 3.6 Idempotency Identifiers and Retry Behavior

- **Source Files:**
  - `android/app/src/main/java/sd/potato/ews/fieldapp/domain/model/SyncModels.kt:42-93`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/remote/SyncApiClient.kt:146-148,215-223`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/local/dao/AuditAndSyncDao.kt:105-127`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/sync/OfflineFirstSyncRepository.kt:112-283`
- **Status:** `IMPLEMENTED` client-side; `MISSING` server-side contract specification.
- **Verified Facts:**
  - `Idempotency-Key` HTTP header equals `envelope.queueId` (UUID v7 generated client-side when the mutation is queued).
  - On `RetryableError` (`408`, `429`, `>= 500`, or network exception): `retry_count` increments by 1; `queueId` is preserved.
  - On `PermanentError` (any other `4xx` except `409`, e.g., `400`, `401`, `403`, `404`, `422`): `retry_count` is immediately jumped to `MAX_AUTO_RETRIES` (`5`), halting auto-retry.
  - **Subtle Auth Consequence:** HTTP `401 Unauthorized` and `403 Forbidden` are classified as `PermanentError`! When JWT auth is introduced later, an expired token returning `401` will permanently exhaust retries on up to 50 queued items unless Android handles token refresh / `401` separately.
  - `SyncPolicy.computeBackoffMinutes(retryCount)` computes `(1L shl retryCount.coerceIn(0,6)).coerceAtMost(60L)`, **but `OfflineFirstSyncRepository` never enforces `nextRetryAt`** — every `runSyncOnce()` immediately retries all `FAILED` rows with `retryCount < 5` regardless of elapsed time.
  - Manual retry (`resetItemForManualRetry` / `resetAllFailedForRetry`) sets `sync_status = 'PENDING_UPLOAD'`, `retry_count = 0`, `last_error = NULL`, **keeping the exact same `queueId`**.
- **Backend Implications:**
  - Same `Idempotency-Key` + same payload hash → replay original stored outcome (`200/201` with original `remoteRef`) without duplicating mutations.
  - Same `Idempotency-Key` + **different** payload hash → return `409 Conflict` (tampered/mismatched reuse).
  - Must decide retention TTL for idempotency keys (field devices offline for weeks/months can retry old `queueId`s manually).
  - Do **not** cache permanent `401`/`403`/`5xx` failures as terminal idempotency keys — otherwise fixing auth or server bugs will never unblock retries with the same `queueId`.
- **Proposed Resolution:** See `UNRESOLVED_API_DECISIONS.md` D-04 and D-05.
- **Android Changes Required:** `YES` (special-case `401` token refresh before marking `PermanentError`; enforce `computeBackoffMinutes` per queue item).

---

### 3.7 Media Upload Implementation and Metadata

- **Source Files:**
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/sync/OfflineFirstSyncRepository.kt:357-460`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/remote/SyncApiClient.kt:184-249`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/core/media/PhotoStorageManager.kt`
  - `android/docs/API_CONTRACT.md:45-58`
- **Status:** `IMPLEMENTED` binary transport; **`MISSING` metadata transport**.
- **Verified Facts:**
  - Endpoint: `POST /api/v1/field/media/upload`
  - Request body: raw binary bytes (NOT `multipart/form-data`). Uses `conn.setFixedLengthStreamingMode(file.length())` and 16 KB buffer stream copy; read timeout `60_000 ms`, connect timeout `15_000 ms`.
  - Preferred file: `compressedFilePath` (resized `maxDimensionPx = 1600`, JPEG quality `78`) if it exists and length > 0; otherwise falls back to original `localFilePath`.
  - **EXIF Stripping:** `PhotoStorageManager.decodeOrientedBitmap()` rotates pixels into orientation and writes fresh JPEG via `Bitmap.compress`, which **strips all EXIF metadata** (GPS coordinates, camera model, capture timestamp).
  - **Headers Actually Sent:**
    - `Content-Type`: `"image/jpeg"` for `VISIT_PHOTO` and `FOLLOWUP_PHOTO`; `attachment.mimeType` for `ATTACHMENT`.
    - `Accept: application/json`
    - `Idempotency-Key: <queueId>`
    - `X-Installation-Id: <installationId>`
    - `X-Entity-Type: VISIT_PHOTO | ATTACHMENT | FOLLOWUP_PHOTO`
    - `X-Entity-Id: <photoId | attachmentId>`
    - `X-Content-SHA256: <hex sha256 of uploaded bytes (compressed if used, else original)>`
    - `X-Original-SHA256: <hex sha256 of original full-res file>` *(undocumented in `android/docs/API_CONTRACT.md`)*
  - **Critical Metadata Gap:** Even though `VisitPhotoSyncPayload`, `AttachmentSyncPayload`, and `FollowUpPhotoSyncPayload` are serialized into `sync_queue.payload_json`, **`processQueueItem()` never sends them to the server**. The backend receives **zero** relational or scientific metadata (`farmId`, `visitId`, `treatmentId`, `followUpId`, `requestId`, `slotType`, `capturedAtEpochMs`, `latitude`, `longitude`, `gpsAccuracyMeters`, `notes`, `capturedBy`, `originalFileSizeBytes`, `isActive`, `createdAtEpochMs`, `updatedAtEpochMs`).
  - **Original Retention:** Local original photos are never deleted automatically after upload.
  - **No Server File Size/MIME Guard Observed in Client:** `ATTACHMENT` uses whatever `mimeType` is saved on `AttachmentEntity`. No max file-size validation exists before streaming.
  - **Download Path:** There is **no** media download endpoint in `SyncApiClient`.
- **Backend Implications:**
  - Without a metadata push or two-step upload, the backend **cannot** link uploaded binary blobs to `farmId`, `visitId`, `slotType`, `requestId`, `treatmentId`, or `followUpId` — making media unusable for Expert Review and Admin Dashboard!
  - Backend **must** verify `SHA-256(received_body) == X-Content-SHA256`, and store `X-Original-SHA256` separately (do **not** reject when compressed bytes ≠ original `fileSizeBytes` or `X-Original-SHA256`).
- **Proposed Resolution:** Add either (a) paired JSON metadata push on `/api/v1/field/sync/push` before/after binary upload, or (b) multipart upload / presigned object-storage flow (`initiate → PUT blob → complete with metadata`). See `UNRESOLVED_API_DECISIONS.md` D-02.
- **Android Changes Required:** `YES` (mandatory — backend cannot infer `farmId`/`visitId`/`slotType`/`requestId`/`followUpId` from headers alone).

---

### 3.8 Pull Synchronization Implementation

- **Source Files:**
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/remote/SyncApiClient.kt:88-93, 252-279`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/sync/OfflineFirstSyncRepository.kt:286-330, 542-601`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/local/dao/ReviewDao.kt:30-31, 45-46, 78-79`
- **Status:** `IMPLEMENTED` minimal single-shot pull; `MISSING` pagination/cursor/error-safe ingestion.
- **Verified Facts:**
  - Endpoint: `GET /api/v1/field/reviews/pull?installationId=<uuid-v4>&since=<epochMsOptional>`
  - Headers: `Accept: application/json`, `X-Installation-Id: <installationId>`.
  - Only pulls `diagnoses`, `expertReviews`, and `reviewRequests`. Does **not** pull `farms`, `visits`, `treatments`, `farm_boundaries`, `affected_areas`, server-authored `attachments`, or `visit_photos` remote refs (single-device assumption).
  - No `cursor`, `limit`, `page`, or `hasMore` parameters or loop.
  - `since` uses `lastServerPullAtEpochMs` set to `response.serverTimeEpochMs` from the previous response.
    - **Boundary/Skew Hazard:** If the server writes a row with `updated_at == serverTimeEpochMs` (or in an uncommitted transaction committed after `NOW()` is read), `WHERE updated_at > :since` will **permanently skip** it.
  - **Silent Drop Hazard:** Before inserting each DTO, Android checks `farmDao.getFarmByIdOnce(dto.farmId) != null && visitDao.getVisitByIdOnce(dto.visitId) != null`. Missing parents silently drop the record, **yet `lastServerPullAtEpochMs` still advances**!
  - **FK Crash Hazard:** `upsertFromServerSync` uses `@Insert(onConflict = OnConflictStrategy.REPLACE)`. Updating an existing `review_request` that has local `attachments` or an existing `diagnosis` that has local `treatments` triggers SQLite `ON DELETE RESTRICT` failure, rolling back the entire pull transaction (though `pullTime` is only set inside `onSuccess`, so cursor does not advance — instead pull fails repeatedly forever!).
  - **Silent Enum Coercion:** `parseEnum(raw, fallback)` silently converts unknown server enum strings to `UNEXAMINED`, `UNKNOWN`, `PENDING_EXPERT_REVIEW`, or `OPEN_AWAITING_REP`.
  - **Overwrite Risk:** If a Field Rep has a local unsynced `review_request` response (`RESPONDED_PENDING_SYNC`), pulling the server copy of the same `request_id` overwrites it silently.
- **Backend Implications:**
  - Implement server pull with a stable `(updated_at, id)` composite keyset cursor (or monotonic `change_seq`), keeping backward compatibility with `?since=` if needed during transition.
  - Keep `>=` (inclusive) filtering or subtract safety overlap window on `?since=` until Android adopts opaque cursors.
  - Add server-side `sync_status`/revision tracking and never emit enum values outside the shared contract without versioning.
  - Clarify whether `installationId` scopes which farms' reviews are returned (dangerous if a Field Rep gets a replacement phone — new `installationId` would see zero reviews!).
- **Proposed Resolution:** See `UNRESOLVED_API_DECISIONS.md` D-03 and D-08.
- **Android Changes Required:** `YES` (pagination loop, opaque cursor persistence, replace `OnConflictStrategy.REPLACE` with true upsert/UPDATE, preserve unsynced local `RESPONDED_PENDING_SYNC` state, stop advancing cursor past dropped orphan records).

---

### 3.9 Authentication Assumptions and Missing Functionality

- **Source Files:**
  - `android/app/src/main/java/sd/potato/ews/fieldapp/core/datastore/AppPreferencesDataStore.kt`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/remote/SyncApiClient.kt`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/domain/model/ReviewModels.kt:71-106` (`RolePermissionPolicy`)
  - `android/app/src/main/java/sd/potato/ews/fieldapp/ui/viewmodel/SyncCenterViewModel.kt`
  - `android/app/src/main/AndroidManifest.xml`
- **Status:** `MISSING` (no server authentication or secure credential storage exists).
- **Verified Facts:**
  - Only `X-Installation-Id` (client-generated UUID v4 stored in plain Preferences DataStore `al_mandoob_preferences`) is sent on requests.
  - No `Authorization` header, no JWT/OAuth2/API key, no device enrollment/attestation, no refresh token, no sign-in/sign-out screens.
  - `operator_name` (`representativeName`) and `user_role` (`FIELD_REPRESENTATIVE`) are self-declared local preferences, hardcoded to `UserRole.FIELD_REPRESENTATIVE` on save (`AppPreferencesDataStore.kt:74`).
  - `RolePermissionPolicy` is strictly client-side Kotlin logic.
  - `apiBaseUrl` is user-configurable in Settings; `SyncPolicy.validateServerBaseUrl` enforces `https://` except for `http://localhost`, `http://127.0.0.1`, `http://10.0.2.2`.
  - `android:allowBackup="false"` is set in `AndroidManifest.xml:19` (good).
  - Plain `Preferences DataStore` is unencrypted — unsuitable for storing future access/refresh tokens without Android Keystore encryption (`EncryptedSharedPreferences` or Keystore-backed DataStore wrapper).
  - **Missing `network_security_config.xml`:** `AndroidManifest.xml` does not reference a network security config (relies on Android 9+ default cleartext block, though `SyncPolicy` explicitly allows `localhost`/`127.0.0.1`/`10.0.2.2` HTTP).
- **Backend Implications:**
  - **Never trust `X-Installation-Id`, `installationId`, `createdBy`, `updatedBy`, or `role` in request payloads as authenticated identity or authorization.**
  - Backend **must** design real authentication, device binding, token lifecycle (short-lived access + revocable refresh tokens), and strict server-side RBAC (`FIELD_REPRESENTATIVE`, `AGRICULTURAL_EXPERT`, `ADMINISTRATOR`).
  - Field Rep tokens must receive `403 Forbidden` on `/api/v1/expert/*` and `/api/v1/admin/*` and on any attempt to author/confirm `diagnoses` or `expert_reviews`.
- **Proposed Resolution:** See `UNRESOLVED_API_DECISIONS.md` D-01.
- **Android Changes Required:** `YES` (login UI, Keystore-encrypted token storage, `Authorization: Bearer` header, `401` refresh interceptor/retry handling, device registration call).

---

### 3.10 UUID Generation and Entity Ownership

- **Source Files:**
  - `android/app/src/main/java/sd/potato/ews/fieldapp/core/id/UuidGenerator.kt`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/core/datastore/AppPreferencesDataStore.kt:52-66`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/repository/OfflineFirstFarmRepository.kt:132-133`
- **Status:** `IMPLEMENTED` client-side IDs; `MISSING` server user/org ownership model.
- **Verified Facts:**
  - All domain PKs (`farmId`, `boundaryId`, `areaId`, `visitId`, `symptomId`, `photoId`, `treatmentId`, `followUpId`, `attachmentId`), `auditId`, and `queueId` use RFC 9562 **UUID v7** (48-bit big-endian Unix ms timestamp + 74 bits `SecureRandom` entropy; version nibble `0x7`, variant `0x8`).
  - `installationId` uses **UUID v4** (`UUID.randomUUID()`), strictly separate from `farmId` and never derived from IMEI/MAC/IP.
  - `shortCode` is `SD-XXXX-XXXX` derived from the last 8 uppercase hex chars (32 bits of randomness) of `farmId` (`UuidGenerator.deriveShortFarmCode`) — display-only, **not** guaranteed globally unique!
  - Ownership columns on entities are: `installation_id` (UUID v4 string), `created_by` / `updated_by` / `recorded_by_name` / `captured_by` (free-text operator display names). There is **no** `user_id`, `organization_id`, `region_scope`, or `assigned_rep_id`.
- **Backend Implications:**
  - Accept and preserve client-generated UUID v7 primary keys (never regenerate them on ingest). Validate UUID format strictly.
  - **Do NOT enforce `UNIQUE` constraint on `farms.short_code`** (32-bit random suffix can collide across thousands of farms — birthday bound ~65k; keep non-unique index only).
  - Add server-side `owner_user_id` / `created_by_user_id` / `updated_by_user_id` / `organization_id` columns populated from the authenticated token, while retaining raw client display names (`created_by_name`, `installation_id`) for provenance.
  - Do not assume `installationId` equals a person (a shared tablet may have multiple operators, and a rep may replace a broken phone).
- **Proposed Resolution:** Dual provenance model (server-verified `user_id` + client-reported display name + `installation_id`).
- **Android Changes Required:** `NO` for UUID format; `OPTIONAL / JOINT` to store assigned `userId` once auth is implemented.

---

### 3.11 Geographic Coordinate and Polygon Representations

- **Source Files:**
  - `android/app/src/main/java/sd/potato/ews/fieldapp/core/geo/GeoJsonCodec.kt`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/core/geo/FarmGeoJsonExporter.kt`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/domain/model/SpatialModels.kt`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/domain/model/FieldEnums.kt`
- **Status:** `IMPLEMENTED`.
- **Verified Facts:**
  - CRS: WGS84 / `EPSG:4326`, RFC 7946 coordinate order **`[longitude, latitude]`** inside GeoJSON strings.
  - Supported `GeometryType` values: `POINT` and `POLYGON` only (single exterior ring; no `MultiPolygon`, no holes supported by `GeoJsonCodec.encodeGeometry`/`decodeVertices`).
  - `Polygon` requires `>= 3` vertices and auto-closes the ring if first != last.
  - `GeoPoint.isValidWgs84` validates lat in `[-90, 90]`, lon in `[-180, 180]`, finite values (`SpatialModels.kt:12`).
  - Missing coordinates stay `null` — never fabricated as `(0.0, 0.0)`.
  - `centroidLat`/`centroidLon` use simple arithmetic mean of vertices (note: not true planar/spherical centroid for irregular polygons, and includes duplicate closing vertex if unstripped).
  - `computedAreaHectares` uses spherical excess shoelace approximation (`EARTH_RADIUS_METERS = 6_378_137.0`); returns `null` if `< 3` points or degenerate zero-area. Display converts to Sudanese feddans (`hectares / 0.42`).
  - **Exact `LocationQuality` Enum Values & Conservative Thresholds (`SpatialModels.kt:136-143`):**
    - `null` / non-finite / `< 0f` → `APPROXIMATE_ONLY`
    - `<= 12f m` → `GOOD_APPROXIMATE`
    - `<= 35f m` → **`WEAK_APPROXIMATE`** *(NOT `POOR_APPROXIMATE`!)*
    - `> 35f m` → `APPROXIMATE_ONLY`
    - Never auto-promotes to `EXACT`.
  - `Farm.boundaryGeoJson` mirrors the latest boundary as a string, while `farm_boundaries` stores history rows.
- **Backend Implications:**
  - Parse GeoJSON strings into PostGIS `geometry(Geometry, 4326)` with `ST_GeomFromGeoJSON`; validate topology (`ST_IsValid`) and consider rejecting or flagging self-intersecting polygons without discarding the raw `geometry_geojson` string (store raw + validated PostGIS geometry!).
  - Recompute authoritative PostGIS area (`ST_Area(geom::geography) / 10000.0`) and centroid (`ST_Centroid`) while keeping client-reported `computed_area_hectares` / `centroid_lat/lon` for audit comparison.
  - Never coerce `null` coordinates to `(0, 0)`. Preserve exact `LocationQuality` enum name `WEAK_APPROXIMATE`.
  - Check Sudan bounding-box plausibility as a **warning** (not hard reject, to tolerate edge cases).
- **Proposed Resolution:** Store both raw client GeoJSON and PostGIS `geography`/`geometry(4326)` columns; flag invalid topology for expert/admin review rather than silently dropping field observations.
- **Android Changes Required:** `NO` (optional future enhancement: self-intersection check before saving polygons).

---

### 3.12 Expert Review Request and Response Behavior

- **Source Files:**
  - `android/app/src/main/java/sd/potato/ews/fieldapp/domain/model/ReviewModels.kt`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/repository/OfflineFirstReviewRepository.kt`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/sync/OfflineFirstSyncRepository.kt:299-321, 523-536`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/data/local/dao/ReviewDao.kt`
- **Status:** `IMPLEMENTED` client side; `MISSING` server-side state machine & conflict rules.
- **Verified Facts:**
  - `Diagnosis` and `ExpertReview` are strictly read-only on Android (no creation/edit screens or repository methods).
  - `ReviewRequest` rows are created on the server (Expert app / Admin) and pulled into Android.
  - When a Field Rep calls `submitReviewRequestResponse(requestId, responseText, ...)`:
    1. Rejects if `role` fails `RolePermissionPolicy.canRespondToExpertRequest(role)` (`FIELD_REPRESENTATIVE` or `ADMINISTRATOR`).
    2. Rejects if local `existing.status == ReviewRequestStatus.CLOSED`.
    3. Sets local `status = RESPONDED_PENDING_SYNC`, `repResponseText`, `respondedAt = now`, `respondedBy = actor`, `syncStatus = PENDING_UPLOAD`.
    4. Updates linked `visits` row to `expertReviewStatus = PENDING_SYNC`, `syncStatus = PENDING_UPLOAD` *(without enqueueing `UPDATE_VISIT`)*.
    5. Enqueues `entityType = "REVIEW_REQUEST_RESPONSE"`, `entityId = existing.requestId`, `operation = "SUBMIT_REVIEW_REQUEST_RESPONSE"`.
  - When push returns HTTP `200..299`: `OfflineFirstSyncRepository.kt:529` transitions local `review_requests.status` from `RESPONDED_PENDING_SYNC` → `SENT_TO_EXPERT` and `syncStatus = UPLOADED`.
  - `attachSupplementalFileToRequest(...)` enforces `request.status != CLOSED` and queues `entityType = "ATTACHMENT"`, `operation = "UPLOAD_REQUEST_ATTACHMENT"`.
  - Notice: Android **allows multiple responses** to a non-`CLOSED` request if the user responds again after `SENT_TO_EXPERT` (overwriting `repResponseText`, `respondedAt`, `respondedBy` locally).
  - Multiple `diagnoses` per `visit_id` are allowed by the schema (`diagnoses` has no unique constraint on `visit_id`).
- **Backend Implications:**
  - Enforce server-side state transitions for `review_requests`: reject responses to `CLOSED` requests with `409 Conflict`.
  - Preserve **history of responses** (append-only `review_request_responses` table or audit trail) instead of silently overwriting prior `repResponseText`, since Android can re-submit while non-`CLOSED`.
  - Update parent `visits.expert_review_status` server-side atomically when a response is accepted (compensating for the missing `UPDATE_VISIT` queue item).
  - Enforce `403 Forbidden` if a `FIELD_REPRESENTATIVE` attempts to set `ReviewRequestStatus.CLOSED` or mutate `diagnoses`/`expert_reviews`.
- **Proposed Resolution:** Explicit server state machine + response history table + `409` on closed request.
- **Android Changes Required:** `YES` (prevent `REPLACE` FK crash on pull; do not overwrite unsynced `RESPONDED_PENDING_SYNC` on pull; optionally support response thread history).

---

### 3.13 Existing Exports and Scientific Data Fields

- **Source Files:**
  - `android/app/src/main/java/sd/potato/ews/fieldapp/core/export/CsvReportExporter.kt`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/core/export/LocalBackupExporter.kt`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/core/geo/FarmGeoJsonExporter.kt`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/domain/model/FieldEnums.kt`
  - `android/app/src/main/java/sd/potato/ews/fieldapp/domain/model/TreatmentModels.kt`
- **Status:** `IMPLEMENTED` (local-only offline exports; zero server export endpoints yet).
- **Verified Facts:**
  - **CSV Export (`CsvReportExporter.kt`):** RFC 4180, UTF-8 with BOM (`\uFEFF`) for Excel Arabic support, spreadsheet formula-injection neutralization (`=`, `@`, `\t`, `\r`, non-numeric `+`/`-`), timestamps formatted in `Africa/Khartoum` timezone (`yyyy-MM-dd'T'HH:mm:ss`). **23 unified columns:** `record_type`, `record_id`, `farm_id`, `farm_short_code`, `farm_name`, `state`, `locality`, `visit_id`, `treatment_id`, `event_date_iso`, `secondary_date_iso`, `primary_status`, `secondary_status`, `category_or_stage`, `severity_or_confidence`, `product_or_condition_name`, `latitude`, `longitude`, `gps_accuracy_m`, `location_quality`, `sync_status`, `actor_name`, `notes`. Note: emits Arabic labels for some enums in CSV (e.g., `locationQuality.arabicLabel`, `syncStatus.arabicLabel`).
  - **Local JSON Backup (`LocalBackupExporter.kt`):** `LocalResearchBackupSnapshot` with `schemaVersion = 5`, `exportedAtEpochMs`, `installationId`, all 13 domain lists using `*SyncPayload` / `Exported*Record`, plus `auditLog` (14 lists total). Does **not** embed binary image bytes (only metadata + SHA-256).
  - **Farm GeoJSON Export (`FarmGeoJsonExporter.kt`):** RFC 7946 `FeatureCollection` per farm (`farm_reference_point` if valid WGS84, `farm_boundary`, `affected_area`); omits reference point when coordinates are `null`. File timestamps in `Africa/Khartoum`.
  - **22 Domain Enums (`FieldEnums.kt`):** `LocationQuality`, `BoundarySource`, `PlantingDatePrecision`, `SyncStatus`, `DiagnosisStatus`, `UserRole`, `GeometryType`, `AffectedAreaType`, `PotatoGrowthStage`, `SymptomStatus`, `SymptomSeverity`, `SymptomCategory`, `PhotoSlotType`, `ExpertReviewWorkflowStatus`, `ConditionCategory`, `DiagnosisMethod`, `ConfidenceLevel`, `ReviewRequestStatus`, `TreatmentType`, `TreatmentStatus`, `TreatmentSource`, `FollowUpOutcome`.
  - **Critical Scientific Invariants Enforced in Android Domain:**
    - `SymptomStatus` (field observation) is strictly separate from `DiagnosisStatus` (expert determination).
    - `UNEXAMINED` is never treated as healthy.
    - 4 separate timestamps: `firstSymptomObservedAtEpochMs`, `visitedAtEpochMs`, `expertExaminedAtEpochMs`, `diagnosisConfirmedAtEpochMs`.
    - `ConditionCategory` supports abiotic stresses (`NUTRIENT_DEFICIENCY`, `WATER_STRESS`, `ENVIRONMENTAL_STRESS`) alongside `DISEASE`, `PEST`, `OTHER`, `UNKNOWN`.
    - `Treatment.appliedAtEpochMs` and `plannedAtEpochMs` are distinct from `createdAtEpochMs`. Optional fields (`productName`, `activeIngredient`, `dosage`, `dosageUnit`, `applicationMethod`, `waterVolumeLiters`, `costSdg`, `weatherCondition`, `visitId`, `diagnosisId`) remain explicitly `null` when unknown.
    - `FollowUpOutcome.APPARENT_IMPROVEMENT` / `PARTIAL_RECOVERY` **never** confirm pathogen eradication (`TreatmentRules.impliesConfirmedDiseaseRecovery` always returns `false`).
    - 6 standardized photo slots per visit (`FIELD_OVERVIEW`, `WHOLE_PLANT`, `LEAF`, `STEM`, `TUBER`, `ADDITIONAL_DETAIL`).
- **Backend Implications:**
  - Server database enums/CHECK constraints must match all 22 enum string names verbatim.
  - Preserve nullable scientific fields (`null` ≠ `0` ≠ `""` ≠ `false`).
  - Consider supporting server-side backup-snapshot import/reconciliation for disaster recovery from offline devices (`LocalResearchBackupSnapshot`).
  - Admin Dashboard exports should mirror formula-injection neutralization, UTF-8 BOM, and `Africa/Khartoum` display formatting while exporting canonical machine-readable enum codes alongside Arabic labels.
- **Proposed Resolution:** Lock shared enum & scientific invariant contract in Backend Phase B1 schema & OpenAPI docs.
- **Android Changes Required:** `NO` (optional: add canonical enum codes alongside Arabic labels in CSV if needed for ML pipelines).

---

## 4. Final Phase B0 Discovery Assessment

- **Discovery Verdict:** **`DISCOVERY COMPLETE`**
- **Integration Readiness:** **NOT READY** — Discovery is complete, and multiple blocking contract/security/sync gaps (auth, media metadata transport, pull pagination, response validation, FK `REPLACE` hazard, and conflict/state rules) must be resolved in `UNRESOLVED_API_DECISIONS.md` before Backend implementation and Android integration can succeed.
- **Exact Reference Commit Inspected:** `30dac24a19f7a7bcfb3ca2135088b8e5f3792a0f` (`main`, `https://github.com/zenithbabiker-creator/App-Agri-tech`).
