-- =============================================================================
-- App-Agri-tech Central Backend — Phase B8 Migration (DOWN)
-- Dependency-safe rollback for scientific readiness tables and view.
-- =============================================================================

BEGIN;

DROP VIEW IF EXISTS v_farm_scientific_labels;
DROP TABLE IF EXISTS ml_dataset_samples;
DROP TABLE IF EXISTS ml_dataset_farm_splits;
DROP TABLE IF EXISTS ml_dataset_manifests;

DROP TRIGGER IF EXISTS trg_sat_obs_immutable ON satellite_observations;
DROP TRIGGER IF EXISTS trg_climate_obs_immutable ON climate_observations;
DROP FUNCTION IF EXISTS prevent_scientific_obs_mutation();

DROP TABLE IF EXISTS satellite_observations;
DROP TABLE IF EXISTS satellite_scenes;
DROP TABLE IF EXISTS climate_observations;
DROP TABLE IF EXISTS scientific_processing_versions;
DROP TABLE IF EXISTS scientific_grid_cells;

COMMIT;
