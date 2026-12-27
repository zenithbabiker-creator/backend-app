# Backend Phase B8 — Scientific Data, Climate & Satellite Readiness

## Final Verdict

**`BLOCKED` — Live Self-Hosted PostgreSQL/PostGIS Runtime Not Running in Container**

> **Infrastructure Constraint:** Zero Google Cloud and zero Firebase dependencies are used anywhere in this project. All schemas target **self-hosted PostgreSQL 16 + PostGIS** and self-hosted S3-compatible object storage for exported tensor bundles.

> **Scope Boundary:** No AI disease prediction model, no ML inference endpoint, and no satellite ingestion pipeline were built in this phase.

All Phase B8 schema migrations, canonical formula/provenance definitions, scientific integrity validators, diagnosis label mappings, `T × C × H × W` dataset export manifest design, farm-level leakage-free split enforcement, and offline validation tests are implemented and verified. Because no live PostgreSQL/PostGIS server runs in this container, `0004_phase_b8_scientific_readiness.sql` and its immutability/check triggers could not be executed against a live database engine.

## 1. Climate Observations Schema (`climate_observations`)

- **Supported variables:** `AIR_TEMPERATURE`, `RELATIVE_HUMIDITY`, `RAINFALL`, `WIND_SPEED`, `SOLAR_RADIATION`, `VAPOR_PRESSURE_DEFICIT` (Tetens FAO-56 Eq. 11–12), `SOIL_MOISTURE` (with optional `soil_depth_cm_min`/`soil_depth_cm_max`).
- **Spatial & temporal association:** Associated with either `farm_id` or `grid_cell_id` (`scientific_grid_cells`, EPSG:4326 Polygon with native resolution and source CRS). Preserves instant `observed_at` OR `[interval_start, interval_end]`.
- **Provenance & quality:** `source_name`, `source_dataset_version`, `source_record_id`, `original_spatial_resolution_meters`, `claimed_spatial_resolution_meters` (`>= original`), `original_temporal_resolution`, `quality_flag`, `quality_details`, `missing_data_status`, `processing_version_id`, `formula_applied`, `ingested_at`.
- **Missing vs zero invariant:** `CHECK` constraint enforces `missing_data_status = 'PRESENT' => value IS NOT NULL`, and any non-`PRESENT` status (`MISSING_SOURCE_GAP`, `SENSOR_FAILURE`, `BELOW_DETECTION`, `NOT_AVAILABLE_FROM_SOURCE`, `QUALITY_REJECTED`) requires `value IS NULL`.
- **Interpolation rule:** `data_tier = 'INTERPOLATED'` requires a non-empty `interpolation_method`. Raw, derived, and interpolated tiers remain strictly separate.

## 2. Satellite Observations & Canonical Formulas (`satellite_scenes`, `satellite_observations`)

| Band / Indicator | Sensor | Tier | Formula / Reference | Min Effective Resolution | Unit |
| --- | --- | --- | --- | --- | --- |
| `S2_B01`..`S2_B12`, `S2_B8A` | `SENTINEL_2_MSI` | `RAW` | ESA Sentinel-2 L2A reflectance | 10m (B2,B3,B4,B8) / 20m (B5–B7,B8A,B11,B12) / 60m (B1,B9) | `REFLECTANCE_0_1` |
| `NDVI` | `SENTINEL_2_MSI` | `DERIVED` | `(B8 - B4) / (B8 + B4)` (Rouse et al., 1974) | 10m | `DIMENSIONLESS_INDEX` |
| `NDRE` | `SENTINEL_2_MSI` | `DERIVED` | `(B8 - B5) / (B8 + B5)` (Barnes et al., 2000) | **20m** (coarsest band `B5`) | `DIMENSIONLESS_INDEX` |
| `NDWI_MCFEETERS` | `SENTINEL_2_MSI` | `DERIVED` | `(B3 - B8) / (B3 + B8)` (McFeeters, 1996 — surface water) | 10m | `DIMENSIONLESS_INDEX` |
| `NDWI_GAO` | `SENTINEL_2_MSI` | `DERIVED` | `(B8 - B11) / (B8 + B11)` (Gao, 1996 — canopy/leaf water, NDMI) | **20m** (coarsest band `B11`) | `DIMENSIONLESS_INDEX` |
| `MNDWI_XU` | `SENTINEL_2_MSI` | `DERIVED` | `(B3 - B11) / (B3 + B11)` (Xu, 2006 — SWIR1 water index) | **20m** (coarsest band `B11`) | `DIMENSIONLESS_INDEX` |
| `MSAVI` | `SENTINEL_2_MSI` | `DERIVED` | `(2*B8 + 1 - sqrt((2*B8 + 1)^2 - 8*(B8 - B4))) / 2` (Qi et al., 1994) | 10m | `DIMENSIONLESS_INDEX` |
| `EVI` | `SENTINEL_2_MSI` | `DERIVED` | `2.5 * ((B8 - B4) / (B8 + 6*B4 - 7.5*B2 + 1))` (Huete et al., 2002) | 10m | `DIMENSIONLESS_INDEX` |
| `CI_RED_EDGE` | `SENTINEL_2_MSI` | `DERIVED` | `(B7 / B5) - 1` (Gitelson et al., 2003) | **20m** (coarsest bands `B5`, `B7`) | `DIMENSIONLESS_INDEX` |
| `S1_VV_DB`, `S1_VH_DB` | `SENTINEL_1_SAR` | `RAW` | `10 * log10(sigma0_linear)` (ESA GRD) | 10m | `DB` |
| `S1_VV_LINEAR`, `S1_VH_LINEAR` | `SENTINEL_1_SAR` | `RAW` | Linear power sigma0 (ESA GRD) | 10m | `LINEAR_POWER` |
| `S1_VH_VV_RATIO` | `SENTINEL_1_SAR` | `DERIVED` | `VH_linear / VV_linear` | 10m | `RATIO` |
| `S1_VH_MINUS_VV_DB` | `SENTINEL_1_SAR` | `DERIVED` | `VH_dB - VV_dB` | 10m | `DB` |
| `S1_RVI` | `SENTINEL_1_SAR` | `DERIVED` | `(4 * VH_linear) / (VV_linear + VH_linear)` (Trudel/Nasrallah) | 10m | `DIMENSIONLESS_INDEX` |

- **Ambiguous bare `NDWI` is strictly rejected** by both PostgreSQL `CHECK` constraint and TypeScript validators; callers must choose `NDWI_MCFEETERS`, `NDWI_GAO`, or `MNDWI_XU`.
- **SAR cloud-coverage rule:** `cloud_coverage_percent` MUST be `NULL` for `SENTINEL_1_SAR` (never `0%`).
- **Immutability:** `trg_climate_obs_immutable` and `trg_sat_obs_immutable` prevent `DELETE` and content mutation; corrections create a new row and link `superseded_by_observation_id`.

## 3. Scientific Label Integrity (`v_farm_scientific_labels`)

| Backend `diagnosis_summary_status` | `scientific_label` | `label_confidence_tier` | Gold Supervised Eval? |
| --- | --- | --- | --- |
| `CONFIRMED` | `CONFIRMED_DISEASE_POSITIVE` | `GOLD_EXPERT_CONFIRMED` | Yes |
| `RULED_OUT` | `CONFIRMED_RULED_OUT` | `GOLD_EXPERT_CONFIRMED` | Yes |
| `SUSPECTED` | `SUSPECTED_UNCONFIRMED` | `SILVER_SUSPECTED` | **No** |
| `INCONCLUSIVE` | `INCONCLUSIVE` | `UNLABELED_EXCLUDED` | No |
| `PENDING_REVIEW` | `PENDING_REVIEW` | `UNLABELED_EXCLUDED` | No |
| `UNEXAMINED` | `UNEXAMINED_EXCLUDED` | `UNLABELED_EXCLUDED` | **No (never labeled healthy)** |

## 4. Future ML Dataset Export Design (`T × C × H × W`)

- **Tensor layout:** `TCHW` (`T` ordered temporal steps × `C` channels × `H` height × `W` width), stored as external Zarr/NetCDF/NPZ chunks in self-hosted S3-compatible storage and referenced from `ml_dataset_samples` with SHA-256 checksums.
- **Paired validity mask channels:** Every scientific channel `X` is paired with `X__VALID_MASK` (`0` = invalid/missing, `1` = valid). Missing values inside data channels are encoded strictly as `NaN` (`NAN_FLOAT32`), never `0.0`.
- **Resolution honesty:** Each channel records its `nativeResolutionMeters` inside `channel_spec` alongside the export `target_grid_resolution_meters`, ensuring downstream models know when a coarser layer (e.g., ERA5-Land or 20m Sentinel-2 band) is aligned to a target grid.
- **Leakage-free farm-level splits:** `ml_dataset_farm_splits` uses `PRIMARY KEY (dataset_id, farm_id)` and `UNIQUE (dataset_id, farm_id, split)`. `ml_dataset_samples` enforces a composite FK `(dataset_id, farm_id, split)` referencing `ml_dataset_farm_splits`, making it impossible at the database level for visits or images from the same farm to appear in more than one split (`TRAIN`, `VAL`, `TEST`). Supports `FARM_GROUP_STRATIFIED`, `FARM_GROUP_SPATIAL_BLOCK`, and `FARM_GROUP_TEMPORAL`.

## 5. Unblock Steps (To Reach `PASS`)

1. Apply `db/migrations/0001_*.sql` through `0004_phase_b8_scientific_readiness.sql` to self-hosted PostgreSQL 16 + PostGIS.
2. Execute constraint tests verifying `CHECK` guards (missing-vs-zero, SAR NULL cloud cover, NDWI variant rejection, immutability triggers, composite FK split-leakage prevention) and verify `.down.sql` rollback cleanliness.
