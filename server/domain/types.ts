import type {
  AffectedAreaGeometryType,
  AffectedAreaType,
  BoundaryGeometryType,
  BoundarySource,
  DiagnosisSummaryStatus,
  ExpertReviewWorkflowStatus,
  LocationQuality,
  ObservationSource,
  PlantingDatePrecision,
  PotatoGrowthStage,
  SymptomCategory,
  SymptomSeverity,
  SymptomStatus,
  SyncStatus,
} from './enums.ts';

export type GeoJsonPosition = [number, number] | [number, number, number];

export interface GeoJsonPoint {
  type: 'Point';
  coordinates: GeoJsonPosition;
  crs?: unknown;
}

export interface GeoJsonPolygon {
  type: 'Polygon';
  coordinates: GeoJsonPosition[][];
  crs?: unknown;
}

export interface GeoJsonMultiPolygon {
  type: 'MultiPolygon';
  coordinates: GeoJsonPosition[][][];
  crs?: unknown;
}

export type ValidatedBoundaryGeometry = GeoJsonPolygon | GeoJsonMultiPolygon;
export type ValidatedAffectedAreaGeometry =
  | GeoJsonPoint
  | GeoJsonPolygon
  | GeoJsonMultiPolygon;

export interface FarmRecord {
  farmId: string;
  shortCode: string;
  farmNameOrCode: string;
  /** Stored privately; masked in responses when viewer lacks PII authorization. */
  farmerReference: string | null;
  state: string;
  locality: string;
  areaName: string;

  latitude: number | null;
  longitude: number | null;
  gpsAccuracyMeters: number | null;
  locationQuality: LocationQuality | null;
  locationCapturedAt: string | null;

  cropType: string | null;
  potatoVariety: string | null;
  plantingDate: string | null;
  plantingDatePrecision: PlantingDatePrecision | null;
  plantingDateSource: string | null;
  farmAreaHectares: number | null;
  notes: string | null;

  diagnosisSummaryStatus: DiagnosisSummaryStatus;
  ownerUserId: string;
  assignedExpertUserIds: string[];
  registeredAt: string;
  registeredByName: string;
  installationId: string | null;

  createdAt: string;
  updatedAt: string;
  createdByUserId: string;
  updatedByUserId: string;
}

export interface FarmPublicDto extends Omit<FarmRecord, 'farmerReference'> {
  farmerReference: string | null;
  farmerReferenceMasked: boolean;
}

export interface FarmBoundaryRecord {
  boundaryId: string;
  farmId: string;
  versionNumber: number;
  label: string | null;
  geometryType: BoundaryGeometryType;
  /** Original raw GeoJSON string preserved verbatim. */
  rawGeoJson: string;
  srid: 4326;
  isGeometryValid: boolean;
  geometryValidationReason: string | null;
  serverAreaHectares: number | null;
  serverCentroidLat: number | null;
  serverCentroidLon: number | null;
  clientAreaHectares: number | null;
  clientCentroidLat: number | null;
  clientCentroidLon: number | null;
  boundarySource: BoundarySource;
  boundaryQuality: LocationQuality;
  capturedAt: string;
  notes: string | null;
  isCurrent: boolean;
  installationId: string | null;
  createdAt: string;
  serverReceivedAt: string;
  createdByUserId: string;
  warnings: string[];
}

export interface VisitRecord {
  visitId: string;
  farmId: string;
  visitedAt: string;
  recordedByUserId: string;
  recordedByName: string;
  latitude: number | null;
  longitude: number | null;
  gpsAccuracyMeters: number | null;
  locationQuality: LocationQuality | null;
  locationCapturedAt: string | null;
  growthStage: PotatoGrowthStage;
  symptomStatus: SymptomStatus;
  symptomSeverity: SymptomSeverity | null;
  firstSymptomObservedAt: string | null;
  observationSource: ObservationSource;
  fieldNotes: string | null;
  /** Initial immutable review status captured on visit creation. */
  reviewStatus: ExpertReviewWorkflowStatus;
  syncStatus: SyncStatus;
  idempotencyKey: string | null;
  clientCreatedAt: string | null;
  installationId: string | null;
  serverReceivedAt: string;
  createdByUserId: string;
}

export interface VisitReviewStatusEventRecord {
  eventId: string;
  visitId: string;
  farmId: string;
  previousStatus: ExpertReviewWorkflowStatus | null;
  newStatus: ExpertReviewWorkflowStatus;
  reason: string | null;
  changedByUserId: string;
  changedAt: string;
}

export interface VisitDto extends VisitRecord {
  currentReviewStatus: ExpertReviewWorkflowStatus;
  warnings: string[];
}

export interface VisitSymptomRecord {
  symptomId: string;
  farmId: string;
  visitId: string;
  category: SymptomCategory;
  affectedPart: string | null;
  description: string;
  severity: SymptomSeverity | null;
  notes: string | null;
  installationId: string | null;
  observedAt: string | null;
  createdAt: string;
  serverReceivedAt: string;
  createdByUserId: string;
}

export interface AffectedAreaRecord {
  areaId: string;
  farmId: string;
  visitId: string;
  areaType: AffectedAreaType;
  geometryType: AffectedAreaGeometryType;
  rawGeoJson: string;
  srid: 4326;
  isGeometryValid: boolean;
  geometryValidationReason: string | null;
  serverAreaHectares: number | null;
  serverCentroidLat: number | null;
  serverCentroidLon: number | null;
  clientAreaHectares: number | null;
  geometryQuality: LocationQuality;
  capturedAt: string;
  description: string | null;
  notes: string | null;
  installationId: string | null;
  createdAt: string;
  serverReceivedAt: string;
  createdByUserId: string;
  warnings: string[];
}

export interface DuplicateFarmCandidate {
  farmId: string;
  shortCode: string;
  farmNameOrCode: string;
  state: string;
  locality: string;
  areaName: string;
  distanceMeters: number | null;
  nameSimilarity: number;
  matchReasons: string[];
  matchScore: number;
  /** Strictly read-only detection — never auto-merged. */
  autoMerged: false;
}

export interface CreateFarmInput {
  farmId?: string;
  farmNameOrCode: string;
  farmerReference?: string | null;
  state: string;
  locality: string;
  areaName?: string;
  latitude?: number | null;
  longitude?: number | null;
  gpsAccuracyMeters?: number | null;
  locationQuality?: LocationQuality | null;
  locationCapturedAt?: string | null;
  cropType?: string | null;
  potatoVariety?: string | null;
  plantingDate?: string | null;
  plantingDatePrecision?: PlantingDatePrecision | null;
  plantingDateSource?: string | null;
  farmAreaHectares?: number | null;
  notes?: string | null;
  registeredAt?: string | null;
  registeredByName?: string | null;
  ownerUserId?: string;
  installationId?: string | null;
}

export interface UpdateFarmInput {
  farmNameOrCode?: string;
  farmerReference?: string | null;
  areaName?: string;
  latitude?: number | null;
  longitude?: number | null;
  gpsAccuracyMeters?: number | null;
  locationQuality?: LocationQuality | null;
  locationCapturedAt?: string | null;
  cropType?: string | null;
  potatoVariety?: string | null;
  plantingDate?: string | null;
  plantingDatePrecision?: PlantingDatePrecision | null;
  plantingDateSource?: string | null;
  farmAreaHectares?: number | null;
  notes?: string | null;
}

export interface CreateBoundaryInput {
  boundaryId?: string;
  label?: string | null;
  geometry: unknown;
  srid?: number;
  boundarySource: BoundarySource;
  boundaryQuality: LocationQuality;
  capturedAt: string;
  notes?: string | null;
  clientAreaHectares?: number | null;
  clientCentroidLat?: number | null;
  clientCentroidLon?: number | null;
  installationId?: string | null;
}

export interface CreateVisitInput {
  visitId?: string;
  visitedAt: string;
  latitude?: number | null;
  longitude?: number | null;
  gpsAccuracyMeters?: number | null;
  locationQuality?: LocationQuality | null;
  locationCapturedAt?: string | null;
  growthStage: PotatoGrowthStage;
  symptomStatus: SymptomStatus;
  symptomSeverity?: SymptomSeverity | null;
  firstSymptomObservedAt?: string | null;
  observationSource: ObservationSource;
  fieldNotes?: string | null;
  reviewStatus?: ExpertReviewWorkflowStatus;
  syncStatus?: SyncStatus;
  idempotencyKey?: string | null;
  clientCreatedAt?: string | null;
  installationId?: string | null;
}

export interface CreateSymptomInput {
  symptomId?: string;
  category: SymptomCategory;
  affectedPart?: string | null;
  description: string;
  severity?: SymptomSeverity | null;
  notes?: string | null;
  observedAt?: string | null;
  installationId?: string | null;
}

export interface CreateAffectedAreaInput {
  areaId?: string;
  areaType: AffectedAreaType;
  geometry: unknown;
  srid?: number;
  geometryQuality: LocationQuality;
  capturedAt: string;
  description?: string | null;
  notes?: string | null;
  clientAreaHectares?: number | null;
  installationId?: string | null;
}

export interface DuplicateSearchInput {
  excludeFarmId?: string;
  farmNameOrCode?: string;
  state?: string;
  locality?: string;
  latitude?: number | null;
  longitude?: number | null;
  radiusMeters?: number;
  limit?: number;
}
