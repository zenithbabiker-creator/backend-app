-- =============================================================================
-- App-Agri-tech Central Backend — Phase B4 Migration (DOWN / Rollback)
-- Drops Phase B4 tables and trigger functions in dependency-safe order.
-- WARNING: Destructive — use only in disposable/non-production environments.
-- =============================================================================

BEGIN;

DROP TABLE IF EXISTS visit_review_status_events;
DROP TABLE IF EXISTS affected_areas;
DROP TABLE IF EXISTS visit_symptoms;
DROP TABLE IF EXISTS visits;
DROP TABLE IF EXISTS farm_boundaries;
DROP TABLE IF EXISTS farms;

DROP FUNCTION IF EXISTS prevent_affected_area_mutation();
DROP FUNCTION IF EXISTS prevent_symptom_mutation();
DROP FUNCTION IF EXISTS prevent_visit_mutation();
DROP FUNCTION IF EXISTS prevent_boundary_history_mutation();

COMMIT;
