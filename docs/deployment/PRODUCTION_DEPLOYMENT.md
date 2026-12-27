# Production Deployment, Migration, Backup & Rollback Guide

> **Infrastructure Constraint:** Zero Google Cloud and zero Firebase dependencies are used anywhere in this project. Deploy strictly on **self-hosted PostgreSQL 16 + PostGIS 3.4**, **self-hosted S3-compatible object storage** (MinIO, Ceph RGW, Garage, or SeaweedFS), and a **self-hosted Node.js 22 container**.

## 1. Environment Variables

Configure these strictly in your server runtime environment / secret manager (never commit real secrets or expose them in client apps):

| Variable | Required in Prod | Default | Purpose |
| --- | --- | --- | --- |
| `NODE_ENV` | Yes | — | Set to `production` (causes `/ready` to return `503` if any in-memory adapter is still active). |
| `PORT` | No | `3000` | HTTP bind port (`0.0.0.0`). |
| `JWT_ACCESS_SECRET` | **Yes** (min 32 chars) | Ephemeral random in dev | HS256 access token signing secret. Not stored in `.env.example`; inject via runtime secrets. |
| `ACCESS_TOKEN_TTL_SECONDS` | No | `900` | Short-lived access token lifetime (60–3600 s). |
| `REFRESH_TOKEN_TTL_SECONDS` | No | `2592000` | Refresh token lifetime (30 days default). |
| `TOKEN_ISSUER` | No | `app-agri-tech-backend` | JWT `iss` claim. |
| `TOKEN_AUDIENCE` | No | `app-agri-tech-clients` | JWT `aud` claim. |
| `ALLOWED_ORIGINS` | Yes (for browser clients) | empty | Comma-separated strict CORS allowlist (never `*`). |
| `INITIAL_ADMIN_EMAIL` | Optional | — | Seeds initial `ADMINISTRATOR` account on first boot. |
| `INITIAL_ADMIN_PASSWORD` | Optional | — | Password hashed with `scrypt`; rotate/unset after bootstrap. |
| `INITIAL_ADMIN_FULL_NAME` | No | `System Administrator` | Initial admin display name. |
| `DATABASE_URL` or `PGHOST`/`PGPORT`/`PGDATABASE`/`PGUSER`/`PGPASSWORD` | **Yes** | `localhost:5432` | Self-hosted PostgreSQL 16 + PostGIS 3.4 connection. |
| `S3_ENDPOINT` | **Yes** | — | Self-hosted S3-compatible endpoint (e.g., `https://s3.internal`). |
| `S3_REGION` | No | `us-east-1` | SigV4 signing region. |
| `S3_BUCKET` | **Yes** | `agritech-media` | Private bucket (block all public access). |
| `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` | **Yes** | — | Least-privilege bucket read/write/delete credentials. |
| `S3_FORCE_PATH_STYLE` | No | `true` | Required for MinIO / Garage path-style URLs. |
| `MAX_MEDIA_IMAGE_BYTES` | No | `10485760` | 10 MiB ceiling per uploaded image. |
| `MAX_MEDIA_DOCUMENT_BYTES` | No | `20971520` | 20 MiB ceiling per uploaded PDF/document. |
| `MAX_MEDIA_PART_BYTES` | No | `5242880` | 5 MiB ceiling per resumable upload chunk. |
| `DISABLE_ACCESS_LOGS` | No | unset | Set to `1` only in automated tests. |

## 2. Database Migration Order (Up)

Apply sequentially inside transactions against PostgreSQL 16 + PostGIS 3.4:

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/migrations/0001_phase_b4_geospatial_domain.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/migrations/0002_phase_b5_media_storage.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/migrations/0003_phase_b7_sync_engine.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/migrations/0004_phase_b8_scientific_readiness.sql
```

*(Note: A dedicated Phase B3 SQL migration for `users`/`sessions`/`devices`/`audit_logs` plus `pg.Pool` startup wiring in `server/index.ts` must be added before enabling production traffic.)*

## 3. Rollback Procedure (Down — Strict Reverse Order)

Always take a verified `pg_dump` backup immediately before rolling back:

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/migrations/0004_phase_b8_scientific_readiness.down.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/migrations/0003_phase_b7_sync_engine.down.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/migrations/0002_phase_b5_media_storage.down.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/migrations/0001_phase_b4_geospatial_domain.down.sql
```

For application rollback, redeploy the previous immutable container image digest and confirm `GET /health` and `GET /ready` both return HTTP `200`.

## 4. Health & Readiness Checks

- **`GET /health`** (liveness): Returns `200 { "status": "ok", "service": "app-agri-tech-backend" }`.
- **`GET /ready`** (readiness): Reports `persistenceMode` (`external` vs `in-memory`) per store (`authStore`, `domainStore`, `mediaStore`, `syncStore`, `objectStorage`). Returns **`503 not_ready`** when `NODE_ENV=production` and any in-memory adapter is still wired.

## 5. PostgreSQL/PostGIS Backup & Restore Procedure

**NOT EXECUTED in this container** (no live PostgreSQL binary/server running). Run on your self-hosted database host:

```bash
# Daily custom-format compressed backup (includes PostGIS geometries & triggers)
pg_dump -Fc --no-owner --no-acl -f "agritech_ews_$(date -u +%Y%m%dT%H%M%SZ).dump" "$DATABASE_URL"
sha256sum agritech_ews_*.dump > backup.sha256

# Off-host encrypted copy (e.g., age/gpg + rclone to secondary self-hosted site)
# Quarterly restore drill into an isolated test DB:
createdb agritech_restore_drill
psql -d agritech_restore_drill -c "CREATE EXTENSION IF NOT EXISTS postgis;"
pg_restore --no-owner --no-acl -d agritech_restore_drill agritech_ews_TIMESTAMP.dump
psql -d agritech_restore_drill -c "SELECT count(*) FROM farms; SELECT count(*) FROM visits;"
```

Recommended targets: **RPO ≤ 15 min** (enable PostgreSQL WAL archiving alongside nightly `pg_dump`), **RTO ≤ 2 hours**.

## 6. S3-Compatible Object Storage Backup Strategy

- Enable **bucket versioning** and **server-side encryption** on the private media/export bucket.
- Run asynchronous cross-site replication (`mc mirror --preserve` for MinIO or `rclone sync` with immutable archive prefixes) to a separate physical host/region.
- Retain daily object inventory checksums and cross-check against `media_objects.content_sha256` and `ml_dataset_samples.content_sha256`.
- Never delete client local copies on failed uploads (`retain_local_copy = TRUE`).

## 7. Structured Logging & Monitoring Integration Points

- `server/app.ts` emits single-line JSON access logs to `stdout` (`ts`, `level`, `event`, `requestId`, `method`, `path`, `status`, `durationMs`, `actorUserId`, `actorRole`) — **never** logging `Authorization`, tokens, passwords, raw bodies, or storage credentials.
- Forward `stdout`/`stderr` JSON logs to your self-hosted log stack (Loki/Grafana, OpenSearch, or Vector).
- Track alerts on:
  - `status >= 500` error rate spikes and `UNHANDLED_ERROR` audit events.
  - `429 RATE_LIMITED` auth/sync bursts.
  - `409` sync conflicts (`sync_conflicts`) and `media_upload_failures`.
  - `GET /ready != 200` and PostgreSQL replication/disk thresholds.
- Error reporting integration point: attach your self-hosted error tracker (e.g., GlitchTip / self-hosted Sentry) inside `createErrorHandler` (`server/auth/middleware.ts`) before returning the sanitized `INTERNAL_ERROR` envelope.
