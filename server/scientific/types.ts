export type DataTier = 'RAW' | 'DERIVED' | 'INTERPOLATED';

export type ClimateVariable =
  | 'AIR_TEMPERATURE'
  | 'RELATIVE_HUMIDITY'
  | 'RAINFALL'
  | 'WIND_SPEED'
  | 'SOLAR_RADIATION'
  | 'VAPOR_PRESSURE_DEFICIT'
  | 'SOIL_MOISTURE';

export type ClimateUnit =
  | 'degC'
  | 'K'
  | 'percent'
  | 'mm'
  | 'm/s'
  | 'W/m2'
  | 'MJ/m2'
  | 'kPa'
  | 'hPa'
  | 'm3/m3';

export type TemporalResolution =
  | 'INSTANTANEOUS'
  | '10_MIN'
  | 'HOURLY'
  | '3_HOURLY'
  | '6_HOURLY'
  | 'DAILY'
  | 'DEKADAL'
  | 'MONTHLY';

export type QualityFlag = 'HIGH' | 'GOOD' | 'SUSPECT' | 'LOW' | 'BAD' | 'UNKNOWN';

export type ClimateMissingStatus =
  | 'PRESENT'
  | 'MISSING_SOURCE_GAP'
  | 'SENSOR_FAILURE'
  | 'BELOW_DETECTION'
  | 'NOT_AVAILABLE_FROM_SOURCE'
  | 'QUALITY_REJECTED';

export type SatelliteSensor = 'SENTINEL_2_MSI' | 'SENTINEL_1_SAR';

export type Sentinel2Band =
  | 'S2_B01'
  | 'S2_B02'
  | 'S2_B03'
  | 'S2_B04'
  | 'S2_B05'
  | 'S2_B06'
  | 'S2_B07'
  | 'S2_B08'
  | 'S2_B8A'
  | 'S2_B09'
  | 'S2_B11'
  | 'S2_B12';

/**
 * Explicit NDWI variants are mandatory — bare ambiguous "NDWI" is intentionally disallowed.
 */
export type Sentinel2Index =
  | 'NDVI'
  | 'NDRE'
  | 'NDWI_MCFEETERS'
  | 'NDWI_GAO'
  | 'MNDWI_XU'
  | 'MSAVI'
  | 'EVI'
  | 'CI_RED_EDGE';

export type Sentinel1Indicator =
  | 'S1_VV_DB'
  | 'S1_VH_DB'
  | 'S1_VV_LINEAR'
  | 'S1_VH_LINEAR'
  | 'S1_VH_VV_RATIO'
  | 'S1_VH_MINUS_VV_DB'
  | 'S1_RVI';

export type SatelliteBandOrIndex = Sentinel2Band | Sentinel2Index | Sentinel1Indicator;

export type SatelliteUnit =
  | 'REFLECTANCE_0_1'
  | 'DIMENSIONLESS_INDEX'
  | 'DB'
  | 'LINEAR_POWER'
  | 'RATIO';

export type AggregationStat =
  | 'PIXEL'
  | 'MEAN'
  | 'MEDIAN'
  | 'MIN'
  | 'MAX'
  | 'STDDEV'
  | 'P10'
  | 'P90';

export type SatelliteMissingStatus =
  | 'PRESENT'
  | 'CLOUD_MASKED'
  | 'SHADOW_MASKED'
  | 'NO_DATA_OUTSIDE_SWATH'
  | 'RADAR_SHADOW_LAYOVER'
  | 'SATURATED'
  | 'MISSING_SCENE'
  | 'QUALITY_REJECTED';

export type DiagnosisSummaryStatus =
  | 'UNEXAMINED'
  | 'PENDING_REVIEW'
  | 'SUSPECTED'
  | 'CONFIRMED'
  | 'RULED_OUT'
  | 'INCONCLUSIVE';

export type ScientificLabel =
  | 'CONFIRMED_DISEASE_POSITIVE'
  | 'CONFIRMED_RULED_OUT'
  | 'SUSPECTED_UNCONFIRMED'
  | 'INCONCLUSIVE'
  | 'PENDING_REVIEW'
  | 'UNEXAMINED_EXCLUDED';

export type LabelConfidenceTier =
  | 'GOLD_EXPERT_CONFIRMED'
  | 'SILVER_SUSPECTED'
  | 'UNLABELED_EXCLUDED';

export type DatasetSplit = 'TRAIN' | 'VAL' | 'TEST';

export type SplitStrategy =
  | 'FARM_GROUP_STRATIFIED'
  | 'FARM_GROUP_SPATIAL_BLOCK'
  | 'FARM_GROUP_TEMPORAL';

export interface ClimateObservationInput {
  observationId: string;
  farmId?: string | null;
  gridCellId?: string | null;
  observedAt?: string | null;
  intervalStart?: string | null;
  intervalEnd?: string | null;
  variableName: ClimateVariable;
  value: number | null;
  unit: ClimateUnit;
  dataTier: DataTier;
  parentObservationIds?: string[];
  interpolationMethod?: string | null;
  sourceName: string;
  sourceDatasetVersion: string;
  sourceRecordId?: string | null;
  soilDepthCmMin?: number | null;
  soilDepthCmMax?: number | null;
  originalSpatialResolutionMeters: number;
  claimedSpatialResolutionMeters?: number | null;
  originalTemporalResolution: TemporalResolution;
  qualityFlag: QualityFlag;
  qualityDetails?: Record<string, unknown>;
  missingDataStatus: ClimateMissingStatus;
  processingVersionId?: string | null;
  formulaApplied?: string | null;
  ingestedAt: string;
}

export interface SatelliteObservationInput {
  observationId: string;
  sceneId: string;
  farmId?: string | null;
  gridCellId?: string | null;
  sensor: SatelliteSensor;
  acquisitionAt: string;
  bandOrIndex: SatelliteBandOrIndex | string;
  dataTier: DataTier;
  value: number | null;
  unit: SatelliteUnit;
  aggregationStat: AggregationStat;
  spatialResolutionMeters: number;
  claimedSpatialResolutionMeters?: number | null;
  cloudCoveragePercent: number | null;
  validPixelRatio?: number | null;
  qualityMaskRef?: string | null;
  qualityMaskSummary?: Record<string, unknown>;
  missingDataMaskRef?: string | null;
  missingDataStatus: SatelliteMissingStatus;
  interpolationMethod?: string | null;
  parentObservationIds?: string[];
  sourceSceneIdentifier: string;
  processingVersionId: string;
  formulaApplied?: string | null;
  originalSourceProvenance: Record<string, unknown>;
  ingestedAt: string;
}

export interface IndicatorSpec {
  sensor: SatelliteSensor;
  dataTier: DataTier;
  defaultUnit: SatelliteUnit;
  minEffectiveResolutionMeters: number;
  processingVersionId: string;
  formula: string | null;
  inputBands: string[];
  reference: string;
  /** Physical range when applicable (strictly informative unless noted). */
  typicalMin?: number;
  typicalMax?: number;
}

export const SENTINEL_BAND_AND_INDICATOR_REGISTRY: Record<SatelliteBandOrIndex, IndicatorSpec> = {
  // Sentinel-2 spectral bands (native ESA MSI resolutions)
  S2_B01: { sensor: 'SENTINEL_2_MSI', dataTier: 'RAW', defaultUnit: 'REFLECTANCE_0_1', minEffectiveResolutionMeters: 60, processingVersionId: 's2.band_reflectance.l2a.v1', formula: null, inputBands: [], reference: 'ESA S2 L2A (443 nm)' },
  S2_B02: { sensor: 'SENTINEL_2_MSI', dataTier: 'RAW', defaultUnit: 'REFLECTANCE_0_1', minEffectiveResolutionMeters: 10, processingVersionId: 's2.band_reflectance.l2a.v1', formula: null, inputBands: [], reference: 'ESA S2 L2A Blue (490 nm)' },
  S2_B03: { sensor: 'SENTINEL_2_MSI', dataTier: 'RAW', defaultUnit: 'REFLECTANCE_0_1', minEffectiveResolutionMeters: 10, processingVersionId: 's2.band_reflectance.l2a.v1', formula: null, inputBands: [], reference: 'ESA S2 L2A Green (560 nm)' },
  S2_B04: { sensor: 'SENTINEL_2_MSI', dataTier: 'RAW', defaultUnit: 'REFLECTANCE_0_1', minEffectiveResolutionMeters: 10, processingVersionId: 's2.band_reflectance.l2a.v1', formula: null, inputBands: [], reference: 'ESA S2 L2A Red (665 nm)' },
  S2_B05: { sensor: 'SENTINEL_2_MSI', dataTier: 'RAW', defaultUnit: 'REFLECTANCE_0_1', minEffectiveResolutionMeters: 20, processingVersionId: 's2.band_reflectance.l2a.v1', formula: null, inputBands: [], reference: 'ESA S2 L2A Red-Edge 1 (705 nm)' },
  S2_B06: { sensor: 'SENTINEL_2_MSI', dataTier: 'RAW', defaultUnit: 'REFLECTANCE_0_1', minEffectiveResolutionMeters: 20, processingVersionId: 's2.band_reflectance.l2a.v1', formula: null, inputBands: [], reference: 'ESA S2 L2A Red-Edge 2 (740 nm)' },
  S2_B07: { sensor: 'SENTINEL_2_MSI', dataTier: 'RAW', defaultUnit: 'REFLECTANCE_0_1', minEffectiveResolutionMeters: 20, processingVersionId: 's2.band_reflectance.l2a.v1', formula: null, inputBands: [], reference: 'ESA S2 L2A Red-Edge 3 (783 nm)' },
  S2_B08: { sensor: 'SENTINEL_2_MSI', dataTier: 'RAW', defaultUnit: 'REFLECTANCE_0_1', minEffectiveResolutionMeters: 10, processingVersionId: 's2.band_reflectance.l2a.v1', formula: null, inputBands: [], reference: 'ESA S2 L2A NIR (842 nm)' },
  S2_B8A: { sensor: 'SENTINEL_2_MSI', dataTier: 'RAW', defaultUnit: 'REFLECTANCE_0_1', minEffectiveResolutionMeters: 20, processingVersionId: 's2.band_reflectance.l2a.v1', formula: null, inputBands: [], reference: 'ESA S2 L2A Narrow NIR (865 nm)' },
  S2_B09: { sensor: 'SENTINEL_2_MSI', dataTier: 'RAW', defaultUnit: 'REFLECTANCE_0_1', minEffectiveResolutionMeters: 60, processingVersionId: 's2.band_reflectance.l2a.v1', formula: null, inputBands: [], reference: 'ESA S2 L2A Water Vapor (945 nm)' },
  S2_B11: { sensor: 'SENTINEL_2_MSI', dataTier: 'RAW', defaultUnit: 'REFLECTANCE_0_1', minEffectiveResolutionMeters: 20, processingVersionId: 's2.band_reflectance.l2a.v1', formula: null, inputBands: [], reference: 'ESA S2 L2A SWIR 1 (1610 nm)' },
  S2_B12: { sensor: 'SENTINEL_2_MSI', dataTier: 'RAW', defaultUnit: 'REFLECTANCE_0_1', minEffectiveResolutionMeters: 20, processingVersionId: 's2.band_reflectance.l2a.v1', formula: null, inputBands: [], reference: 'ESA S2 L2A SWIR 2 (2190 nm)' },

  // Sentinel-2 derived optical indices (coarsest contributing band governs minEffectiveResolutionMeters)
  NDVI: { sensor: 'SENTINEL_2_MSI', dataTier: 'DERIVED', defaultUnit: 'DIMENSIONLESS_INDEX', minEffectiveResolutionMeters: 10, processingVersionId: 's2.ndvi.v1', formula: '(B8 - B4) / (B8 + B4)', inputBands: ['S2_B08', 'S2_B04'], reference: 'Rouse et al. (1974)', typicalMin: -1, typicalMax: 1 },
  NDRE: { sensor: 'SENTINEL_2_MSI', dataTier: 'DERIVED', defaultUnit: 'DIMENSIONLESS_INDEX', minEffectiveResolutionMeters: 20, processingVersionId: 's2.ndre.v1', formula: '(B8 - B5) / (B8 + B5)', inputBands: ['S2_B08', 'S2_B05'], reference: 'Barnes et al. (2000)', typicalMin: -1, typicalMax: 1 },
  NDWI_MCFEETERS: { sensor: 'SENTINEL_2_MSI', dataTier: 'DERIVED', defaultUnit: 'DIMENSIONLESS_INDEX', minEffectiveResolutionMeters: 10, processingVersionId: 's2.ndwi_mcfeeters.v1', formula: '(B3 - B8) / (B3 + B8)', inputBands: ['S2_B03', 'S2_B08'], reference: 'McFeeters (1996)', typicalMin: -1, typicalMax: 1 },
  NDWI_GAO: { sensor: 'SENTINEL_2_MSI', dataTier: 'DERIVED', defaultUnit: 'DIMENSIONLESS_INDEX', minEffectiveResolutionMeters: 20, processingVersionId: 's2.ndwi_gao.v1', formula: '(B8 - B11) / (B8 + B11)', inputBands: ['S2_B08', 'S2_B11'], reference: 'Gao (1996)', typicalMin: -1, typicalMax: 1 },
  MNDWI_XU: { sensor: 'SENTINEL_2_MSI', dataTier: 'DERIVED', defaultUnit: 'DIMENSIONLESS_INDEX', minEffectiveResolutionMeters: 20, processingVersionId: 's2.mndwi_xu.v1', formula: '(B3 - B11) / (B3 + B11)', inputBands: ['S2_B03', 'S2_B11'], reference: 'Xu (2006)', typicalMin: -1, typicalMax: 1 },
  MSAVI: { sensor: 'SENTINEL_2_MSI', dataTier: 'DERIVED', defaultUnit: 'DIMENSIONLESS_INDEX', minEffectiveResolutionMeters: 10, processingVersionId: 's2.msavi2.v1', formula: '(2 * B8 + 1 - sqrt((2 * B8 + 1)^2 - 8 * (B8 - B4))) / 2', inputBands: ['S2_B08', 'S2_B04'], reference: 'Qi et al. (1994)', typicalMin: -1, typicalMax: 1 },
  EVI: { sensor: 'SENTINEL_2_MSI', dataTier: 'DERIVED', defaultUnit: 'DIMENSIONLESS_INDEX', minEffectiveResolutionMeters: 10, processingVersionId: 's2.evi.v1', formula: '2.5 * ((B8 - B4) / (B8 + 6 * B4 - 7.5 * B2 + 1))', inputBands: ['S2_B08', 'S2_B04', 'S2_B02'], reference: 'Huete et al. (2002)', typicalMin: -1, typicalMax: 1.5 },
  CI_RED_EDGE: { sensor: 'SENTINEL_2_MSI', dataTier: 'DERIVED', defaultUnit: 'DIMENSIONLESS_INDEX', minEffectiveResolutionMeters: 20, processingVersionId: 's2.ci_red_edge.v1', formula: '(B7 / B5) - 1', inputBands: ['S2_B07', 'S2_B05'], reference: 'Gitelson et al. (2003)', typicalMin: -1, typicalMax: 15 },

  // Sentinel-1 SAR backscatter and derived radar indicators
  S1_VV_DB: { sensor: 'SENTINEL_1_SAR', dataTier: 'RAW', defaultUnit: 'DB', minEffectiveResolutionMeters: 10, processingVersionId: 's1.grd_backscatter_db.v1', formula: '10 * log10(sigma0_linear)', inputBands: [], reference: 'ESA Sentinel-1 GRD' },
  S1_VH_DB: { sensor: 'SENTINEL_1_SAR', dataTier: 'RAW', defaultUnit: 'DB', minEffectiveResolutionMeters: 10, processingVersionId: 's1.grd_backscatter_db.v1', formula: '10 * log10(sigma0_linear)', inputBands: [], reference: 'ESA Sentinel-1 GRD' },
  S1_VV_LINEAR: { sensor: 'SENTINEL_1_SAR', dataTier: 'RAW', defaultUnit: 'LINEAR_POWER', minEffectiveResolutionMeters: 10, processingVersionId: 's1.grd_backscatter_linear.v1', formula: null, inputBands: [], reference: 'ESA Sentinel-1 GRD' },
  S1_VH_LINEAR: { sensor: 'SENTINEL_1_SAR', dataTier: 'RAW', defaultUnit: 'LINEAR_POWER', minEffectiveResolutionMeters: 10, processingVersionId: 's1.grd_backscatter_linear.v1', formula: null, inputBands: [], reference: 'ESA Sentinel-1 GRD' },
  S1_VH_VV_RATIO: { sensor: 'SENTINEL_1_SAR', dataTier: 'DERIVED', defaultUnit: 'RATIO', minEffectiveResolutionMeters: 10, processingVersionId: 's1.vh_vv_ratio.v1', formula: 'VH_linear / VV_linear', inputBands: ['S1_VH_LINEAR', 'S1_VV_LINEAR'], reference: 'Dual-Pol SAR Cross-Ratio', typicalMin: 0 },
  S1_VH_MINUS_VV_DB: { sensor: 'SENTINEL_1_SAR', dataTier: 'DERIVED', defaultUnit: 'DB', minEffectiveResolutionMeters: 10, processingVersionId: 's1.vh_minus_vv_db.v1', formula: 'VH_dB - VV_dB', inputBands: ['S1_VH_DB', 'S1_VV_DB'], reference: 'Dual-Pol SAR Difference (dB)' },
  S1_RVI: { sensor: 'SENTINEL_1_SAR', dataTier: 'DERIVED', defaultUnit: 'DIMENSIONLESS_INDEX', minEffectiveResolutionMeters: 10, processingVersionId: 's1.rvi_dual_pol.v1', formula: '(4 * VH_linear) / (VV_linear + VH_linear)', inputBands: ['S1_VV_LINEAR', 'S1_VH_LINEAR'], reference: 'Trudel et al. (2012) / Nasrallah et al. (2019)', typicalMin: 0, typicalMax: 2 },
};

export interface ScientificLabelMapping {
  scientificLabel: ScientificLabel;
  labelConfidenceTier: LabelConfidenceTier;
  eligibleForSupervisedGoldEval: boolean;
  isUnexamined: boolean;
}

export interface ScientificValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

export interface TCHWChannelSpec {
  channelIndex: number;
  name: string;
  source: string;
  unit: string;
  nativeResolutionMeters: number;
  isMaskChannel: boolean;
  missingValueEncoding: 'NAN_FLOAT32' | 'ZERO_INVALID_ONE_VALID';
  processingVersionId: string | null;
}

export interface TCHWDatasetManifest {
  datasetId: string;
  datasetName: string;
  datasetVersion: string;
  schemaVersion: number;
  tensorLayout: 'TCHW';
  shape: {
    T: number;
    C: number;
    H: number;
    W: number;
  };
  targetGridResolutionMeters: number;
  temporalWindowStart: string;
  temporalWindowEnd: string;
  splitStrategy: SplitStrategy;
  splitSeed: number;
  labelPolicy: {
    unexaminedAsHealthy: false;
    confirmedSeparatedFromSuspected: true;
    goldEvalAllowedLabels: ScientificLabel[];
    silverOnlyLabels: ScientificLabel[];
    excludedLabels: ScientificLabel[];
  };
  channels: TCHWChannelSpec[];
}

export interface FarmSplitCandidate {
  farmId: string;
  diagnosisStatus: DiagnosisSummaryStatus;
  visitIds: string[];
  mediaIds: string[];
}

export interface FarmSplitAssignment {
  farmId: string;
  split: DatasetSplit;
  scientificLabel: ScientificLabel;
  labelConfidenceTier: LabelConfidenceTier;
  visitIds: string[];
  mediaIds: string[];
}

export interface ExportSampleRef {
  sampleId: string;
  farmId: string;
  visitId?: string | null;
  mediaIds?: string[];
  split: DatasetSplit;
}
