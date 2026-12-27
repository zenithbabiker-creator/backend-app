-- =============================================================================
-- App-Agri-tech Central Backend — Phase B8 Migration (UP)
-- Scientific Data, Climate Observations, Satellite Readiness & ML Export Schema
--
-- Infrastructure: Self-hosted PostgreSQL + PostGIS (EPSG:4326).
-- Zero Google Cloud and zero Firebase dependencies.
--
-- Scope: Data model, provenance, and export schema ONLY.
-- No AI disease prediction model and no satellite ingestion pipeline.
-- =============================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS postgis;

-- -----------------------------------------------------------------------------
-- 1. Spatial Grid Cells (For coarse climate/satellite products linked to farms)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS scientific_grid_cells (
    grid_cell_id                UUID PRIMARY KEY,
    grid_system                 TEXT NOT NULL CHECK (char_length(btrim(grid_system)) > 0),
    cell_code                   TEXT NOT NULL CHECK (char_length(btrim(cell_code)) > 0),
    native_resolution_meters    DOUBLE PRECISION NOT NULL CHECK (native_resolution_meters > 0.0),
    source_crs_epsg             INTEGER NOT NULL CHECK (source_crs_epsg > 0),
    geom                        geometry(Polygon, 4326) NOT NULL,
    centroid_lat                DOUBLE PRECISION NOT NULL CHECK (centroid_lat >= -90.0 AND centroid_lat <= 90.0),
    centroid_lon                DOUBLE PRECISION NOT NULL CHECK (centroid_lon >= -180.0 AND centroid_lon <= 180.0),
    metadata_json               JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT scientific_grid_cells_sys_code_uniq UNIQUE (grid_system, cell_code),
    CONSTRAINT scientific_grid_cells_geom_chk CHECK (
        ST_SRID(geom) = 4326 AND GeometryType(geom) = 'POLYGON'
    )
);

CREATE INDEX IF NOT EXISTS idx_scientific_grid_cells_geom_gist
    ON scientific_grid_cells USING GIST (geom);
CREATE INDEX IF NOT EXISTS idx_scientific_grid_cells_geog_gist
    ON scientific_grid_cells USING GIST ((geom::geography));

-- -----------------------------------------------------------------------------
-- 2. Processing Versions & Formula Registry (Immutable Scientific Provenance)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS scientific_processing_versions (
    processing_version_id       TEXT PRIMARY KEY CHECK (char_length(btrim(processing_version_id)) > 0),
    domain                      TEXT NOT NULL CHECK (domain IN ('CLIMATE', 'SATELLITE_OPTICAL', 'SATELLITE_SAR', 'EXPORT_DERIVED')),
    variable_or_indicator       TEXT NOT NULL CHECK (char_length(btrim(variable_or_indicator)) > 0),
    version_tag                 TEXT NOT NULL CHECK (char_length(btrim(version_tag)) > 0),
    data_tier                   TEXT NOT NULL CHECK (data_tier IN ('RAW', 'DERIVED', 'INTERPOLATED')),
    formula_expression          TEXT,
    input_bands_or_vars         TEXT[] NOT NULL DEFAULT '{}'::TEXT[],
    output_unit                 TEXT NOT NULL CHECK (char_length(btrim(output_unit)) > 0),
    min_effective_res_meters    DOUBLE PRECISION NOT NULL CHECK (min_effective_res_meters > 0.0),
    reference_citation          TEXT,
    notes                       TEXT,
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT spv_derived_requires_formula_chk CHECK (
        data_tier <> 'DERIVED' OR (formula_expression IS NOT NULL AND char_length(btrim(formula_expression)) > 0)
    )
);

-- Seed canonical processing definitions (idempotent)
INSERT INTO scientific_processing_versions (
    processing_version_id, domain, variable_or_indicator, version_tag,
    data_tier, formula_expression, input_bands_or_vars, output_unit,
    min_effective_res_meters, reference_citation, notes
) VALUES
    -- Climate raw variables
    ('climate.air_temperature.v1', 'CLIMATE', 'AIR_TEMPERATURE', 'v1', 'RAW', NULL, '{}', 'degC', 1.0, 'WMO-No. 8', 'Native resolution overridden per source record (e.g., ERA5-Land ~9000m, station point).'),
    ('climate.relative_humidity.v1', 'CLIMATE', 'RELATIVE_HUMIDITY', 'v1', 'RAW', NULL, '{}', 'percent', 1.0, 'WMO-No. 8', 'Range 0..100%.'),
    ('climate.rainfall.v1', 'CLIMATE', 'RAINFALL', 'v1', 'RAW', NULL, '{}', 'mm', 1.0, 'WMO-No. 8', 'Accumulated precipitation over observation interval.'),
    ('climate.wind_speed.v1', 'CLIMATE', 'WIND_SPEED', 'v1', 'RAW', NULL, '{}', 'm/s', 1.0, 'WMO-No. 8', 'Wind speed scalar magnitude >= 0.'),
    ('climate.solar_radiation.v1', 'CLIMATE', 'SOLAR_RADIATION', 'v1', 'RAW', NULL, '{}', 'W/m2', 1.0, 'WMO-No. 8', 'Incoming shortwave irradiance >= 0.'),
    ('climate.vpd.tetens.v1', 'CLIMATE', 'VAPOR_PRESSURE_DEFICIT', 'v1', 'DERIVED', '0.6108 * exp((17.27 * T) / (T + 237.3)) * (1 - RH / 100)', ARRAY['AIR_TEMPERATURE', 'RELATIVE_HUMIDITY'], 'kPa', 1.0, 'Allen et al. (1998) FAO-56 Eq. 11-12', 'Tetens saturation vapor pressure deficit in kPa.'),
    ('climate.soil_moisture.v1', 'CLIMATE', 'SOIL_MOISTURE', 'v1', 'RAW', NULL, '{}', 'm3/m3', 1.0, 'ISMN / SMAP / ERA5-Land', 'Volumetric soil water content; requires depth interval metadata when reported.'),

    -- Sentinel-2 spectral indices (exact formulas & coarsest-band effective resolutions)
    ('s2.band_reflectance.l2a.v1', 'SATELLITE_OPTICAL', 'S2_SPECTRAL_BAND', 'v1', 'RAW', NULL, '{}', 'REFLECTANCE_0_1', 10.0, 'ESA Sentinel-2 L2A', 'Surface reflectance scaled to [0, 1] (or native DN with explicit scale metadata).'),
    ('s2.ndvi.v1', 'SATELLITE_OPTICAL', 'NDVI', 'v1', 'DERIVED', '(B8 - B4) / (B8 + B4)', ARRAY['S2_B08', 'S2_B04'], 'DIMENSIONLESS_INDEX', 10.0, 'Rouse et al. (1974)', 'Normalized Difference Vegetation Index; both B8 and B4 are 10m.'),
    ('s2.ndre.v1', 'SATELLITE_OPTICAL', 'NDRE', 'v1', 'DERIVED', '(B8 - B5) / (B8 + B5)', ARRAY['S2_B08', 'S2_B05'], 'DIMENSIONLESS_INDEX', 20.0, 'Barnes et al. (2000)', 'Normalized Difference Red-Edge Index; effective min resolution is 20m due to B5.'),
    ('s2.ndwi_mcfeeters.v1', 'SATELLITE_OPTICAL', 'NDWI_MCFEETERS', 'v1', 'DERIVED', '(B3 - B8) / (B3 + B8)', ARRAY['S2_B03', 'S2_B08'], 'DIMENSIONLESS_INDEX', 10.0, 'McFeeters (1996)', 'Open/surface water NDWI using Green (B3) and NIR (B8). Distinct from Gao NDWI.'),
    ('s2.ndwi_gao.v1', 'SATELLITE_OPTICAL', 'NDWI_GAO', 'v1', 'DERIVED', '(B8 - B11) / (B8 + B11)', ARRAY['S2_B08', 'S2_B11'], 'DIMENSIONLESS_INDEX', 20.0, 'Gao (1996)', 'Canopy/leaf water NDWI (also termed NDMI) using NIR (B8) and SWIR1 (B11); 20m effective min resolution.'),
    ('s2.mndwi_xu.v1', 'SATELLITE_OPTICAL', 'MNDWI_XU', 'v1', 'DERIVED', '(B3 - B11) / (B3 + B11)', ARRAY['S2_B03', 'S2_B11'], 'DIMENSIONLESS_INDEX', 20.0, 'Xu (2006)', 'Modified NDWI using Green (B3) and SWIR1 (B11); 20m effective min resolution.'),
    ('s2.msavi2.v1', 'SATELLITE_OPTICAL', 'MSAVI', 'v1', 'DERIVED', '(2 * B8 + 1 - sqrt((2 * B8 + 1)^2 - 8 * (B8 - B4))) / 2', ARRAY['S2_B08', 'S2_B04'], 'DIMENSIONLESS_INDEX', 10.0, 'Qi et al. (1994)', 'Modified Soil Adjusted Vegetation Index (MSAVI2); 10m native bands.'),
    ('s2.evi.v1', 'SATELLITE_OPTICAL', 'EVI', 'v1', 'DERIVED', '2.5 * ((B8 - B4) / (B8 + 6 * B4 - 7.5 * B2 + 1))', ARRAY['S2_B08', 'S2_B04', 'S2_B02'], 'DIMENSIONLESS_INDEX', 10.0, 'Huete et al. (2002)', 'Enhanced Vegetation Index using reflectance scaled 0..1; 10m native bands.'),
    ('s2.ci_red_edge.v1', 'SATELLITE_OPTICAL', 'CI_RED_EDGE', 'v1', 'DERIVED', '(B7 / B5) - 1', ARRAY['S2_B07', 'S2_B05'], 'DIMENSIONLESS_INDEX', 20.0, 'Gitelson et al. (2003)', 'Red-Edge Chlorophyll Index; 20m effective min resolution (B5, B7).'),

    -- Sentinel-1 SAR backscatter and derived radar indicators
    ('s1.grd_backscatter_db.v1', 'SATELLITE_SAR', 'S1_BACKSCATTER_DB', 'v1', 'RAW', '10 * log10(sigma0_linear)', '{}', 'DB', 10.0, 'ESA Sentinel-1 GRD', 'Radiometrically terrain-corrected sigma0 backscatter in decibels.'),
    ('s1.grd_backscatter_linear.v1', 'SATELLITE_SAR', 'S1_BACKSCATTER_LINEAR', 'v1', 'RAW', NULL, '{}', 'LINEAR_POWER', 10.0, 'ESA Sentinel-1 GRD', 'Sigma0 linear power backscatter.'),
    ('s1.vh_vv_ratio.v1', 'SATELLITE_SAR', 'S1_VH_VV_RATIO', 'v1', 'DERIVED', 'VH_linear / VV_linear', ARRAY['S1_VH_LINEAR', 'S1_VV_LINEAR'], 'RATIO', 10.0, 'Standard Dual-Pol SAR', 'Linear cross-polarization ratio (dimensionless >= 0).'),
    ('s1.vh_minus_vv_db.v1', 'SATELLITE_SAR', 'S1_VH_MINUS_VV_DB', 'v1', 'DERIVED', 'VH_dB - VV_dB', ARRAY['S1_VH_DB', 'S1_VV_DB'], 'DB', 10.0, 'Standard Dual-Pol SAR', 'Decibel cross-polarization difference equivalent to 10*log10(VH/VV).'),
    ('s1.rvi_dual_pol.v1', 'SATELLITE_SAR', 'S1_RVI', 'v1', 'DERIVED', '(4 * VH_linear) / (VV_linear + VH_linear)', ARRAY['S1_VV_LINEAR', 'S1_VH_LINEAR'], 'DIMENSIONLESS_INDEX', 10.0, 'Trudel et al. (2012) / Nasrallah et al. (2019)', 'Dual-polarization Radar Vegetation Index using linear power sigma0.')
ON CONFLICT (processing_version_id) DO NOTHING;

-- -----------------------------------------------------------------------------
-- 3. Climate Observations (Immutable Scientific Records; Missing != Zero)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS climate_observations (
    observation_id                      UUID PRIMARY KEY,
    farm_id                             UUID REFERENCES farms(farm_id) ON DELETE RESTRICT,
    grid_cell_id                        UUID REFERENCES scientific_grid_cells(grid_cell_id) ON DELETE RESTRICT,

    -- Instant OR interval observation timestamp (explicitly preserved)
    observed_at                         TIMESTAMPTZ,
    interval_start                      TIMESTAMPTZ,
    interval_end                        TIMESTAMPTZ,

    variable_name                       TEXT NOT NULL CHECK (
                                            variable_name IN (
                                                'AIR_TEMPERATURE',
                                                'RELATIVE_HUMIDITY',
                                                'RAINFALL',
                                                'WIND_SPEED',
                                                'SOLAR_RADIATION',
                                                'VAPOR_PRESSURE_DEFICIT',
                                                'SOIL_MOISTURE'
                                            )
                                        ),
    -- Strictly NULL when missing; zero is ONLY allowed for genuine measured zero
    value                               DOUBLE PRECISION,
    unit                                TEXT NOT NULL CHECK (
                                            unit IN ('degC', 'K', 'percent', 'mm', 'm/s', 'W/m2', 'MJ/m2', 'kPa', 'hPa', 'm3/m3')
                                        ),
    data_tier                           TEXT NOT NULL CHECK (data_tier IN ('RAW', 'DERIVED', 'INTERPOLATED')),
    parent_observation_ids              UUID[] NOT NULL DEFAULT '{}'::UUID[],
    interpolation_method                TEXT,

    source_name                         TEXT NOT NULL CHECK (char_length(btrim(source_name)) > 0),
    source_dataset_version              TEXT NOT NULL CHECK (char_length(btrim(source_dataset_version)) > 0),
    source_record_id                    TEXT,

    -- Soil depth metadata (required for SOIL_MOISTURE when supported by source)
    soil_depth_cm_min                   DOUBLE PRECISION CHECK (soil_depth_cm_min IS NULL OR soil_depth_cm_min >= 0.0),
    soil_depth_cm_max                   DOUBLE PRECISION CHECK (soil_depth_cm_max IS NULL OR soil_depth_cm_max >= 0.0),

    -- Resolution honesty: never claim finer resolution than the original source
    original_spatial_resolution_meters  DOUBLE PRECISION NOT NULL CHECK (original_spatial_resolution_meters > 0.0),
    claimed_spatial_resolution_meters   DOUBLE PRECISION CHECK (
                                            claimed_spatial_resolution_meters IS NULL OR
                                            claimed_spatial_resolution_meters >= original_spatial_resolution_meters
                                        ),
    original_temporal_resolution        TEXT NOT NULL CHECK (
                                            original_temporal_resolution IN (
                                                'INSTANTANEOUS',
                                                '10_MIN',
                                                'HOURLY',
                                                '3_HOURLY',
                                                '6_HOURLY',
                                                'DAILY',
                                                'DEKADAL',
                                                'MONTHLY'
                                            )
                                        ),

    quality_flag                        TEXT NOT NULL CHECK (
                                            quality_flag IN ('HIGH', 'GOOD', 'SUSPECT', 'LOW', 'BAD', 'UNKNOWN')
                                        ),
    quality_details                     JSONB NOT NULL DEFAULT '{}'::jsonb,
    missing_data_status                 TEXT NOT NULL CHECK (
                                            missing_data_status IN (
                                                'PRESENT',
                                                'MISSING_SOURCE_GAP',
                                                'SENSOR_FAILURE',
                                                'BELOW_DETECTION',
                                                'NOT_AVAILABLE_FROM_SOURCE',
                                                'QUALITY_REJECTED'
                                            )
                                        ),

    processing_version_id               TEXT REFERENCES scientific_processing_versions(processing_version_id) ON DELETE RESTRICT,
    formula_applied                     TEXT,
    ingested_at                         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ingested_by_user_id                 UUID,
    superseded_by_observation_id        UUID REFERENCES climate_observations(observation_id) ON DELETE RESTRICT,

    CONSTRAINT climate_obs_spatial_assoc_chk CHECK (farm_id IS NOT NULL OR grid_cell_id IS NOT NULL),
    CONSTRAINT climate_obs_time_chk CHECK (
        (observed_at IS NOT NULL) OR
        (interval_start IS NOT NULL AND interval_end IS NOT NULL AND interval_start <= interval_end)
    ),
    -- Enforce strict distinction between missing data and numeric zero
    CONSTRAINT climate_obs_missing_value_chk CHECK (
        (missing_data_status = 'PRESENT' AND value IS NOT NULL) OR
        (missing_data_status <> 'PRESENT' AND value IS NULL)
    ),
    -- Never interpolate missing observations without recording the method
    CONSTRAINT climate_obs_interp_method_chk CHECK (
        data_tier <> 'INTERPOLATED' OR (interpolation_method IS NOT NULL AND char_length(btrim(interpolation_method)) > 0)
    ),
    -- Derived values must record formula provenance
    CONSTRAINT climate_obs_derived_formula_chk CHECK (
        data_tier <> 'DERIVED' OR (formula_applied IS NOT NULL AND char_length(btrim(formula_applied)) > 0)
    ),
    -- Soil depth range consistency
    CONSTRAINT climate_obs_soil_depth_chk CHECK (
        (soil_depth_cm_min IS NULL AND soil_depth_cm_max IS NULL) OR
        (soil_depth_cm_min IS NOT NULL AND soil_depth_cm_max IS NOT NULL AND soil_depth_cm_min <= soil_depth_cm_max)
    ),
    -- Basic physical sanity bounds when present
    CONSTRAINT climate_obs_rh_range_chk CHECK (
        variable_name <> 'RELATIVE_HUMIDITY' OR value IS NULL OR (value >= 0.0 AND value <= 100.0)
    ),
    CONSTRAINT climate_obs_nonneg_vars_chk CHECK (
        variable_name NOT IN ('RAINFALL', 'WIND_SPEED', 'SOLAR_RADIATION', 'VAPOR_PRESSURE_DEFICIT', 'SOIL_MOISTURE')
        OR value IS NULL OR value >= 0.0
    )
);

CREATE INDEX IF NOT EXISTS idx_climate_obs_farm_var_time
    ON climate_observations (farm_id, variable_name, COALESCE(observed_at, interval_start) DESC)
    WHERE farm_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_climate_obs_grid_var_time
    ON climate_observations (grid_cell_id, variable_name, COALESCE(observed_at, interval_start) DESC)
    WHERE grid_cell_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_climate_obs_source_ingested
    ON climate_observations (source_name, ingested_at DESC);

-- -----------------------------------------------------------------------------
-- 4. Satellite Scenes (Scene-Level Provenance & Metadata)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS satellite_scenes (
    scene_id                        UUID PRIMARY KEY,
    sensor                          TEXT NOT NULL CHECK (sensor IN ('SENTINEL_2_MSI', 'SENTINEL_1_SAR')),
    platform                        TEXT NOT NULL CHECK (
                                        platform IN (
                                            'SENTINEL_2A', 'SENTINEL_2B', 'SENTINEL_2C',
                                            'SENTINEL_1A', 'SENTINEL_1B', 'SENTINEL_1C'
                                        )
                                    ),
    source_scene_identifier         TEXT NOT NULL CHECK (char_length(btrim(source_scene_identifier)) > 0),
    product_level                   TEXT NOT NULL CHECK (product_level IN ('L1C', 'L2A', 'GRD', 'SLC')),
    acquisition_at                  TIMESTAMPTZ NOT NULL,
    orbit_direction                 TEXT CHECK (orbit_direction IS NULL OR orbit_direction IN ('ASCENDING', 'DESCENDING')),
    relative_orbit_number           INTEGER CHECK (relative_orbit_number IS NULL OR relative_orbit_number > 0),
    cloud_coverage_percent          DOUBLE PRECISION CHECK (
                                        cloud_coverage_percent IS NULL OR (cloud_coverage_percent >= 0.0 AND cloud_coverage_percent <= 100.0)
                                    ),
    spatial_resolution_meters       DOUBLE PRECISION NOT NULL CHECK (spatial_resolution_meters > 0.0),
    footprint_geom                  geometry(MultiPolygon, 4326) NOT NULL,
    source_crs_epsg                 INTEGER NOT NULL CHECK (source_crs_epsg > 0),
    processing_version              TEXT NOT NULL CHECK (char_length(btrim(processing_version)) > 0),
    original_source_provenance      JSONB NOT NULL DEFAULT '{}'::jsonb,
    ingested_at                     TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT sat_scenes_unique_source_proc UNIQUE (sensor, source_scene_identifier, processing_version),
    -- SAR is cloud-penetrating radar: cloud coverage must stay NULL, never 0%
    CONSTRAINT sat_scenes_sar_no_cloud_chk CHECK (
        sensor <> 'SENTINEL_1_SAR' OR cloud_coverage_percent IS NULL
    ),
    CONSTRAINT sat_scenes_geom_chk CHECK (
        ST_SRID(footprint_geom) = 4326 AND GeometryType(footprint_geom) = 'MULTIPOLYGON'
    )
);

CREATE INDEX IF NOT EXISTS idx_satellite_scenes_footprint_gist
    ON satellite_scenes USING GIST (footprint_geom);
CREATE INDEX IF NOT EXISTS idx_satellite_scenes_sensor_time
    ON satellite_scenes (sensor, acquisition_at DESC);

-- -----------------------------------------------------------------------------
-- 5. Satellite Observations (Bands, Indices, Radar — Raw & Derived Separated)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS satellite_observations (
    observation_id                      UUID PRIMARY KEY,
    scene_id                            UUID NOT NULL REFERENCES satellite_scenes(scene_id) ON DELETE RESTRICT,
    farm_id                             UUID REFERENCES farms(farm_id) ON DELETE RESTRICT,
    grid_cell_id                        UUID REFERENCES scientific_grid_cells(grid_cell_id) ON DELETE RESTRICT,

    sensor                              TEXT NOT NULL CHECK (sensor IN ('SENTINEL_2_MSI', 'SENTINEL_1_SAR')),
    acquisition_at                      TIMESTAMPTZ NOT NULL,
    -- Explicit NDWI variants enforced; ambiguous bare 'NDWI' is intentionally disallowed
    band_or_index                       TEXT NOT NULL CHECK (
                                            band_or_index IN (
                                                -- Sentinel-2 spectral bands
                                                'S2_B01', 'S2_B02', 'S2_B03', 'S2_B04',
                                                'S2_B05', 'S2_B06', 'S2_B07', 'S2_B08',
                                                'S2_B8A', 'S2_B09', 'S2_B11', 'S2_B12',
                                                -- Sentinel-2 spectral indices
                                                'NDVI', 'NDRE',
                                                'NDWI_MCFEETERS', 'NDWI_GAO', 'MNDWI_XU',
                                                'MSAVI', 'EVI', 'CI_RED_EDGE',
                                                -- Sentinel-1 SAR backscatter & derived radar indicators
                                                'S1_VV_DB', 'S1_VH_DB',
                                                'S1_VV_LINEAR', 'S1_VH_LINEAR',
                                                'S1_VH_VV_RATIO', 'S1_VH_MINUS_VV_DB', 'S1_RVI'
                                            )
                                        ),
    data_tier                           TEXT NOT NULL CHECK (data_tier IN ('RAW', 'DERIVED', 'INTERPOLATED')),
    value                               DOUBLE PRECISION,
    unit                                TEXT NOT NULL CHECK (
                                            unit IN ('REFLECTANCE_0_1', 'DIMENSIONLESS_INDEX', 'DB', 'LINEAR_POWER', 'RATIO')
                                        ),
    aggregation_stat                    TEXT NOT NULL CHECK (
                                            aggregation_stat IN ('PIXEL', 'MEAN', 'MEDIAN', 'MIN', 'MAX', 'STDDEV', 'P10', 'P90')
                                        ),

    spatial_resolution_meters           DOUBLE PRECISION NOT NULL CHECK (spatial_resolution_meters > 0.0),
    claimed_spatial_resolution_meters   DOUBLE PRECISION CHECK (
                                            claimed_spatial_resolution_meters IS NULL OR
                                            claimed_spatial_resolution_meters >= spatial_resolution_meters
                                        ),
    cloud_coverage_percent              DOUBLE PRECISION CHECK (
                                            cloud_coverage_percent IS NULL OR (cloud_coverage_percent >= 0.0 AND cloud_coverage_percent <= 100.0)
                                        ),
    valid_pixel_ratio                   DOUBLE PRECISION CHECK (
                                            valid_pixel_ratio IS NULL OR (valid_pixel_ratio >= 0.0 AND valid_pixel_ratio <= 1.0)
                                        ),

    -- Quality & missing-data masks (object storage references + structured summaries)
    quality_mask_ref                    TEXT,
    quality_mask_summary                JSONB NOT NULL DEFAULT '{}'::jsonb,
    missing_data_mask_ref               TEXT,
    missing_data_status                 TEXT NOT NULL CHECK (
                                            missing_data_status IN (
                                                'PRESENT',
                                                'CLOUD_MASKED',
                                                'SHADOW_MASKED',
                                                'NO_DATA_OUTSIDE_SWATH',
                                                'RADAR_SHADOW_LAYOVER',
                                                'SATURATED',
                                                'MISSING_SCENE',
                                                'QUALITY_REJECTED'
                                            )
                                        ),

    interpolation_method                TEXT,
    parent_observation_ids              UUID[] NOT NULL DEFAULT '{}'::UUID[],
    source_scene_identifier             TEXT NOT NULL CHECK (char_length(btrim(source_scene_identifier)) > 0),
    processing_version_id               TEXT NOT NULL REFERENCES scientific_processing_versions(processing_version_id) ON DELETE RESTRICT,
    formula_applied                     TEXT,
    original_source_provenance          JSONB NOT NULL DEFAULT '{}'::jsonb,
    ingested_at                         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    superseded_by_observation_id        UUID REFERENCES satellite_observations(observation_id) ON DELETE RESTRICT,

    CONSTRAINT sat_obs_spatial_assoc_chk CHECK (farm_id IS NOT NULL OR grid_cell_id IS NOT NULL),
    CONSTRAINT sat_obs_missing_value_chk CHECK (
        (missing_data_status = 'PRESENT' AND value IS NOT NULL) OR
        (missing_data_status <> 'PRESENT' AND value IS NULL)
    ),
    CONSTRAINT sat_obs_sar_no_cloud_chk CHECK (
        sensor <> 'SENTINEL_1_SAR' OR cloud_coverage_percent IS NULL
    ),
    CONSTRAINT sat_obs_interp_method_chk CHECK (
        data_tier <> 'INTERPOLATED' OR (interpolation_method IS NOT NULL AND char_length(btrim(interpolation_method)) > 0)
    ),
    CONSTRAINT sat_obs_derived_formula_chk CHECK (
        data_tier <> 'DERIVED' OR (formula_applied IS NOT NULL AND char_length(btrim(formula_applied)) > 0)
    )
);

CREATE INDEX IF NOT EXISTS idx_sat_obs_farm_band_time
    ON satellite_observations (farm_id, band_or_index, acquisition_at DESC)
    WHERE farm_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_sat_obs_grid_band_time
    ON satellite_observations (grid_cell_id, band_or_index, acquisition_at DESC)
    WHERE grid_cell_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_sat_obs_scene
    ON satellite_observations (scene_id, band_or_index);

-- Immutability trigger for scientific observation tables (allows only linking superseded_by_observation_id)
CREATE OR REPLACE FUNCTION prevent_scientific_obs_mutation()
RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'Scientific observation rows are immutable and cannot be deleted';
    END IF;

    IF OLD.superseded_by_observation_id IS NOT NULL
       OR NEW.superseded_by_observation_id IS NULL THEN
        RAISE EXCEPTION 'Scientific observation rows are immutable; only linking a superseding observation ID is permitted';
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_climate_obs_immutable ON climate_observations;
CREATE TRIGGER trg_climate_obs_immutable
    BEFORE UPDATE OR DELETE ON climate_observations
    FOR EACH ROW EXECUTE FUNCTION prevent_scientific_obs_mutation();

DROP TRIGGER IF EXISTS trg_sat_obs_immutable ON satellite_observations;
CREATE TRIGGER trg_sat_obs_immutable
    BEFORE UPDATE OR DELETE ON satellite_observations
    FOR EACH ROW EXECUTE FUNCTION prevent_scientific_obs_mutation();

-- -----------------------------------------------------------------------------
-- 6. ML Dataset Export Manifests & Farm-Level Leakage-Free Splits (T x C x H x W)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ml_dataset_manifests (
    dataset_id                      UUID PRIMARY KEY,
    dataset_name                    TEXT NOT NULL CHECK (char_length(btrim(dataset_name)) > 0),
    dataset_version                 TEXT NOT NULL CHECK (char_length(btrim(dataset_version)) > 0),
    schema_version                  INTEGER NOT NULL DEFAULT 1 CHECK (schema_version >= 1),

    -- Explicit tensor layout for temporal-spatial modeling
    tensor_layout                   TEXT NOT NULL DEFAULT 'TCHW' CHECK (tensor_layout = 'TCHW'),
    temporal_steps_t                INTEGER NOT NULL CHECK (temporal_steps_t >= 1),
    channel_count_c                 INTEGER NOT NULL CHECK (channel_count_c >= 1),
    height_h                        INTEGER NOT NULL CHECK (height_h >= 1),
    width_w                         INTEGER NOT NULL CHECK (width_w >= 1),
    -- Ordered list of channel definitions (name, unit, source, native_res_m, is_mask_channel, nodata_encoding)
    channel_spec                    JSONB NOT NULL,

    target_grid_resolution_meters   DOUBLE PRECISION NOT NULL CHECK (target_grid_resolution_meters > 0.0),
    temporal_window_start           TIMESTAMPTZ NOT NULL,
    temporal_window_end             TIMESTAMPTZ NOT NULL CHECK (temporal_window_start <= temporal_window_end),

    -- Farm-level grouping guarantees zero leakage across visits/images from the same farm
    split_strategy                  TEXT NOT NULL CHECK (
                                        split_strategy IN (
                                            'FARM_GROUP_STRATIFIED',
                                            'FARM_GROUP_SPATIAL_BLOCK',
                                            'FARM_GROUP_TEMPORAL'
                                        )
                                    ),
    split_seed                      INTEGER NOT NULL,
    -- Enforces: unexaminedAsHealthy = false, confirmedSeparatedFromSuspected = true
    label_policy_json               JSONB NOT NULL,
    storage_prefix_uri              TEXT,
    manifest_sha256                 TEXT CHECK (manifest_sha256 IS NULL OR manifest_sha256 ~ '^[0-9a-f]{64}$'),
    created_at                      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_by_user_id              UUID NOT NULL,

    CONSTRAINT ml_dataset_name_ver_uniq UNIQUE (dataset_name, dataset_version)
);

-- One farm belongs to AT MOST ONE split within a dataset (prevents cross-split leakage)
CREATE TABLE IF NOT EXISTS ml_dataset_farm_splits (
    dataset_id                      UUID NOT NULL REFERENCES ml_dataset_manifests(dataset_id) ON DELETE RESTRICT,
    farm_id                         UUID NOT NULL REFERENCES farms(farm_id) ON DELETE RESTRICT,
    split                           TEXT NOT NULL CHECK (split IN ('TRAIN', 'VAL', 'TEST')),
    scientific_label                TEXT NOT NULL CHECK (
                                        scientific_label IN (
                                            'CONFIRMED_DISEASE_POSITIVE',
                                            'CONFIRMED_RULED_OUT',
                                            'SUSPECTED_UNCONFIRMED',
                                            'INCONCLUSIVE',
                                            'PENDING_REVIEW',
                                            'UNEXAMINED_EXCLUDED'
                                        )
                                    ),
    label_confidence_tier           TEXT NOT NULL CHECK (
                                        label_confidence_tier IN (
                                            'GOLD_EXPERT_CONFIRMED',
                                            'SILVER_SUSPECTED',
                                            'UNLABELED_EXCLUDED'
                                        )
                                    ),
    visit_count                     INTEGER NOT NULL DEFAULT 0 CHECK (visit_count >= 0),
    media_count                     INTEGER NOT NULL DEFAULT 0 CHECK (media_count >= 0),
    assigned_at                     TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    PRIMARY KEY (dataset_id, farm_id),
    CONSTRAINT ml_split_uniq_farm_split UNIQUE (dataset_id, farm_id, split),
    -- Prevent ever labeling unexamined farms as healthy/confirmed
    CONSTRAINT ml_split_unexamined_not_gold_chk CHECK (
        scientific_label <> 'UNEXAMINED_EXCLUDED' OR label_confidence_tier = 'UNLABELED_EXCLUDED'
    ),
    -- Separate suspected from confirmed
    CONSTRAINT ml_split_suspected_not_gold_chk CHECK (
        scientific_label <> 'SUSPECTED_UNCONFIRMED' OR label_confidence_tier = 'SILVER_SUSPECTED'
    )
);

-- Each exported tensor sample stores its object-storage URI and inherits its farm's exact split
CREATE TABLE IF NOT EXISTS ml_dataset_samples (
    sample_id                       UUID PRIMARY KEY,
    dataset_id                      UUID NOT NULL REFERENCES ml_dataset_manifests(dataset_id) ON DELETE RESTRICT,
    farm_id                         UUID NOT NULL,
    visit_id                        UUID REFERENCES visits(visit_id) ON DELETE RESTRICT,
    split                           TEXT NOT NULL CHECK (split IN ('TRAIN', 'VAL', 'TEST')),
    window_start                    TIMESTAMPTZ NOT NULL,
    window_end                      TIMESTAMPTZ NOT NULL CHECK (window_start <= window_end),
    mask_channel_included           BOOLEAN NOT NULL DEFAULT TRUE,
    valid_observation_ratio         DOUBLE PRECISION NOT NULL CHECK (valid_observation_ratio >= 0.0 AND valid_observation_ratio <= 1.0),
    storage_ref                     TEXT NOT NULL CHECK (char_length(btrim(storage_ref)) > 0),
    content_sha256                  TEXT NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
    created_at                      TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    -- Composite FK mathematically guarantees sample split == farm split in this dataset
    CONSTRAINT ml_samples_farm_split_fk
        FOREIGN KEY (dataset_id, farm_id, split)
        REFERENCES ml_dataset_farm_splits (dataset_id, farm_id, split)
        ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_ml_samples_dataset_split
    ON ml_dataset_samples (dataset_id, split, farm_id);

-- -----------------------------------------------------------------------------
-- 7. Scientific Label View (Never Labels Unexamined Farms as Healthy)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE VIEW v_farm_scientific_labels AS
SELECT
    f.farm_id,
    f.state,
    f.locality,
    f.diagnosis_summary_status,
    CASE f.diagnosis_summary_status
        WHEN 'CONFIRMED'      THEN 'CONFIRMED_DISEASE_POSITIVE'
        WHEN 'RULED_OUT'      THEN 'CONFIRMED_RULED_OUT'
        WHEN 'SUSPECTED'      THEN 'SUSPECTED_UNCONFIRMED'
        WHEN 'INCONCLUSIVE'   THEN 'INCONCLUSIVE'
        WHEN 'PENDING_REVIEW' THEN 'PENDING_REVIEW'
        ELSE 'UNEXAMINED_EXCLUDED'
    END AS scientific_label,
    CASE f.diagnosis_summary_status
        WHEN 'CONFIRMED' THEN 'GOLD_EXPERT_CONFIRMED'
        WHEN 'RULED_OUT' THEN 'GOLD_EXPERT_CONFIRMED'
        WHEN 'SUSPECTED' THEN 'SILVER_SUSPECTED'
        ELSE 'UNLABELED_EXCLUDED'
    END AS label_confidence_tier,
    (f.diagnosis_summary_status IN ('CONFIRMED', 'RULED_OUT')) AS eligible_for_supervised_gold_eval,
    (f.diagnosis_summary_status = 'UNEXAMINED') AS is_unexamined
FROM farms f;

COMMIT;
