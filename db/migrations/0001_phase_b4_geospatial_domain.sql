-- =============================================================================
-- App-Agri-tech Central Backend — Phase B4 Migration (UP)
-- Farms, Boundaries, Visits, Symptoms, and Affected Areas (PostgreSQL + PostGIS)
--
-- Requirements enforced:
--   * PostgreSQL + PostGIS extension (WGS84 / EPSG:4326)
--   * Exact Android domain enum CHECK constraints (e.g. WEAK_APPROXIMATE)
--   * Multi-version farm boundaries with Polygon & MultiPolygon support
--   * Original raw GeoJSON preserved alongside validated PostGIS geometry
--   * Never silently coerce missing coordinates to (0,0) or promote quality
--   * Strictly immutable visits (append-only trigger blocks UPDATE/DELETE)
--   * Multiple affected areas per visit with farm + visit FK consistency
--   * Suitable GIST spatial indexes & B-tree lookup indexes
--   * short_code is intentionally NON-UNIQUE (last 8 hex chars of UUID)
-- =============================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- -----------------------------------------------------------------------------
-- 1. Farms
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS farms (
    farm_id                    UUID PRIMARY KEY,
    short_code                 TEXT NOT NULL,
    farm_name_or_code          TEXT NOT NULL CHECK (char_length(btrim(farm_name_or_code)) > 0),
    -- Farmer reference protected by privacy policy (masked/scoped per role)
    farmer_reference           TEXT,
    state                      TEXT NOT NULL CHECK (char_length(btrim(state)) > 0),
    locality                   TEXT NOT NULL CHECK (char_length(btrim(locality)) > 0),
    area_name                  TEXT NOT NULL DEFAULT '',

    -- Optional geographic point reference (never coerce NULL to 0,0)
    latitude                   DOUBLE PRECISION CHECK (latitude IS NULL OR (latitude >= -90.0 AND latitude <= 90.0)),
    longitude                  DOUBLE PRECISION CHECK (longitude IS NULL OR (longitude >= -180.0 AND longitude <= 180.0)),
    location_geom              geometry(Point, 4326),
    gps_accuracy_meters        DOUBLE PRECISION CHECK (gps_accuracy_meters IS NULL OR gps_accuracy_meters >= 0.0),
    location_quality           TEXT CHECK (
                                   location_quality IS NULL OR location_quality IN (
                                       'EXACT',
                                       'GOOD_APPROXIMATE',
                                       'WEAK_APPROXIMATE',
                                       'APPROXIMATE_ONLY'
                                   )
                               ),
    location_captured_at       TIMESTAMPTZ,

    -- Agronomic metadata (optional scientific fields stay NULL when unknown)
    crop_type                  TEXT,
    potato_variety             TEXT,
    planting_date              TIMESTAMPTZ,
    planting_date_precision    TEXT CHECK (
                                   planting_date_precision IS NULL OR planting_date_precision IN (
                                       'EXACT_DAY',
                                       'MONTH_ONLY',
                                       'SEASON_APPROXIMATE',
                                       'UNKNOWN'
                                   )
                               ),
    planting_date_source       TEXT,
    farm_area_hectares         DOUBLE PRECISION CHECK (farm_area_hectares IS NULL OR farm_area_hectares > 0.0),
    notes                      TEXT,

    -- Non-authoritative summary derived from expert diagnoses (server-managed)
    diagnosis_summary_status   TEXT NOT NULL DEFAULT 'UNEXAMINED' CHECK (
                                   diagnosis_summary_status IN (
                                       'UNEXAMINED',
                                       'PENDING_REVIEW',
                                       'SUSPECTED',
                                       'CONFIRMED',
                                       'RULED_OUT',
                                       'INCONCLUSIVE'
                                   )
                               ),

    -- Ownership & assignment (derived strictly from authenticated server actor)
    owner_user_id              UUID NOT NULL,
    assigned_expert_user_ids   UUID[] NOT NULL DEFAULT '{}'::UUID[],
    registered_at              TIMESTAMPTZ NOT NULL,
    registered_by_name         TEXT NOT NULL,
    installation_id            UUID,

    -- Audit timestamps & actors
    created_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_by_user_id         UUID NOT NULL,
    updated_by_user_id         UUID NOT NULL,

    -- Keep lat/lon paired cleanly: either both NULL or both populated
    CONSTRAINT farms_lat_lon_pair_chk CHECK (
        (latitude IS NULL AND longitude IS NULL AND location_geom IS NULL) OR
        (latitude IS NOT NULL AND longitude IS NOT NULL AND location_geom IS NOT NULL)
    ),
    -- Enforce WGS84 SRID 4326 and geometry type on location point
    CONSTRAINT farms_location_srid_chk CHECK (
        location_geom IS NULL OR (
            ST_SRID(location_geom) = 4326 AND
            GeometryType(location_geom) = 'POINT' AND
            ST_X(location_geom) BETWEEN -180.0 AND 180.0 AND
            ST_Y(location_geom) BETWEEN -90.0 AND 90.0
        )
    )
);

-- Non-unique short_code index (derived from last 8 hex chars of UUID)
CREATE INDEX IF NOT EXISTS idx_farms_short_code ON farms (short_code);
CREATE INDEX IF NOT EXISTS idx_farms_owner_user_id ON farms (owner_user_id);
CREATE INDEX IF NOT EXISTS idx_farms_state_locality ON farms (lower(state), lower(locality));
CREATE INDEX IF NOT EXISTS idx_farms_name_trgm ON farms USING GIN (lower(farm_name_or_code) gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_farms_assigned_experts ON farms USING GIN (assigned_expert_user_ids);
-- Spatial indexes (both geometry and geography for accurate meter distance queries)
CREATE INDEX IF NOT EXISTS idx_farms_location_geom_gist ON farms USING GIST (location_geom) WHERE location_geom IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_farms_location_geog_gist ON farms USING GIST ((location_geom::geography)) WHERE location_geom IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 2. Farm Boundaries (Versioned, Polygon & MultiPolygon, Original Preserved)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS farm_boundaries (
    boundary_id                 UUID PRIMARY KEY,
    farm_id                     UUID NOT NULL REFERENCES farms(farm_id) ON DELETE RESTRICT,
    version_number              INTEGER NOT NULL CHECK (version_number >= 1),
    label                       TEXT,
    geometry_type               TEXT NOT NULL CHECK (geometry_type IN ('POLYGON', 'MULTIPOLYGON')),
    -- Original raw GeoJSON text preserved verbatim (never mutated)
    raw_geojson                 TEXT NOT NULL CHECK (char_length(btrim(raw_geojson)) > 0),
    -- Validated PostGIS geometry in EPSG:4326 (supports Polygon & MultiPolygon)
    geom                        geometry(Geometry, 4326) NOT NULL,
    srid                        INTEGER NOT NULL DEFAULT 4326 CHECK (srid = 4326),
    is_geometry_valid           BOOLEAN NOT NULL,
    geometry_validation_reason  TEXT,

    -- Server-computed metrics (authoritative) + client-reported metrics (audit)
    server_area_hectares        DOUBLE PRECISION CHECK (server_area_hectares IS NULL OR server_area_hectares >= 0.0),
    server_centroid_lat         DOUBLE PRECISION CHECK (server_centroid_lat IS NULL OR (server_centroid_lat >= -90.0 AND server_centroid_lat <= 90.0)),
    server_centroid_lon         DOUBLE PRECISION CHECK (server_centroid_lon IS NULL OR (server_centroid_lon >= -180.0 AND server_centroid_lon <= 180.0)),
    client_area_hectares        DOUBLE PRECISION CHECK (client_area_hectares IS NULL OR client_area_hectares >= 0.0),
    client_centroid_lat         DOUBLE PRECISION CHECK (client_centroid_lat IS NULL OR (client_centroid_lat >= -90.0 AND client_centroid_lat <= 90.0)),
    client_centroid_lon         DOUBLE PRECISION CHECK (client_centroid_lon IS NULL OR (client_centroid_lon >= -180.0 AND client_centroid_lon <= 180.0)),

    boundary_source             TEXT NOT NULL CHECK (
                                    boundary_source IN (
                                        'GPS_WALK',
                                        'MANUAL_DRAW',
                                        'IMPORTED_GEOJSON',
                                        'SURVEY_DEVICE',
                                        'SATELLITE_DIGITIZED',
                                        'ESTIMATED'
                                    )
                                ),
    boundary_quality            TEXT NOT NULL CHECK (
                                    boundary_quality IN (
                                        'EXACT',
                                        'GOOD_APPROXIMATE',
                                        'WEAK_APPROXIMATE',
                                        'APPROXIMATE_ONLY'
                                    )
                                ),
    captured_at                 TIMESTAMPTZ NOT NULL,
    notes                       TEXT,
    is_current                  BOOLEAN NOT NULL DEFAULT FALSE,

    installation_id             UUID,
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    server_received_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_by_user_id          UUID NOT NULL,

    CONSTRAINT farm_boundaries_farm_version_uniq UNIQUE (farm_id, version_number),
    CONSTRAINT farm_boundaries_geom_type_srid_chk CHECK (
        ST_SRID(geom) = 4326 AND
        GeometryType(geom) IN ('POLYGON', 'MULTIPOLYGON')
    )
);

-- At most one current boundary version per farm
CREATE UNIQUE INDEX IF NOT EXISTS idx_farm_boundaries_one_current
    ON farm_boundaries (farm_id) WHERE is_current = TRUE;
CREATE INDEX IF NOT EXISTS idx_farm_boundaries_farm_history
    ON farm_boundaries (farm_id, version_number DESC);
CREATE INDEX IF NOT EXISTS idx_farm_boundaries_geom_gist
    ON farm_boundaries USING GIST (geom);
CREATE INDEX IF NOT EXISTS idx_farm_boundaries_geog_gist
    ON farm_boundaries USING GIST ((geom::geography));

-- Prevent overwriting historical boundary geometry/metadata; only allow is_current true->false demotion
CREATE OR REPLACE FUNCTION prevent_boundary_history_mutation()
RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'farm_boundaries rows are historical records and cannot be deleted';
    END IF;

    IF NEW.boundary_id <> OLD.boundary_id
       OR NEW.farm_id <> OLD.farm_id
       OR NEW.version_number <> OLD.version_number
       OR NEW.geometry_type <> OLD.geometry_type
       OR NEW.raw_geojson <> OLD.raw_geojson
       OR NOT ST_Equals(NEW.geom, OLD.geom)
       OR NEW.boundary_source <> OLD.boundary_source
       OR NEW.boundary_quality <> OLD.boundary_quality
       OR NEW.captured_at <> OLD.captured_at
       OR NEW.created_by_user_id <> OLD.created_by_user_id
       OR (OLD.is_current = FALSE AND NEW.is_current = TRUE) THEN
        RAISE EXCEPTION 'farm_boundaries versions are immutable; only demoting is_current from true to false is permitted';
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_farm_boundaries_immutable ON farm_boundaries;
CREATE TRIGGER trg_farm_boundaries_immutable
    BEFORE UPDATE OR DELETE ON farm_boundaries
    FOR EACH ROW EXECUTE FUNCTION prevent_boundary_history_mutation();

-- -----------------------------------------------------------------------------
-- 3. Visits (Strictly Immutable Historical Records)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS visits (
    visit_id                    UUID PRIMARY KEY,
    farm_id                     UUID NOT NULL REFERENCES farms(farm_id) ON DELETE RESTRICT,
    visited_at                  TIMESTAMPTZ NOT NULL,
    recorded_by_user_id         UUID NOT NULL,
    recorded_by_name            TEXT NOT NULL,

    -- Optional visit location (never fabricate 0,0)
    latitude                    DOUBLE PRECISION CHECK (latitude IS NULL OR (latitude >= -90.0 AND latitude <= 90.0)),
    longitude                   DOUBLE PRECISION CHECK (longitude IS NULL OR (longitude >= -180.0 AND longitude <= 180.0)),
    location_geom               geometry(Point, 4326),
    gps_accuracy_meters         DOUBLE PRECISION CHECK (gps_accuracy_meters IS NULL OR gps_accuracy_meters >= 0.0),
    location_quality            TEXT CHECK (
                                    location_quality IS NULL OR location_quality IN (
                                        'EXACT',
                                        'GOOD_APPROXIMATE',
                                        'WEAK_APPROXIMATE',
                                        'APPROXIMATE_ONLY'
                                    )
                                ),
    location_captured_at        TIMESTAMPTZ,

    growth_stage                TEXT NOT NULL CHECK (
                                    growth_stage IN (
                                        'EMERGENCE',
                                        'VEGETATIVE',
                                        'TUBER_INITIATION',
                                        'TUBER_BULKING',
                                        'FLOWERING',
                                        'MATURATION',
                                        'SENESCENCE',
                                        'POST_HARVEST',
                                        'UNKNOWN'
                                    )
                                ),
    -- SymptomStatus is strictly separate from expert DiagnosisStatus
    symptom_status              TEXT NOT NULL CHECK (
                                    symptom_status IN (
                                        'NO_SYMPTOMS_OBSERVED',
                                        'SYMPTOMS_PRESENT',
                                        'UNCERTAIN'
                                    )
                                ),
    symptom_severity            TEXT CHECK (
                                    symptom_severity IS NULL OR symptom_severity IN (
                                        'NONE',
                                        'MILD',
                                        'MODERATE',
                                        'SEVERE',
                                        'CRITICAL',
                                        'UNKNOWN'
                                    )
                                ),
    -- Distinct scientific date: first symptom observation != visited_at
    first_symptom_observed_at   TIMESTAMPTZ,
    observation_source          TEXT NOT NULL CHECK (
                                    observation_source IN (
                                        'DIRECT_FIELD_INSPECTION',
                                        'FARMER_REPORT',
                                        'PHOTO_REVIEW',
                                        'SENSOR_ALERT',
                                        'OTHER'
                                    )
                                ),
    field_notes                 TEXT,

    -- Initial workflow review status preserved with visit snapshot
    review_status               TEXT NOT NULL DEFAULT 'PENDING_EXPERT_REVIEW' CHECK (
                                    review_status IN (
                                        'LOCAL_DRAFT',
                                        'PENDING_EXPERT_REVIEW',
                                        'UNDER_REVIEW',
                                        'INFO_REQUESTED',
                                        'PENDING_SYNC',
                                        'REVIEWED',
                                        'CLOSED'
                                    )
                                ),

    -- Synchronization metadata (client vs server timestamps kept separate)
    sync_status                 TEXT NOT NULL DEFAULT 'UPLOADED' CHECK (
                                    sync_status IN (
                                        'LOCAL_ONLY',
                                        'PENDING_UPLOAD',
                                        'UPLOADING',
                                        'UPLOADED',
                                        'FAILED',
                                        'CONFLICT'
                                    )
                                ),
    idempotency_key             TEXT,
    client_created_at           TIMESTAMPTZ,
    installation_id             UUID,
    server_received_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_by_user_id          UUID NOT NULL,

    CONSTRAINT visits_visit_farm_uniq UNIQUE (visit_id, farm_id),
    CONSTRAINT visits_lat_lon_pair_chk CHECK (
        (latitude IS NULL AND longitude IS NULL AND location_geom IS NULL) OR
        (latitude IS NOT NULL AND longitude IS NOT NULL AND location_geom IS NOT NULL)
    ),
    CONSTRAINT visits_location_srid_chk CHECK (
        location_geom IS NULL OR (
            ST_SRID(location_geom) = 4326 AND
            GeometryType(location_geom) = 'POINT' AND
            ST_X(location_geom) BETWEEN -180.0 AND 180.0 AND
            ST_Y(location_geom) BETWEEN -90.0 AND 90.0
        )
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_visits_idempotency_key
    ON visits (recorded_by_user_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_visits_farm_visited_at
    ON visits (farm_id, visited_at DESC);
CREATE INDEX IF NOT EXISTS idx_visits_recorded_by
    ON visits (recorded_by_user_id, visited_at DESC);
CREATE INDEX IF NOT EXISTS idx_visits_location_geom_gist
    ON visits USING GIST (location_geom) WHERE location_geom IS NOT NULL;

-- Hard immutability guarantee: earlier visits can NEVER be overwritten or deleted
CREATE OR REPLACE FUNCTION prevent_visit_mutation()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'visits are strictly immutable historical records (% blocked on visit_id=%)', TG_OP, OLD.visit_id;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_visits_immutable ON visits;
CREATE TRIGGER trg_visits_immutable
    BEFORE UPDATE OR DELETE ON visits
    FOR EACH ROW EXECUTE FUNCTION prevent_visit_mutation();

-- -----------------------------------------------------------------------------
-- 4. Visit Symptoms (Append-Only Observations Linked to Farm + Visit)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS visit_symptoms (
    symptom_id            UUID PRIMARY KEY,
    farm_id               UUID NOT NULL REFERENCES farms(farm_id) ON DELETE RESTRICT,
    visit_id              UUID NOT NULL,
    category              TEXT NOT NULL CHECK (
                              category IN (
                                  'LEAF_SPOTS',
                                  'WILT',
                                  'YELLOWING',
                                  'NECROSIS',
                                  'STEM_LESIONS',
                                  'TUBER_ROT',
                                  'TUBER_DISCOLORATION',
                                  'STUNTED_GROWTH',
                                  'MOSAIC_PATTERN',
                                  'INSECT_DAMAGE',
                                  'FUNGAL_GROWTH',
                                  'OTHER'
                              )
                          ),
    affected_part         TEXT,
    description           TEXT NOT NULL CHECK (char_length(btrim(description)) > 0),
    severity              TEXT CHECK (
                              severity IS NULL OR severity IN (
                                  'NONE',
                                  'MILD',
                                  'MODERATE',
                                  'SEVERE',
                                  'CRITICAL',
                                  'UNKNOWN'
                              )
                          ),
    notes                 TEXT,
    installation_id       UUID,
    observed_at           TIMESTAMPTZ,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    server_received_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_by_user_id    UUID NOT NULL,

    CONSTRAINT visit_symptoms_visit_farm_fk
        FOREIGN KEY (visit_id, farm_id) REFERENCES visits(visit_id, farm_id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_visit_symptoms_visit ON visit_symptoms (visit_id);
CREATE INDEX IF NOT EXISTS idx_visit_symptoms_farm ON visit_symptoms (farm_id);

CREATE OR REPLACE FUNCTION prevent_symptom_mutation()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'visit_symptoms are immutable historical observations (% blocked on symptom_id=%)', TG_OP, OLD.symptom_id;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_visit_symptoms_immutable ON visit_symptoms;
CREATE TRIGGER trg_visit_symptoms_immutable
    BEFORE UPDATE OR DELETE ON visit_symptoms
    FOR EACH ROW EXECUTE FUNCTION prevent_symptom_mutation();

-- -----------------------------------------------------------------------------
-- 5. Affected Areas (Multiple Spatial Polygons/Points per Visit)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS affected_areas (
    area_id                     UUID PRIMARY KEY,
    farm_id                     UUID NOT NULL REFERENCES farms(farm_id) ON DELETE RESTRICT,
    visit_id                    UUID NOT NULL,
    area_type                   TEXT NOT NULL CHECK (
                                    area_type IN (
                                        'DISEASE_FOCUS',
                                        'WILT_PATCH',
                                        'WATERLOGGING',
                                        'PEST_DAMAGE',
                                        'NUTRIENT_DEFICIENCY',
                                        'DRY_STRESS',
                                        'SUSPECTED_ZONE',
                                        'OTHER'
                                    )
                                ),
    geometry_type               TEXT NOT NULL CHECK (geometry_type IN ('POINT', 'POLYGON', 'MULTIPOLYGON')),
    raw_geojson                 TEXT NOT NULL CHECK (char_length(btrim(raw_geojson)) > 0),
    geom                        geometry(Geometry, 4326) NOT NULL,
    srid                        INTEGER NOT NULL DEFAULT 4326 CHECK (srid = 4326),
    is_geometry_valid           BOOLEAN NOT NULL,
    geometry_validation_reason  TEXT,

    server_area_hectares        DOUBLE PRECISION CHECK (server_area_hectares IS NULL OR server_area_hectares >= 0.0),
    server_centroid_lat         DOUBLE PRECISION CHECK (server_centroid_lat IS NULL OR (server_centroid_lat >= -90.0 AND server_centroid_lat <= 90.0)),
    server_centroid_lon         DOUBLE PRECISION CHECK (server_centroid_lon IS NULL OR (server_centroid_lon >= -180.0 AND server_centroid_lon <= 180.0)),
    client_area_hectares        DOUBLE PRECISION CHECK (client_area_hectares IS NULL OR client_area_hectares >= 0.0),

    geometry_quality            TEXT NOT NULL CHECK (
                                    geometry_quality IN (
                                        'EXACT',
                                        'GOOD_APPROXIMATE',
                                        'WEAK_APPROXIMATE',
                                        'APPROXIMATE_ONLY'
                                    )
                                ),
    captured_at                 TIMESTAMPTZ NOT NULL,
    description                 TEXT,
    notes                       TEXT,
    installation_id             UUID,
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    server_received_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_by_user_id          UUID NOT NULL,

    CONSTRAINT affected_areas_visit_farm_fk
        FOREIGN KEY (visit_id, farm_id) REFERENCES visits(visit_id, farm_id) ON DELETE RESTRICT,
    CONSTRAINT affected_areas_geom_type_srid_chk CHECK (
        ST_SRID(geom) = 4326 AND
        GeometryType(geom) IN ('POINT', 'POLYGON', 'MULTIPOLYGON')
    )
);

CREATE INDEX IF NOT EXISTS idx_affected_areas_visit ON affected_areas (visit_id);
CREATE INDEX IF NOT EXISTS idx_affected_areas_farm ON affected_areas (farm_id);
CREATE INDEX IF NOT EXISTS idx_affected_areas_geom_gist ON affected_areas USING GIST (geom);
CREATE INDEX IF NOT EXISTS idx_affected_areas_geog_gist ON affected_areas USING GIST ((geom::geography));

CREATE OR REPLACE FUNCTION prevent_affected_area_mutation()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'affected_areas are immutable historical records (% blocked on area_id=%)', TG_OP, OLD.area_id;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_affected_areas_immutable ON affected_areas;
CREATE TRIGGER trg_affected_areas_immutable
    BEFORE UPDATE OR DELETE ON affected_areas
    FOR EACH ROW EXECUTE FUNCTION prevent_affected_area_mutation();

-- -----------------------------------------------------------------------------
-- 6. Visit Review Status History (Append-Only; keeps visits rows immutable)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS visit_review_status_events (
    event_id            UUID PRIMARY KEY,
    visit_id            UUID NOT NULL REFERENCES visits(visit_id) ON DELETE RESTRICT,
    farm_id             UUID NOT NULL REFERENCES farms(farm_id) ON DELETE RESTRICT,
    previous_status     TEXT,
    new_status          TEXT NOT NULL CHECK (
                            new_status IN (
                                'LOCAL_DRAFT',
                                'PENDING_EXPERT_REVIEW',
                                'UNDER_REVIEW',
                                'INFO_REQUESTED',
                                'PENDING_SYNC',
                                'REVIEWED',
                                'CLOSED'
                            )
                        ),
    reason              TEXT,
    changed_by_user_id  UUID NOT NULL,
    changed_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT visit_review_events_visit_farm_fk
        FOREIGN KEY (visit_id, farm_id) REFERENCES visits(visit_id, farm_id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_visit_review_events_visit
    ON visit_review_status_events (visit_id, changed_at DESC);

COMMIT;
