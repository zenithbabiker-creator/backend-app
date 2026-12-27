import { createHash } from 'node:crypto';
import type {
  DatasetSplit,
  ExportSampleRef,
  FarmSplitAssignment,
  FarmSplitCandidate,
  SplitStrategy,
  TCHWChannelSpec,
  TCHWDatasetManifest,
} from './types.js';
import { mapDiagnosisToScientificLabel } from './validator.js';

export interface SplitRatios {
  train: number;
  val: number;
  test: number;
}

/**
 * Deterministic farm-level split assignment (group-by farmId).
 * Prevents any visits or images from the same farm from appearing in multiple splits.
 */
export function buildFarmLevelSplits(
  farms: FarmSplitCandidate[],
  ratios: SplitRatios = { train: 0.7, val: 0.15, test: 0.15 },
  seed = 42,
): FarmSplitAssignment[] {
  const sum = ratios.train + ratios.val + ratios.test;
  if (Math.abs(sum - 1.0) > 1e-6 || ratios.train <= 0 || ratios.val < 0 || ratios.test < 0) {
    throw new Error('Split ratios must be non-negative (train > 0) and sum to 1.0.');
  }

  const seenFarms = new Set<string>();
  const assignments: FarmSplitAssignment[] = [];

  for (const farm of farms) {
    if (seenFarms.has(farm.farmId)) {
      throw new Error(`Duplicate farmId "${farm.farmId}" supplied to farm-level split builder.`);
    }
    seenFarms.add(farm.farmId);

    const hash = createHash('sha256').update(`${seed}:${farm.farmId}`).digest();
    const bucket = hash.readUInt32BE(0) / 0xffffffff;

    let split: DatasetSplit;
    if (bucket < ratios.train) {
      split = 'TRAIN';
    } else if (bucket < ratios.train + ratios.val) {
      split = 'VAL';
    } else {
      split = 'TEST';
    }

    const label = mapDiagnosisToScientificLabel(farm.diagnosisStatus);
    assignments.push({
      farmId: farm.farmId,
      split,
      scientificLabel: label.scientificLabel,
      labelConfidenceTier: label.labelConfidenceTier,
      visitIds: [...farm.visitIds],
      mediaIds: [...farm.mediaIds],
    });
  }

  return assignments;
}

/**
 * Verifies zero data leakage across TRAIN / VAL / TEST at farm, visit, and media levels.
 */
export function validateNoFarmLeakage(
  assignments: FarmSplitAssignment[],
  samples: ExportSampleRef[],
): { leakFree: boolean; errors: string[] } {
  const errors: string[] = [];
  const farmToSplit = new Map<string, DatasetSplit>();
  const visitToSplit = new Map<string, DatasetSplit>();
  const mediaToSplit = new Map<string, DatasetSplit>();

  for (const a of assignments) {
    const existingFarmSplit = farmToSplit.get(a.farmId);
    if (existingFarmSplit && existingFarmSplit !== a.split) {
      errors.push(`Farm ${a.farmId} appears in both ${existingFarmSplit} and ${a.split}.`);
    }
    farmToSplit.set(a.farmId, a.split);

    for (const vid of a.visitIds) {
      const existing = visitToSplit.get(vid);
      if (existing && existing !== a.split) {
        errors.push(`Visit ${vid} leaks across ${existing} and ${a.split}.`);
      }
      visitToSplit.set(vid, a.split);
    }

    for (const mid of a.mediaIds) {
      const existing = mediaToSplit.get(mid);
      if (existing && existing !== a.split) {
        errors.push(`Media ${mid} leaks across ${existing} and ${a.split}.`);
      }
      mediaToSplit.set(mid, a.split);
    }
  }

  for (const s of samples) {
    const expectedFarmSplit = farmToSplit.get(s.farmId);
    if (!expectedFarmSplit) {
      errors.push(`Sample ${s.sampleId} references farm ${s.farmId} missing from split assignments.`);
    } else if (expectedFarmSplit !== s.split) {
      errors.push(
        `Sample ${s.sampleId} assigned to ${s.split}, conflicting with farm ${s.farmId} split ${expectedFarmSplit}.`,
      );
    }

    if (s.visitId) {
      const expectedVisitSplit = visitToSplit.get(s.visitId);
      if (expectedVisitSplit && expectedVisitSplit !== s.split) {
        errors.push(`Sample ${s.sampleId} visit ${s.visitId} leaks across ${expectedVisitSplit} and ${s.split}.`);
      }
    }

    for (const mid of s.mediaIds ?? []) {
      const expectedMediaSplit = mediaToSplit.get(mid);
      if (expectedMediaSplit && expectedMediaSplit !== s.split) {
        errors.push(`Sample ${s.sampleId} media ${mid} leaks across ${expectedMediaSplit} and ${s.split}.`);
      }
    }
  }

  return { leakFree: errors.length === 0, errors };
}

/**
 * Builds a reproducible T x C x H x W dataset manifest with paired validity mask channels
 * and strict missing-value encoding (NaN float32 + explicit mask channel, never 0.0).
 */
export function buildTCHWManifest(input: {
  datasetId: string;
  datasetName: string;
  datasetVersion: string;
  temporalStepsT: number;
  heightH: number;
  widthW: number;
  targetGridResolutionMeters: number;
  temporalWindowStart: string;
  temporalWindowEnd: string;
  splitStrategy: SplitStrategy;
  splitSeed: number;
  dataChannels: Array<{
    name: string;
    source: string;
    unit: string;
    nativeResolutionMeters: number;
    processingVersionId: string | null;
  }>;
}): TCHWDatasetManifest {
  if (input.temporalStepsT < 1 || input.heightH < 1 || input.widthW < 1) {
    throw new Error('Tensor dimensions T, H, and W must each be >= 1.');
  }
  if (input.dataChannels.length === 0) {
    throw new Error('At least one scientific data channel is required.');
  }

  const channels: TCHWChannelSpec[] = [];
  let idx = 0;

  for (const ch of input.dataChannels) {
    channels.push({
      channelIndex: idx++,
      name: ch.name,
      source: ch.source,
      unit: ch.unit,
      nativeResolutionMeters: ch.nativeResolutionMeters,
      isMaskChannel: false,
      missingValueEncoding: 'NAN_FLOAT32',
      processingVersionId: ch.processingVersionId,
    });
    // Explicit paired validity mask channel prevents confusing missing values with numeric zero
    channels.push({
      channelIndex: idx++,
      name: `${ch.name}__VALID_MASK`,
      source: ch.source,
      unit: 'BINARY_FLAG',
      nativeResolutionMeters: ch.nativeResolutionMeters,
      isMaskChannel: true,
      missingValueEncoding: 'ZERO_INVALID_ONE_VALID',
      processingVersionId: ch.processingVersionId,
    });
  }

  return {
    datasetId: input.datasetId,
    datasetName: input.datasetName,
    datasetVersion: input.datasetVersion,
    schemaVersion: 1,
    tensorLayout: 'TCHW',
    shape: {
      T: input.temporalStepsT,
      C: channels.length,
      H: input.heightH,
      W: input.widthW,
    },
    targetGridResolutionMeters: input.targetGridResolutionMeters,
    temporalWindowStart: input.temporalWindowStart,
    temporalWindowEnd: input.temporalWindowEnd,
    splitStrategy: input.splitStrategy,
    splitSeed: input.splitSeed,
    labelPolicy: {
      unexaminedAsHealthy: false,
      confirmedSeparatedFromSuspected: true,
      goldEvalAllowedLabels: ['CONFIRMED_DISEASE_POSITIVE', 'CONFIRMED_RULED_OUT'],
      silverOnlyLabels: ['SUSPECTED_UNCONFIRMED'],
      excludedLabels: ['INCONCLUSIVE', 'PENDING_REVIEW', 'UNEXAMINED_EXCLUDED'],
    },
    channels,
  };
}
