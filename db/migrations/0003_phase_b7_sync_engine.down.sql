-- =============================================================================
-- App-Agri-tech Central Backend — Phase B7 Migration (DOWN / Rollback)
-- Drops Phase B7 sync tables in dependency-safe order.
-- WARNING: Destructive — use only in disposable/non-production environments.
-- =============================================================================

BEGIN;

DROP TABLE IF EXISTS sync_conflicts;
DROP TABLE IF EXISTS treatment_followups;
DROP TABLE IF EXISTS treatments;
DROP TABLE IF EXISTS review_request_response_history;
DROP TABLE IF EXISTS sync_pull_checkpoints;
DROP TABLE IF EXISTS sync_tombstones;
DROP TABLE IF EXISTS sync_change_feed;
DROP TABLE IF EXISTS sync_entity_versions;
DROP TABLE IF EXISTS sync_operations;

COMMIT;
