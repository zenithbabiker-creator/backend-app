-- =============================================================================
-- App-Agri-tech Central Backend — Phase B5 Migration (DOWN / Rollback)
-- Drops Phase B5 media tables in dependency-safe order.
-- WARNING: Destructive — use only in disposable/non-production environments.
-- =============================================================================

BEGIN;

DROP TABLE IF EXISTS media_upload_failures;
DROP TABLE IF EXISTS media_upload_parts;
DROP TABLE IF EXISTS media_upload_sessions;
DROP TABLE IF EXISTS media_objects;
DROP TABLE IF EXISTS media_categories;

COMMIT;
