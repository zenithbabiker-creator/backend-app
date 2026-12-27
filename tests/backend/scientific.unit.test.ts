import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  computeReferenceSentinel2Index,
  mapDiagnosisToScientificLabel,
  validateClimateObservation,
  validateSatelliteObservation,
} from '../../server/scientific/validator.js';
import {
  buildFarmLevelSplits,
  buildTCHWManifest,
  validateNoFarmLeakage,
} from '../../server/scientific/exportDesigner.js';
import type {
  ClimateObservationInput,
  SatelliteObservationInput,
} from '../../server/scientific/types.js';

const baseClimate = (overrides: Partial<ClimateObservationInput> = {}): ClimateObservationInput => ({
  observationId: '00000000-0000-4000-8000-000000000101',
  farmId: '00000000-0000-4000-8000-000000000001',
  observedAt: '2026-12-01T06:00:00Z',
  variableName: 'RAINFALL',
  value: 0,
  unit: 'mm',
  dataTier: 'RAW',
  sourceName: 'FIELD_STATION',
  sourceDatasetVersion: 'v1.0',
  originalSpatialResolutionMeters: 10,
  originalTemporalResolution: 'DAILY',
  qualityFlag: 'HIGH',
  missingDataStatus: 'PRESENT',
  ingestedAt: '2026-12-01T07:00:00Z',
  ...overrides,
});

const baseSat = (overrides: Partial<SatelliteObservationInput> = {}): SatelliteObservationInput => ({
  observationId: '00000000-0000-4000-8000-000000000201',
  sceneId: '00000000-0000-4000-8000-000000000301',
  farmId: '00000000-0000-4000-8000-000000000001',
  sensor: 'SENTINEL_2_MSI',
  acquisitionAt: '2026-12-01T08:30:00Z',
  bandOrIndex: 'NDVI',
  dataTier: 'DERIVED',
  value: 0.62,
  unit: 'DIMENSIONLESS_INDEX',
  aggregationStat: 'MEDIAN',
  spatialResolutionMeters: 10,
  cloudCoveragePercent: 4.5,
  validPixelRatio: 0.95,
  missingDataStatus: 'PRESENT',
  sourceSceneIdentifier: 'S2A_MSIL2A_20261201T081000_N0511_R021_T36PXT',
  processingVersionId: 's2.ndvi.v1',
  formulaApplied: '(B8 - B4) / (B8 + B4)',
  originalSourceProvenance: { provider: 'Copernicus Data Space', baseline: '05.11' },
  ingestedAt: '2026-12-01T12:00:00Z',
  ...overrides,
});

describe('Phase B8 Climate Observation Scientific Integrity', () => {
  it('distinguishes genuine zero rainfall from missing data', () => {
    const genuineZero = validateClimateObservation(baseClimate({ value: 0, missingDataStatus: 'PRESENT' }));
    assert.equal(genuineZero.valid, true);

    const missingAsNull = validateClimateObservation(
      baseClimate({ value: null, missingDataStatus: 'MISSING_SOURCE_GAP' }),
    );
    assert.equal(missingAsNull.valid, true);

    const missingEncodedAsZero = validateClimateObservation(
      baseClimate({ value: 0, missingDataStatus: 'MISSING_SOURCE_GAP' }),
    );
    assert.equal(missingEncodedAsZero.valid, false);
    assert.match(missingEncodedAsZero.errors[0], /never encode missing data/i);
  });

  it('requires interpolation method, derived formula, and forbids claiming finer resolution', () => {
    const badInterp = validateClimateObservation(
      baseClimate({ dataTier: 'INTERPOLATED', interpolationMethod: null }),
    );
    assert.equal(badInterp.valid, false);

    const goodInterp = validateClimateObservation(
      baseClimate({ dataTier: 'INTERPOLATED', interpolationMethod: 'IDW_POWER_2' }),
    );
    assert.equal(goodInterp.valid, true);

    const badRes = validateClimateObservation(
      baseClimate({ originalSpatialResolutionMeters: 9000, claimedSpatialResolutionMeters: 100 }),
    );
    assert.equal(badRes.valid, false);
    assert.match(badRes.errors[0], /finer than original source/i);

    const badDerived = validateClimateObservation(
      baseClimate({
        variableName: 'VAPOR_PRESSURE_DEFICIT',
        unit: 'kPa',
        value: 1.4,
        dataTier: 'DERIVED',
        formulaApplied: null,
      }),
    );
    assert.equal(badDerived.valid, false);
  });

  it('validates soil moisture depth interval metadata and physical bounds', () => {
    const noDepth = validateClimateObservation(
      baseClimate({ variableName: 'SOIL_MOISTURE', unit: 'm3/m3', value: 0.28 }),
    );
    assert.equal(noDepth.valid, true);
    assert.ok(noDepth.warnings.length > 0);

    const partialDepth = validateClimateObservation(
      baseClimate({ variableName: 'SOIL_MOISTURE', unit: 'm3/m3', value: 0.28, soilDepthCmMin: 0 }),
    );
    assert.equal(partialDepth.valid, false);

    const badRh = validateClimateObservation(
      baseClimate({ variableName: 'RELATIVE_HUMIDITY', unit: 'percent', value: 120 }),
    );
    assert.equal(badRh.valid, false);
  });
});

describe('Phase B8 Satellite Observation Integrity & Formula Verification', () => {
  it('enforces explicit NDWI variants and rejects ambiguous bare NDWI', () => {
    const ambiguous = validateSatelliteObservation(baseSat({ bandOrIndex: 'NDWI' }));
    assert.equal(ambiguous.valid, false);
    assert.match(ambiguous.errors[0], /NDWI_MCFEETERS/);

    assert.equal(
      validateSatelliteObservation(
        baseSat({ bandOrIndex: 'NDWI_MCFEETERS', spatialResolutionMeters: 10, processingVersionId: 's2.ndwi_mcfeeters.v1', formulaApplied: '(B3 - B8) / (B3 + B8)' }),
      ).valid,
      true,
    );
    assert.equal(
      validateSatelliteObservation(
        baseSat({ bandOrIndex: 'NDWI_GAO', spatialResolutionMeters: 20, processingVersionId: 's2.ndwi_gao.v1', formulaApplied: '(B8 - B11) / (B8 + B11)' }),
      ).valid,
      true,
    );
    // NDWI_GAO uses 20m B11 -> claiming 10m resolution must fail
    const falseHighResGao = validateSatelliteObservation(
      baseSat({ bandOrIndex: 'NDWI_GAO', spatialResolutionMeters: 10, processingVersionId: 's2.ndwi_gao.v1', formulaApplied: '(B8 - B11) / (B8 + B11)' }),
    );
    assert.equal(falseHighResGao.valid, false);
    assert.match(falseHighResGao.errors[0], /20m/);
  });

  it('enforces 20m floor on red-edge indices and prohibits cloud coverage on Sentinel-1 SAR', () => {
    assert.equal(
      validateSatelliteObservation(
        baseSat({ bandOrIndex: 'NDRE', spatialResolutionMeters: 10, processingVersionId: 's2.ndre.v1', formulaApplied: '(B8 - B5) / (B8 + B5)' }),
      ).valid,
      false,
    );
    assert.equal(
      validateSatelliteObservation(
        baseSat({ bandOrIndex: 'CI_RED_EDGE', spatialResolutionMeters: 20, processingVersionId: 's2.ci_red_edge.v1', formulaApplied: '(B7 / B5) - 1' }),
      ).valid,
      true,
    );

    const sarWithCloudZero = validateSatelliteObservation(
      baseSat({
        sensor: 'SENTINEL_1_SAR',
        bandOrIndex: 'S1_VV_DB',
        dataTier: 'RAW',
        value: -11.4,
        unit: 'DB',
        cloudCoveragePercent: 0,
        processingVersionId: 's1.grd_backscatter_db.v1',
        formulaApplied: null,
      }),
    );
    assert.equal(sarWithCloudZero.valid, false);

    const sarValid = validateSatelliteObservation(
      baseSat({
        sensor: 'SENTINEL_1_SAR',
        bandOrIndex: 'S1_VH_DB',
        dataTier: 'RAW',
        value: -17.8,
        unit: 'DB',
        cloudCoveragePercent: null,
        processingVersionId: 's1.grd_backscatter_db.v1',
        formulaApplied: null,
      }),
    );
    assert.equal(sarValid.valid, true);
  });

  it('computes reference Sentinel-2 indices accurately and returns null on zero denominator', () => {
    const ndvi = computeReferenceSentinel2Index('NDVI', { B8: 0.6, B4: 0.2 });
    assert.ok(ndvi.value !== null && Math.abs(ndvi.value - 0.5) < 1e-9);
    assert.equal(ndvi.minEffectiveResolutionMeters, 10);

    const gao = computeReferenceSentinel2Index('NDWI_GAO', { B8: 0.5, B11: 0.3 });
    const mcfeeters = computeReferenceSentinel2Index('NDWI_MCFEETERS', { B3: 0.1, B8: 0.5 });
    assert.ok(gao.value !== null && mcfeeters.value !== null && gao.value !== mcfeeters.value);
    assert.equal(gao.minEffectiveResolutionMeters, 20);

    const ci = computeReferenceSentinel2Index('CI_RED_EDGE', { B7: 0.45, B5: 0.15 });
    assert.ok(ci.value !== null && Math.abs(ci.value - 2.0) < 1e-9);

    const zeroDen = computeReferenceSentinel2Index('NDVI', { B8: 0, B4: 0 });
    assert.equal(zeroDen.value, null);
  });

  it('keeps masked/missing satellite values strictly null rather than zero', () => {
    const maskedZero = validateSatelliteObservation(
      baseSat({ value: 0, missingDataStatus: 'CLOUD_MASKED' }),
    );
    assert.equal(maskedZero.valid, false);

    const maskedNull = validateSatelliteObservation(
      baseSat({ value: null, missingDataStatus: 'CLOUD_MASKED' }),
    );
    assert.equal(maskedNull.valid, true);
  });
});

describe('Phase B8 Scientific Label Integrity & T×C×H×W Leakage-Free Exports', () => {
  it('never labels unexamined farms as healthy and separates confirmed from suspected', () => {
    const unexamined = mapDiagnosisToScientificLabel('UNEXAMINED');
    assert.equal(unexamined.scientificLabel, 'UNEXAMINED_EXCLUDED');
    assert.equal(unexamined.eligibleForSupervisedGoldEval, false);
    assert.equal(unexamined.isUnexamined, true);

    const suspected = mapDiagnosisToScientificLabel('SUSPECTED');
    assert.equal(suspected.labelConfidenceTier, 'SILVER_SUSPECTED');
    assert.equal(suspected.eligibleForSupervisedGoldEval, false);

    const confirmed = mapDiagnosisToScientificLabel('CONFIRMED');
    assert.equal(confirmed.scientificLabel, 'CONFIRMED_DISEASE_POSITIVE');
    assert.equal(confirmed.labelConfidenceTier, 'GOLD_EXPERT_CONFIRMED');
    assert.equal(confirmed.eligibleForSupervisedGoldEval, true);

    const ruledOut = mapDiagnosisToScientificLabel('RULED_OUT');
    assert.equal(ruledOut.scientificLabel, 'CONFIRMED_RULED_OUT');
    assert.equal(ruledOut.labelConfidenceTier, 'GOLD_EXPERT_CONFIRMED');
    assert.equal(ruledOut.eligibleForSupervisedGoldEval, true);
  });

  it('builds deterministic farm-level splits and detects synthetic cross-split leakage', () => {
    const farms = Array.from({ length: 20 }, (_, i) => ({
      farmId: `farm-${i}`,
      diagnosisStatus: i % 3 === 0 ? ('CONFIRMED' as const) : i % 3 === 1 ? ('SUSPECTED' as const) : ('UNEXAMINED' as const),
      visitIds: [`v-${i}-1`, `v-${i}-2`],
      mediaIds: [`m-${i}-1`, `m-${i}-2`],
    }));

    const splitsA = buildFarmLevelSplits(farms, { train: 0.7, val: 0.15, test: 0.15 }, 123);
    const splitsB = buildFarmLevelSplits(farms, { train: 0.7, val: 0.15, test: 0.15 }, 123);
    assert.deepEqual(splitsA, splitsB);

    const cleanSamples = splitsA.flatMap((a) =>
      a.visitIds.map((vid) => ({
        sampleId: `s-${vid}`,
        farmId: a.farmId,
        visitId: vid,
        mediaIds: a.mediaIds,
        split: a.split,
      })),
    );
    assert.equal(validateNoFarmLeakage(splitsA, cleanSamples).leakFree, true);

    // Inject synthetic leakage: move one visit of farm-0 to a different split
    const target = splitsA[0];
    const leakedSplit = target.split === 'TRAIN' ? 'TEST' : 'TRAIN';
    const leaked = validateNoFarmLeakage(splitsA, [
      ...cleanSamples,
      { sampleId: 's-leak', farmId: target.farmId, visitId: target.visitIds[0], split: leakedSplit },
    ]);
    assert.equal(leaked.leakFree, false);
    assert.ok(leaked.errors.length >= 1);
  });

  it('builds T×C×H×W manifest with paired validity masks and NaN missing encoding', () => {
    const manifest = buildTCHWManifest({
      datasetId: '00000000-0000-4000-8000-000000000900',
      datasetName: 'potato_early_warning_core',
      datasetVersion: '1.0.0',
      temporalStepsT: 12,
      heightH: 64,
      widthW: 64,
      targetGridResolutionMeters: 20,
      temporalWindowStart: '2026-10-01T00:00:00Z',
      temporalWindowEnd: '2026-12-31T23:59:59Z',
      splitStrategy: 'FARM_GROUP_STRATIFIED',
      splitSeed: 42,
      dataChannels: [
        { name: 'NDVI', source: 'SENTINEL_2_MSI', unit: 'DIMENSIONLESS_INDEX', nativeResolutionMeters: 10, processingVersionId: 's2.ndvi.v1' },
        { name: 'NDWI_GAO', source: 'SENTINEL_2_MSI', unit: 'DIMENSIONLESS_INDEX', nativeResolutionMeters: 20, processingVersionId: 's2.ndwi_gao.v1' },
        { name: 'S1_VH_DB', source: 'SENTINEL_1_SAR', unit: 'DB', nativeResolutionMeters: 10, processingVersionId: 's1.grd_backscatter_db.v1' },
        { name: 'RAINFALL', source: 'CHIRPS', unit: 'mm', nativeResolutionMeters: 5500, processingVersionId: 'climate.rainfall.v1' },
      ],
    });

    assert.equal(manifest.tensorLayout, 'TCHW');
    assert.deepEqual(manifest.shape, { T: 12, C: 8, H: 64, W: 64 });
    assert.equal(manifest.labelPolicy.unexaminedAsHealthy, false);
    assert.equal(manifest.labelPolicy.confirmedSeparatedFromSuspected, true);
    assert.equal(manifest.channels[0].missingValueEncoding, 'NAN_FLOAT32');
    assert.equal(manifest.channels[1].isMaskChannel, true);
    assert.equal(manifest.channels[1].missingValueEncoding, 'ZERO_INVALID_ONE_VALID');
  });
});

describe('Phase B8 PostgreSQL Migration Contract (offline)', () => {
  it('defines climate, satellite, TCHW splits, immutability triggers, and zero Google Cloud/Firebase', () => {
    const up = readFileSync(join(process.cwd(), 'db/migrations/0004_phase_b8_scientific_readiness.sql'), 'utf8');
    const down = readFileSync(join(process.cwd(), 'db/migrations/0004_phase_b8_scientific_readiness.down.sql'), 'utf8');
    const upNoComments = up.replace(/--.*$/gm, '');

    assert.match(up, /CREATE TABLE IF NOT EXISTS scientific_grid_cells/);
    assert.match(up, /CREATE TABLE IF NOT EXISTS scientific_processing_versions/);
    assert.match(up, /CREATE TABLE IF NOT EXISTS climate_observations/);
    assert.match(up, /CREATE TABLE IF NOT EXISTS satellite_scenes/);
    assert.match(up, /CREATE TABLE IF NOT EXISTS satellite_observations/);
    assert.match(up, /CREATE TABLE IF NOT EXISTS ml_dataset_manifests/);
    assert.match(up, /CREATE TABLE IF NOT EXISTS ml_dataset_farm_splits/);
    assert.match(up, /CREATE TABLE IF NOT EXISTS ml_dataset_samples/);
    assert.match(up, /NDWI_MCFEETERS/);
    assert.match(up, /NDWI_GAO/);
    assert.match(up, /MNDWI_XU/);
    assert.match(up, /FOREIGN KEY \(dataset_id, farm_id, split\)/);
    assert.match(up, /trg_climate_obs_immutable/);
    assert.match(up, /trg_sat_obs_immutable/);
    assert.match(up, /CREATE OR REPLACE VIEW v_farm_scientific_labels/);
    assert.doesNotMatch(upNoComments, /firebase|cloudsql|cloud sql|google cloud|@google-cloud/i);

    assert.match(down, /DROP VIEW IF EXISTS v_farm_scientific_labels/);
    assert.match(down, /DROP TABLE IF EXISTS ml_dataset_samples/);
    assert.match(down, /DROP TABLE IF EXISTS satellite_observations/);
    assert.match(down, /DROP TABLE IF EXISTS climate_observations/);
  });
});
