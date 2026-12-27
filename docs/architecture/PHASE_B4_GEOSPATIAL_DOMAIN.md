# Backend Phase B4 — Farms, Boundaries, Visits, Symptoms & Affected Areas

## Final Verdict

**`BLOCKED` — Live Self-Hosted PostgreSQL/PostGIS Runtime Not Running in Container**

> **Permanent Infrastructure Constraint:** Do **NOT** use Google Cloud (Cloud SQL, GCP) or Firebase (Firestore, Firebase Auth) anywhere in this project. The backend uses only self-hosted, region-independent open-source components: **PostgreSQL + PostGIS** and the custom **`scrypt` + HS256 JWT** authentication layer built in Phase B3.

All Phase B4 code artifacts (PostgreSQL/PostGIS migrations, domain enums, DTOs, geospatial validator, parameterized PostGIS repository, in-memory test double, domain service, Express API routes, unit tests, SQL-contract tests, and HTTP integration tests) are implemented and verified with TypeScript and Node tests. Because no self-hosted PostgreSQL/PostGIS server is running inside this workspace container, the SQL migration and live PostGIS queries (`ST_GeomFromGeoJSON`, `ST_IsValid`, `ST_Area`, `ST_DWithin`, GIST indexes, and immutability triggers) **could not be executed against a running PostgreSQL/PostGIS engine** here. Use the included `docker-compose.yml` to run PostgreSQL 16 + PostGIS 3.4 locally or on any self-managed server.

## Implemented Deliverables

| Area | File | Description |
| --- | --- | --- |
| Migration (UP) | `db/migrations/0001_phase_b4_geospatial_domain.sql` | PostgreSQL/PostGIS schema (`postgis`, `pg_trgm`), `farms`, `farm_boundaries`, `visits`, `visit_symptoms`, `affected_areas`, `visit_review_status_events`, GIST spatial indexes, composite `(visit_id, farm_id)` foreign keys (`ON DELETE RESTRICT`), exact enum `CHECK` constraints (`WEAK_APPROXIMATE`), non-unique `short_code` index, and immutability triggers. |
| Migration (DOWN) | `db/migrations/0001_phase_b4_geospatial_domain.down.sql` | Dependency-safe rollback script. |
| Enums | `server/domain/enums.ts` | Canonical Android-aligned domain enums + conservative `suggestLocationQualityFromAccuracy` (never auto-promotes to `EXACT`). |
| DTOs & Types | `server/domain/types.ts` | Domain records, public masked DTOs, GeoJSON types, and service inputs. |
| Geospatial Engine | `server/domain/geo.ts` | WGS84/EPSG:4326 SRID & CRS checks, `Polygon`/`MultiPolygon`/`Point` validation, closed-ring & self-intersection detection, raw GeoJSON preservation, quality integrity enforcement, spherical area/centroid, Haversine distance, trigram similarity, Sudan plausibility warnings. |
| Validators | `server/domain/validators.ts` | Strict UUID, ISO-8601 timestamp, numeric, enum, lat/lon pair, and privacy masking helpers. |
| Repository Contract | `server/domain/repository.ts` | Async `DomainStore` and parameterized `SqlExecutor` interfaces. |
| PostgreSQL/PostGIS Store | `server/domain/postgresStore.ts` | Strictly parameterized (`$1..$n`) SQL adapter using `ST_SetSRID`, `ST_MakePoint`, `ST_GeomFromGeoJSON`, `ST_IsValid`, `ST_IsValidReason`, `ST_Area(...::geography)`, `ST_Centroid`, `ST_DWithin`, `similarity`, and transactional `FOR UPDATE` boundary versioning. |
| In-Memory Store | `server/domain/inMemoryStore.ts` | Test double enforcing matching uniqueness, versioning, immutability, and composite FK rules. |
| Domain Service | `server/domain/service.ts` | Ownership enforcement, PII masking for `farmerReference`, non-merging duplicate-farm detection, versioned boundaries, immutable visits with idempotency keys, append-only review status events, symptoms, and affected areas. |
| API Routes | `server/domain/routes.ts` | Mounted in `server/app.ts` under `/api/v1/farms/*` and `/api/v1/visits/*`. |
| Tests | `tests/backend/domain.unit.test.ts`, `tests/backend/domain.integration.test.ts` | Unit tests, migration structural checks, mocked `SqlExecutor` parameter-binding tests, and full HTTP integration tests. |

## API Endpoints (`/api/v1`)

- `POST /farms` — Create farm (owner strictly derived from auth token; non-admins cannot set `ownerUserId`; `diagnosisSummaryStatus` always server-initialized to `UNEXAMINED`).
- `GET /farms` — List authorized farms (`farmerReference` masked for experts).
- `GET /farms/:farmId` — Read authorized farm.
- `PATCH /farms/:farmId` — Update mutable metadata (preserves `farmId`, `ownerUserId`, registration timestamps).
- `GET /farms/:farmId/duplicates` & `POST /farms/duplicate-candidates` — Authorized, read-only duplicate detection (`autoMerged: false`).
- `POST /farms/:farmId/boundaries` — Append new versioned `Polygon` or `MultiPolygon` boundary (demotes prior `isCurrent` transactionally, preserves `rawGeoJson`).
- `GET /farms/:farmId/boundaries` & `GET /farms/:farmId/boundaries/current` — Full version history and current boundary.
- `POST /farms/:farmId/visits` — Create immutable visit (supports `Idempotency-Key`; duplicate `visitId` returns `409 Conflict`).
- `GET /farms/:farmId/visits` & `GET /visits/:visitId` — Read visit with symptoms, affected areas, and review status history.
- `PUT / PATCH /visits/:visitId` (`409`) & `DELETE /visits/:visitId` (`405`) — Explicitly blocked to guarantee visit immutability.
- `POST /visits/:visitId/review-status` — Append-only review status event (assigned expert or admin only).
- `POST / GET /visits/:visitId/symptoms` — Append and list symptoms.
- `POST / GET /visits/:visitId/affected-areas` & `GET /farms/:farmId/affected-areas` — Append and list multiple affected areas (`Point`, `Polygon`, `MultiPolygon`) per visit.

## Unblock Steps (To Reach `PASS`)

1. Provision a PostgreSQL 15+ instance with **PostGIS** and **`pg_trgm`** enabled.
2. Execute `db/migrations/0001_phase_b4_geospatial_domain.sql` and verify rollback with `0001_phase_b4_geospatial_domain.down.sql` on a disposable database.
3. Wire a `pg.Pool`-backed `SqlExecutor` into `PostgresDomainStore` and run the Phase B4 integration suite directly against PostgreSQL/PostGIS, confirming:
   - `ST_SRID` and geometry `CHECK` constraints reject invalid SRIDs/geometries.
   - `trg_visits_immutable` and `trg_farm_boundaries_immutable` block unauthorized updates/deletes.
   - `EXPLAIN` confirms `GIST` index usage on `ST_DWithin` duplicate queries.
