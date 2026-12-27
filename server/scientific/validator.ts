import {
  type ClimateObservationInput,
  type DiagnosisSummaryStatus,
  SENTINEL_BAND_AND_INDICATOR_REGISTRY,
  type SatelliteBandOrIndex,
  type SatelliteObservationInput,
  type ScientificLabelMapping,
  type ScientificValidationResult,
  type Sentinel2Index,
} from './types.js';

const CLIMATE_EXPECTED_UNITS: Record<string, Set<string>> = {
  AIR_TEMPERATURE: new Set(['degC', 'K']),
  RELATIVE_HUMIDITY: new Set(['percent']),
  RAINFALL: new Set(['mm']),
  WIND_SPEED: new Set(['m/s']),
  SOLAR_RADIATION: new Set(['W/m2', 'MJ/m2']),
  VAPOR_PRESSURE_DEFICIT: new Set(['kPa', 'hPa']),
  SOIL_MOISTURE: new Set(['m3/m3']),
};

export function validateClimateObservation(obs: ClimateObservationInput): ScientificValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!obs.farmId && !obs.gridCellId) {
    errors.push('Either farmId or gridCellId is required for spatial association.');
  }

  const hasInstant = Boolean(obs.observedAt && !Number.isNaN(Date.parse(obs.observedAt)));
  const hasInterval =
    Boolean(obs.intervalStart && !Number.isNaN(Date.parse(obs.intervalStart))) &&
    Boolean(obs.intervalEnd && !Number.isNaN(Date.parse(obs.intervalEnd)));

  if (!hasInstant && !hasInterval) {
    errors.push('Observation must include a valid observedAt instant or [intervalStart, intervalEnd] interval.');
  } else if (hasInterval && Date.parse(obs.intervalStart!) > Date.parse(obs.intervalEnd!)) {
    errors.push('intervalStart must be less than or equal to intervalEnd.');
  }

  // Missing-data vs numeric zero invariant
  if (obs.missingDataStatus === 'PRESENT') {
    if (obs.value === null || obs.value === undefined || !Number.isFinite(obs.value)) {
      errors.push('PRESENT climate observation must have a finite numeric value.');
    }
  } else if (obs.value !== null) {
    errors.push(
      `Missing observation (${obs.missingDataStatus}) must store value=null; never encode missing data as ${obs.value}.`,
    );
  }

  // Unit compatibility
  const allowedUnits = CLIMATE_EXPECTED_UNITS[obs.variableName];
  if (!allowedUnits || !allowedUnits.has(obs.unit)) {
    errors.push(`Unit "${obs.unit}" is not valid for variable "${obs.variableName}".`);
  }

  // Physical bounds when present
  if (obs.value !== null && Number.isFinite(obs.value)) {
    if (obs.variableName === 'RELATIVE_HUMIDITY' && (obs.value < 0 || obs.value > 100)) {
      errors.push('RELATIVE_HUMIDITY must be within [0, 100] percent.');
    }
    if (
      ['RAINFALL', 'WIND_SPEED', 'SOLAR_RADIATION', 'VAPOR_PRESSURE_DEFICIT', 'SOIL_MOISTURE'].includes(
        obs.variableName,
      ) &&
      obs.value < 0
    ) {
      errors.push(`${obs.variableName} cannot be negative.`);
    }
    if (obs.variableName === 'SOIL_MOISTURE' && obs.value > 1) {
      warnings.push('Volumetric soil moisture (m3/m3) above 1.0 is physically implausible for typical soils.');
    }
  }

  // Soil moisture depth metadata
  if (obs.variableName === 'SOIL_MOISTURE') {
    const hasMin = obs.soilDepthCmMin !== null && obs.soilDepthCmMin !== undefined;
    const hasMax = obs.soilDepthCmMax !== null && obs.soilDepthCmMax !== undefined;
    if (hasMin !== hasMax) {
      errors.push('soilDepthCmMin and soilDepthCmMax must both be provided or both be null.');
    } else if (hasMin && hasMax) {
      if (obs.soilDepthCmMin! < 0 || obs.soilDepthCmMax! < obs.soilDepthCmMin!) {
        errors.push('Soil depth interval must satisfy 0 <= soilDepthCmMin <= soilDepthCmMax.');
      }
    } else {
      warnings.push('SOIL_MOISTURE observation lacks depth interval metadata (soilDepthCmMin/Max).');
    }
  }

  // Raw vs derived vs interpolated lineage
  if (obs.dataTier === 'INTERPOLATED' && (!obs.interpolationMethod || !obs.interpolationMethod.trim())) {
    errors.push('INTERPOLATED observation must explicitly record interpolationMethod.');
  }
  if (obs.dataTier === 'DERIVED' && (!obs.formulaApplied || !obs.formulaApplied.trim())) {
    errors.push('DERIVED observation must explicitly record formulaApplied.');
  }

  // Resolution honesty
  if (!Number.isFinite(obs.originalSpatialResolutionMeters) || obs.originalSpatialResolutionMeters <= 0) {
    errors.push('originalSpatialResolutionMeters must be a positive finite number.');
  } else if (
    obs.claimedSpatialResolutionMeters !== null &&
    obs.claimedSpatialResolutionMeters !== undefined &&
    obs.claimedSpatialResolutionMeters < obs.originalSpatialResolutionMeters
  ) {
    errors.push(
      `Cannot claim spatial resolution (${obs.claimedSpatialResolutionMeters}m) finer than original source (${obs.originalSpatialResolutionMeters}m).`,
    );
  }

  if (!obs.sourceName.trim() || !obs.sourceDatasetVersion.trim()) {
    errors.push('sourceName and sourceDatasetVersion are mandatory provenance fields.');
  }

  return { valid: errors.length === 0, errors, warnings };
}

export function validateSatelliteObservation(obs: SatelliteObservationInput): ScientificValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!obs.farmId && !obs.gridCellId) {
    errors.push('Either farmId or gridCellId is required for spatial association.');
  }

  // Explicit NDWI variant guard
  if (obs.bandOrIndex === 'NDWI') {
    errors.push(
      'Ambiguous bare "NDWI" is disallowed; specify explicit variant: NDWI_MCFEETERS, NDWI_GAO, or MNDWI_XU.',
    );
    return { valid: false, errors, warnings };
  }

  const spec = SENTINEL_BAND_AND_INDICATOR_REGISTRY[obs.bandOrIndex as SatelliteBandOrIndex];
  if (!spec) {
    errors.push(`Unsupported bandOrIndex "${obs.bandOrIndex}".`);
    return { valid: false, errors, warnings };
  }

  if (obs.sensor !== spec.sensor) {
    errors.push(`Band/index "${obs.bandOrIndex}" requires sensor "${spec.sensor}", received "${obs.sensor}".`);
  }

  // SAR cloud coverage prohibition (radar penetrates clouds; never store 0%)
  if (obs.sensor === 'SENTINEL_1_SAR' && obs.cloudCoveragePercent !== null) {
    errors.push('cloudCoveragePercent must be null for Sentinel-1 SAR observations.');
  } else if (
    obs.cloudCoveragePercent !== null &&
    (obs.cloudCoveragePercent < 0 || obs.cloudCoveragePercent > 100)
  ) {
    errors.push('cloudCoveragePercent must be within [0, 100].');
  }

  // Valid pixel ratio
  if (
    obs.validPixelRatio !== null &&
    obs.validPixelRatio !== undefined &&
    (obs.validPixelRatio < 0 || obs.validPixelRatio > 1)
  ) {
    errors.push('validPixelRatio must be within [0, 1].');
  }

  // Missing-data vs numeric zero invariant
  if (obs.missingDataStatus === 'PRESENT') {
    if (obs.value === null || obs.value === undefined || !Number.isFinite(obs.value)) {
      errors.push('PRESENT satellite observation must have a finite numeric value.');
    }
  } else if (obs.value !== null) {
    errors.push(
      `Masked/missing observation (${obs.missingDataStatus}) must store value=null; never encode missing data as ${obs.value}.`,
    );
  }

  // Resolution honesty (coarsest contributing band resolution floor)
  if (!Number.isFinite(obs.spatialResolutionMeters) || obs.spatialResolutionMeters <= 0) {
    errors.push('spatialResolutionMeters must be a positive finite number.');
  } else if (obs.spatialResolutionMeters < spec.minEffectiveResolutionMeters) {
    errors.push(
      `${obs.bandOrIndex} cannot claim ${obs.spatialResolutionMeters}m resolution; coarsest native input band is ${spec.minEffectiveResolutionMeters}m.`,
    );
  }

  if (
    obs.claimedSpatialResolutionMeters !== null &&
    obs.claimedSpatialResolutionMeters !== undefined &&
    obs.claimedSpatialResolutionMeters < Math.max(obs.spatialResolutionMeters, spec.minEffectiveResolutionMeters)
  ) {
    errors.push(
      `claimedSpatialResolutionMeters (${obs.claimedSpatialResolutionMeters}m) cannot be finer than supported resolution (${Math.max(obs.spatialResolutionMeters, spec.minEffectiveResolutionMeters)}m).`,
    );
  }

  // Raw vs derived vs interpolated lineage
  if (obs.dataTier === 'DERIVED' && (!obs.formulaApplied || !obs.formulaApplied.trim())) {
    errors.push('DERIVED satellite indicator must record formulaApplied.');
  }
  if (obs.dataTier === 'INTERPOLATED' && (!obs.interpolationMethod || !obs.interpolationMethod.trim())) {
    errors.push('INTERPOLATED satellite observation must record interpolationMethod.');
  }

  // Provenance requirements
  if (!obs.sourceSceneIdentifier.trim() || !obs.processingVersionId.trim()) {
    errors.push('sourceSceneIdentifier and processingVersionId are required.');
  }
  if (!obs.originalSourceProvenance || Object.keys(obs.originalSourceProvenance).length === 0) {
    errors.push('originalSourceProvenance must be a non-empty provenance object.');
  }

  // Typical range sanity warnings (not hard errors for edge atmospheric artifacts)
  if (obs.value !== null && Number.isFinite(obs.value)) {
    if (spec.typicalMin !== undefined && obs.value < spec.typicalMin) {
      warnings.push(`${obs.bandOrIndex} value ${obs.value} is below typical minimum ${spec.typicalMin}.`);
    }
    if (spec.typicalMax !== undefined && obs.value > spec.typicalMax) {
      warnings.push(`${obs.bandOrIndex} value ${obs.value} exceeds typical maximum ${spec.typicalMax}.`);
    }
  }

  return { valid: errors.length === 0, errors, warnings };
}

/**
 * Maps authoritative backend diagnosis status to ML scientific labels.
 * Enforces:
 *   - UNEXAMINED farms are NEVER labeled as healthy/negative.
 *   - CONFIRMED diagnoses are strictly separated from SUSPECTED diagnoses.
 */
export function mapDiagnosisToScientificLabel(status: DiagnosisSummaryStatus): ScientificLabelMapping {
  switch (status) {
    case 'CONFIRMED':
      return {
        scientificLabel: 'CONFIRMED_DISEASE_POSITIVE',
        labelConfidenceTier: 'GOLD_EXPERT_CONFIRMED',
        eligibleForSupervisedGoldEval: true,
        isUnexamined: false,
      };
    case 'RULED_OUT':
      return {
        scientificLabel: 'CONFIRMED_RULED_OUT',
        labelConfidenceTier: 'GOLD_EXPERT_CONFIRMED',
        eligibleForSupervisedGoldEval: true,
        isUnexamined: false,
      };
    case 'SUSPECTED':
      return {
        scientificLabel: 'SUSPECTED_UNCONFIRMED',
        labelConfidenceTier: 'SILVER_SUSPECTED',
        eligibleForSupervisedGoldEval: false,
        isUnexamined: false,
      };
    case 'INCONCLUSIVE':
      return {
        scientificLabel: 'INCONCLUSIVE',
        labelConfidenceTier: 'UNLABELED_EXCLUDED',
        eligibleForSupervisedGoldEval: false,
        isUnexamined: false,
      };
    case 'PENDING_REVIEW':
      return {
        scientificLabel: 'PENDING_REVIEW',
        labelConfidenceTier: 'UNLABELED_EXCLUDED',
        eligibleForSupervisedGoldEval: false,
        isUnexamined: false,
      };
    case 'UNEXAMINED':
    default:
      return {
        scientificLabel: 'UNEXAMINED_EXCLUDED',
        labelConfidenceTier: 'UNLABELED_EXCLUDED',
        eligibleForSupervisedGoldEval: false,
        isUnexamined: true,
      };
  }
}

/**
 * Reference formula evaluator for verifying documented Sentinel-2 index equations.
 * Returns null (never 0) when denominators vanish or inputs are missing.
 */
export function computeReferenceSentinel2Index(
  index: Sentinel2Index,
  bands: Partial<Record<'B2' | 'B3' | 'B4' | 'B5' | 'B7' | 'B8' | 'B11', number | null>>,
): {
  value: number | null;
  formula: string;
  processingVersionId: string;
  minEffectiveResolutionMeters: number;
} {
  const spec = SENTINEL_BAND_AND_INDICATOR_REGISTRY[index];
  const safeRatio = (num: number, den: number): number | null => {
    if (!Number.isFinite(num) || !Number.isFinite(den) || Math.abs(den) < 1e-12) return null;
    return num / den;
  };

  let value: number | null = null;
  switch (index) {
    case 'NDVI':
      if (bands.B8 != null && bands.B4 != null) value = safeRatio(bands.B8 - bands.B4, bands.B8 + bands.B4);
      break;
    case 'NDRE':
      if (bands.B8 != null && bands.B5 != null) value = safeRatio(bands.B8 - bands.B5, bands.B8 + bands.B5);
      break;
    case 'NDWI_MCFEETERS':
      if (bands.B3 != null && bands.B8 != null) value = safeRatio(bands.B3 - bands.B8, bands.B3 + bands.B8);
      break;
    case 'NDWI_GAO':
      if (bands.B8 != null && bands.B11 != null) value = safeRatio(bands.B8 - bands.B11, bands.B8 + bands.B11);
      break;
    case 'MNDWI_XU':
      if (bands.B3 != null && bands.B11 != null) value = safeRatio(bands.B3 - bands.B11, bands.B3 + bands.B11);
      break;
    case 'MSAVI':
      if (bands.B8 != null && bands.B4 != null) {
        const term = 2 * bands.B8 + 1;
        const disc = term * term - 8 * (bands.B8 - bands.B4);
        value = disc >= 0 ? (term - Math.sqrt(disc)) / 2 : null;
      }
      break;
    case 'EVI':
      if (bands.B8 != null && bands.B4 != null && bands.B2 != null) {
        value = safeRatio(2.5 * (bands.B8 - bands.B4), bands.B8 + 6 * bands.B4 - 7.5 * bands.B2 + 1);
      }
      break;
    case 'CI_RED_EDGE':
      if (bands.B7 != null && bands.B5 != null) {
        const ratio = safeRatio(bands.B7, bands.B5);
        value = ratio === null ? null : ratio - 1;
      }
      break;
  }

  return {
    value: value !== null && Number.isFinite(value) ? value : null,
    formula: spec.formula ?? '',
    processingVersionId: spec.processingVersionId,
    minEffectiveResolutionMeters: spec.minEffectiveResolutionMeters,
  };
}
