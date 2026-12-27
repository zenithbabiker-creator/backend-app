/**
 * Canonical Phase B4 domain enums aligned verbatim with the Android reference
 * contract (commit 30dac24a19f7a7bcfb3ca2135088b8e5f3792a0f, FieldEnums.kt).
 *
 * CRITICAL: LocationQuality uses WEAK_APPROXIMATE (never POOR_APPROXIMATE).
 */

export const LOCATION_QUALITIES = [
  'EXACT',
  'GOOD_APPROXIMATE',
  'WEAK_APPROXIMATE',
  'APPROXIMATE_ONLY',
] as const;
export type LocationQuality = (typeof LOCATION_QUALITIES)[number];

export const BOUNDARY_SOURCES = [
  'GPS_WALK',
  'MANUAL_DRAW',
  'IMPORTED_GEOJSON',
  'SURVEY_DEVICE',
  'SATELLITE_DIGITIZED',
  'ESTIMATED',
] as const;
export type BoundarySource = (typeof BOUNDARY_SOURCES)[number];

export const BOUNDARY_GEOMETRY_TYPES = ['POLYGON', 'MULTIPOLYGON'] as const;
export type BoundaryGeometryType = (typeof BOUNDARY_GEOMETRY_TYPES)[number];

export const AFFECTED_AREA_GEOMETRY_TYPES = [
  'POINT',
  'POLYGON',
  'MULTIPOLYGON',
] as const;
export type AffectedAreaGeometryType =
  (typeof AFFECTED_AREA_GEOMETRY_TYPES)[number];

export const PLANTING_DATE_PRECISIONS = [
  'EXACT_DAY',
  'MONTH_ONLY',
  'SEASON_APPROXIMATE',
  'UNKNOWN',
] as const;
export type PlantingDatePrecision = (typeof PLANTING_DATE_PRECISIONS)[number];

export const DIAGNOSIS_SUMMARY_STATUSES = [
  'UNEXAMINED',
  'PENDING_REVIEW',
  'SUSPECTED',
  'CONFIRMED',
  'RULED_OUT',
  'INCONCLUSIVE',
] as const;
export type DiagnosisSummaryStatus =
  (typeof DIAGNOSIS_SUMMARY_STATUSES)[number];

export const POTATO_GROWTH_STAGES = [
  'EMERGENCE',
  'VEGETATIVE',
  'TUBER_INITIATION',
  'TUBER_BULKING',
  'FLOWERING',
  'MATURATION',
  'SENESCENCE',
  'POST_HARVEST',
  'UNKNOWN',
] as const;
export type PotatoGrowthStage = (typeof POTATO_GROWTH_STAGES)[number];

/**
 * Strictly separate from expert DiagnosisStatus.
 */
export const SYMPTOM_STATUSES = [
  'NO_SYMPTOMS_OBSERVED',
  'SYMPTOMS_PRESENT',
  'UNCERTAIN',
] as const;
export type SymptomStatus = (typeof SYMPTOM_STATUSES)[number];

export const SYMPTOM_SEVERITIES = [
  'NONE',
  'MILD',
  'MODERATE',
  'SEVERE',
  'CRITICAL',
  'UNKNOWN',
] as const;
export type SymptomSeverity = (typeof SYMPTOM_SEVERITIES)[number];

export const OBSERVATION_SOURCES = [
  'DIRECT_FIELD_INSPECTION',
  'FARMER_REPORT',
  'PHOTO_REVIEW',
  'SENSOR_ALERT',
  'OTHER',
] as const;
export type ObservationSource = (typeof OBSERVATION_SOURCES)[number];

export const EXPERT_REVIEW_WORKFLOW_STATUSES = [
  'LOCAL_DRAFT',
  'PENDING_EXPERT_REVIEW',
  'UNDER_REVIEW',
  'INFO_REQUESTED',
  'PENDING_SYNC',
  'REVIEWED',
  'CLOSED',
] as const;
export type ExpertReviewWorkflowStatus =
  (typeof EXPERT_REVIEW_WORKFLOW_STATUSES)[number];

export const SYNC_STATUSES = [
  'LOCAL_ONLY',
  'PENDING_UPLOAD',
  'UPLOADING',
  'UPLOADED',
  'FAILED',
  'CONFLICT',
] as const;
export type SyncStatus = (typeof SYNC_STATUSES)[number];

export const SYMPTOM_CATEGORIES = [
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
  'OTHER',
] as const;
export type SymptomCategory = (typeof SYMPTOM_CATEGORIES)[number];

export const AFFECTED_AREA_TYPES = [
  'DISEASE_FOCUS',
  'WILT_PATCH',
  'WATERLOGGING',
  'PEST_DAMAGE',
  'NUTRIENT_DEFICIENCY',
  'DRY_STRESS',
  'SUSPECTED_ZONE',
  'OTHER',
] as const;
export type AffectedAreaType = (typeof AFFECTED_AREA_TYPES)[number];

/**
 * Conservative quality classification mirroring Android SpatialModels.kt.
 * Never auto-promotes to EXACT.
 */
export function suggestLocationQualityFromAccuracy(
  accuracyMeters: number | null | undefined,
): Exclude<LocationQuality, 'EXACT'> {
  if (
    accuracyMeters === null ||
    accuracyMeters === undefined ||
    !Number.isFinite(accuracyMeters) ||
    accuracyMeters < 0
  ) {
    return 'APPROXIMATE_ONLY';
  }
  if (accuracyMeters <= 12) return 'GOOD_APPROXIMATE';
  if (accuracyMeters <= 35) return 'WEAK_APPROXIMATE';
  return 'APPROXIMATE_ONLY';
}
