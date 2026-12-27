import { AppError } from '../auth/errors.ts';
import type {
  AffectedAreaGeometryType,
  BoundaryGeometryType,
  BoundarySource,
  LocationQuality,
} from './enums.ts';
import type {
  GeoJsonMultiPolygon,
  GeoJsonPoint,
  GeoJsonPolygon,
  GeoJsonPosition,
  ValidatedAffectedAreaGeometry,
  ValidatedBoundaryGeometry,
} from './types.ts';

export const WGS84_SRID = 4326;
const EARTH_RADIUS_METERS = 6_378_137.0;
const DEG_TO_RAD = Math.PI / 180;

// Sudan bounding box used strictly for plausibility warnings (never hard reject)
const SUDAN_BBOX = {
  minLon: 21.8,
  maxLon: 38.6,
  minLat: 8.6,
  maxLat: 23.2,
};

const ALLOWED_WGS84_CRS_NAMES = new Set([
  'EPSG:4326',
  'urn:ogc:def:crs:EPSG::4326',
  'urn:ogc:def:crs:OGC:1.3:CRS84',
]);

export interface ParsedGeometryResult<T> {
  geometry: T;
  geometryType: BoundaryGeometryType | AffectedAreaGeometryType;
  rawGeoJson: string;
  srid: 4326;
  isValid: boolean;
  validationReason: string | null;
  areaHectares: number | null;
  centroidLat: number | null;
  centroidLon: number | null;
  warnings: string[];
}

export function validateSrid(srid?: unknown): 4326 {
  if (srid === undefined || srid === null) return WGS84_SRID;
  if (typeof srid !== 'number' || !Number.isInteger(srid) || srid !== WGS84_SRID) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `Unsupported SRID '${String(srid)}'. Only WGS84 (EPSG:4326) is accepted.`,
    );
  }
  return WGS84_SRID;
}

export function assertValidCrsIfPresent(obj: Record<string, unknown>): void {
  if (!('crs' in obj) || obj.crs === undefined || obj.crs === null) return;
  if (typeof obj.crs !== 'object' || Array.isArray(obj.crs)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Invalid GeoJSON crs field.');
  }
  const crs = obj.crs as Record<string, unknown>;
  const props =
    crs.properties && typeof crs.properties === 'object' && !Array.isArray(crs.properties)
      ? (crs.properties as Record<string, unknown>)
      : null;
  const name = typeof props?.name === 'string' ? props.name.trim() : '';
  if (!name || !ALLOWED_WGS84_CRS_NAMES.has(name)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `Unsupported GeoJSON CRS '${name || 'unknown'}'. Only WGS84 (EPSG:4326 / CRS84) is allowed.`,
    );
  }
}

export function assertValidWgs84Coord(
  lon: unknown,
  lat: unknown,
  context: string,
): [number, number] {
  if (
    typeof lon !== 'number' ||
    typeof lat !== 'number' ||
    !Number.isFinite(lon) ||
    !Number.isFinite(lat)
  ) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `${context}: longitude and latitude must be finite numbers.`,
    );
  }
  if (lon < -180 || lon > 180) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `${context}: longitude ${lon} is out of WGS84 range [-180, 180].`,
    );
  }
  if (lat < -90 || lat > 90) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `${context}: latitude ${lat} is out of WGS84 range [-90, 90].`,
    );
  }
  return [lon, lat];
}

export function isOutsideSudanPlausibilityBox(lon: number, lat: number): boolean {
  return (
    lon < SUDAN_BBOX.minLon ||
    lon > SUDAN_BBOX.maxLon ||
    lat < SUDAN_BBOX.minLat ||
    lat > SUDAN_BBOX.maxLat
  );
}

/**
 * Prevents silently promoting approximate sources or weak GPS accuracy into EXACT quality.
 */
export function enforceQualityIntegrity(params: {
  declaredQuality: LocationQuality;
  source?: BoundarySource;
  gpsAccuracyMeters?: number | null;
}): void {
  const { declaredQuality, source, gpsAccuracyMeters } = params;
  if (declaredQuality !== 'EXACT') return;

  if (source === 'ESTIMATED' || source === 'MANUAL_DRAW') {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `Boundary source '${source}' cannot be classified as EXACT quality.`,
    );
  }
  if (
    typeof gpsAccuracyMeters === 'number' &&
    Number.isFinite(gpsAccuracyMeters) &&
    gpsAccuracyMeters > 5
  ) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `GPS accuracy (${gpsAccuracyMeters}m) cannot be classified as EXACT quality.`,
    );
  }
}

function validatePosition(raw: unknown, context: string): GeoJsonPosition {
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > 3) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `${context}: position must be [longitude, latitude] or [longitude, latitude, altitude].`,
    );
  }
  const [lon, lat] = assertValidWgs84Coord(raw[0], raw[1], context);
  if (raw.length === 3) {
    if (typeof raw[2] !== 'number' || !Number.isFinite(raw[2])) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `${context}: altitude must be a finite number when supplied.`,
      );
    }
    return [lon, lat, raw[2]];
  }
  return [lon, lat];
}

function positionsEqual(a: GeoJsonPosition, b: GeoJsonPosition): boolean {
  return a[0] === b[0] && a[1] === b[1];
}

function segmentsProperlyIntersect(
  a1: GeoJsonPosition,
  a2: GeoJsonPosition,
  b1: GeoJsonPosition,
  b2: GeoJsonPosition,
): boolean {
  const orient = (p: GeoJsonPosition, q: GeoJsonPosition, r: GeoJsonPosition): number =>
    (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);

  const o1 = orient(a1, a2, b1);
  const o2 = orient(a1, a2, b2);
  const o3 = orient(b1, b2, a1);
  const o4 = orient(b1, b2, a2);

  return (
    ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) &&
    ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))
  );
}

function ringHasSelfIntersection(ring: GeoJsonPosition[]): boolean {
  const edges = ring.length - 1;
  if (edges < 4) return false;
  for (let i = 0; i < edges; i++) {
    for (let j = i + 1; j < edges; j++) {
      // Skip adjacent edges and closing edge meeting first edge
      if (j === i || j === i + 1 || (i === 0 && j === edges - 1)) continue;
      if (segmentsProperlyIntersect(ring[i], ring[i + 1], ring[j], ring[j + 1])) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Spherical excess area estimate (square meters) matching Android SpatialModels.kt
 * and approximating PostGIS ST_Area(geom::geography).
 */
export function computeRingAreaSquareMeters(ring: GeoJsonPosition[]): number {
  if (ring.length < 4) return 0;
  let total = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const p1 = ring[i];
    const p2 = ring[i + 1];
    total +=
      (p2[0] - p1[0]) *
      DEG_TO_RAD *
      (2 + Math.sin(p1[1] * DEG_TO_RAD) + Math.sin(p2[1] * DEG_TO_RAD));
  }
  return Math.abs((total * EARTH_RADIUS_METERS * EARTH_RADIUS_METERS) / 2);
}

function computePolygonAreaSquareMeters(polygon: GeoJsonPolygon['coordinates']): number {
  const outer = computeRingAreaSquareMeters(polygon[0]);
  let holes = 0;
  for (let i = 1; i < polygon.length; i++) {
    holes += computeRingAreaSquareMeters(polygon[i]);
  }
  return Math.max(0, outer - holes);
}

function computeRingCentroid(ring: GeoJsonPosition[]): { lat: number; lon: number } | null {
  const count = ring.length - 1; // Exclude closing duplicate vertex
  if (count < 3) return null;
  let area2 = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < count; i++) {
    const [x0, y0] = ring[i];
    const [x1, y1] = ring[i + 1];
    const cross = x0 * y1 - x1 * y0;
    area2 += cross;
    cx += (x0 + x1) * cross;
    cy += (y0 + y1) * cross;
  }
  if (Math.abs(area2) > 1e-12) {
    return { lon: cx / (3 * area2), lat: cy / (3 * area2) };
  }
  let sumLon = 0;
  let sumLat = 0;
  for (let i = 0; i < count; i++) {
    sumLon += ring[i][0];
    sumLat += ring[i][1];
  }
  return { lon: sumLon / count, lat: sumLat / count };
}

function validatePolygonCoordinates(
  rawCoords: unknown,
  context: string,
): {
  coords: GeoJsonPosition[][];
  isValid: boolean;
  reasons: string[];
  areaSqM: number;
  centroid: { lat: number; lon: number } | null;
  warnings: string[];
} {
  if (!Array.isArray(rawCoords) || rawCoords.length === 0) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `${context}: Polygon coordinates must contain at least one linear ring.`,
    );
  }

  const rings: GeoJsonPosition[][] = [];
  const reasons: string[] = [];
  const warnings: string[] = [];

  for (let r = 0; r < rawCoords.length; r++) {
    const rawRing = rawCoords[r];
    if (!Array.isArray(rawRing) || rawRing.length < 4) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `${context}: linear ring ${r} must contain at least 4 positions (closed ring).`,
      );
    }
    const ring = rawRing.map((pos, idx) =>
      validatePosition(pos, `${context}.ring[${r}][${idx}]`),
    );
    if (!positionsEqual(ring[0], ring[ring.length - 1])) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `${context}: linear ring ${r} must be closed (first and last positions equal).`,
      );
    }
    if (ringHasSelfIntersection(ring)) {
      reasons.push(`Self-intersection detected in ring ${r}`);
    }
    for (const pos of ring) {
      if (isOutsideSudanPlausibilityBox(pos[0], pos[1])) {
        warnings.push('Coordinates fall outside typical Sudan geographic bounds.');
        break;
      }
    }
    rings.push(ring);
  }

  const areaSqM = computePolygonAreaSquareMeters(rings);
  if (areaSqM <= 0) {
    reasons.push('Polygon has zero or degenerate area');
  }
  const centroid = computeRingCentroid(rings[0]);

  return {
    coords: rings,
    isValid: reasons.length === 0,
    reasons,
    areaSqM,
    centroid,
    warnings,
  };
}

function parseGeoJsonInput(raw: unknown): {
  parsed: Record<string, unknown>;
  rawGeoJson: string;
} {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) {
      throw new AppError(400, 'VALIDATION_ERROR', 'geometry GeoJSON string cannot be empty.');
    }
    let decoded: unknown;
    try {
      decoded = JSON.parse(trimmed);
    } catch {
      throw new AppError(400, 'VALIDATION_ERROR', 'geometry is not valid JSON.');
    }
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'GeoJSON geometry must be an object.');
    }
    return { parsed: decoded as Record<string, unknown>, rawGeoJson: raw };
  }

  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return {
      parsed: raw as Record<string, unknown>,
      rawGeoJson: JSON.stringify(raw),
    };
  }

  throw new AppError(
    400,
    'VALIDATION_ERROR',
    'geometry must be a GeoJSON object or JSON-encoded GeoJSON string.',
  );
}

export function validateBoundaryGeoJson(
  rawGeometry: unknown,
  sridInput?: unknown,
): ParsedGeometryResult<ValidatedBoundaryGeometry> {
  const srid = validateSrid(sridInput);
  const { parsed, rawGeoJson } = parseGeoJsonInput(rawGeometry);
  assertValidCrsIfPresent(parsed);

  const type = parsed.type;
  if (type !== 'Polygon' && type !== 'MultiPolygon') {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `Boundary geometry must be 'Polygon' or 'MultiPolygon' (received '${String(type)}').`,
    );
  }

  if (type === 'Polygon') {
    const poly = validatePolygonCoordinates(parsed.coordinates, 'Polygon');
    const geometry: GeoJsonPolygon = { type: 'Polygon', coordinates: poly.coords };
    return {
      geometry,
      geometryType: 'POLYGON',
      rawGeoJson,
      srid,
      isValid: poly.isValid,
      validationReason: poly.reasons.length ? poly.reasons.join('; ') : null,
      areaHectares: poly.areaSqM > 0 ? Number((poly.areaSqM / 10_000).toFixed(6)) : 0,
      centroidLat: poly.centroid ? Number(poly.centroid.lat.toFixed(7)) : null,
      centroidLon: poly.centroid ? Number(poly.centroid.lon.toFixed(7)) : null,
      warnings: [...new Set(poly.warnings)],
    };
  }

  if (!Array.isArray(parsed.coordinates) || parsed.coordinates.length === 0) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'MultiPolygon coordinates must contain at least one polygon.',
    );
  }

  const polygons: GeoJsonPosition[][][] = [];
  const reasons: string[] = [];
  const warnings: string[] = [];
  let totalAreaSqM = 0;
  let weightedLon = 0;
  let weightedLat = 0;

  for (let p = 0; p < parsed.coordinates.length; p++) {
    const poly = validatePolygonCoordinates(
      parsed.coordinates[p],
      `MultiPolygon[${p}]`,
    );
    polygons.push(poly.coords);
    reasons.push(...poly.reasons.map((r) => `Polygon[${p}]: ${r}`));
    warnings.push(...poly.warnings);
    totalAreaSqM += poly.areaSqM;
    if (poly.centroid && poly.areaSqM > 0) {
      weightedLon += poly.centroid.lon * poly.areaSqM;
      weightedLat += poly.centroid.lat * poly.areaSqM;
    }
  }

  const geometry: GeoJsonMultiPolygon = {
    type: 'MultiPolygon',
    coordinates: polygons,
  };
  return {
    geometry,
    geometryType: 'MULTIPOLYGON',
    rawGeoJson,
    srid,
    isValid: reasons.length === 0,
    validationReason: reasons.length ? reasons.join('; ') : null,
    areaHectares: totalAreaSqM > 0 ? Number((totalAreaSqM / 10_000).toFixed(6)) : 0,
    centroidLat:
      totalAreaSqM > 0 ? Number((weightedLat / totalAreaSqM).toFixed(7)) : null,
    centroidLon:
      totalAreaSqM > 0 ? Number((weightedLon / totalAreaSqM).toFixed(7)) : null,
    warnings: [...new Set(warnings)],
  };
}

export function validateAffectedAreaGeoJson(
  rawGeometry: unknown,
  sridInput?: unknown,
): ParsedGeometryResult<ValidatedAffectedAreaGeometry> {
  const srid = validateSrid(sridInput);
  const { parsed, rawGeoJson } = parseGeoJsonInput(rawGeometry);
  assertValidCrsIfPresent(parsed);

  if (parsed.type === 'Point') {
    const pos = validatePosition(parsed.coordinates, 'Point');
    const warnings = isOutsideSudanPlausibilityBox(pos[0], pos[1])
      ? ['Coordinates fall outside typical Sudan geographic bounds.']
      : [];
    const geometry: GeoJsonPoint = { type: 'Point', coordinates: pos };
    return {
      geometry,
      geometryType: 'POINT',
      rawGeoJson,
      srid,
      isValid: true,
      validationReason: null,
      areaHectares: null,
      centroidLat: pos[1],
      centroidLon: pos[0],
      warnings,
    };
  }

  if (parsed.type === 'Polygon' || parsed.type === 'MultiPolygon') {
    return validateBoundaryGeoJson(rawGeometry, sridInput);
  }

  throw new AppError(
    400,
    'VALIDATION_ERROR',
    `Affected area geometry must be 'Point', 'Polygon', or 'MultiPolygon' (received '${String(parsed.type)}').`,
  );
}

/**
 * Haversine geodesic distance in meters between two WGS84 points.
 */
export function haversineDistanceMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const dLat = (lat2 - lat1) * DEG_TO_RAD;
  const dLon = (lon2 - lon1) * DEG_TO_RAD;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * DEG_TO_RAD) *
      Math.cos(lat2 * DEG_TO_RAD) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_METERS * c;
}

/**
 * Normalized Dice-coefficient trigram similarity matching PostgreSQL pg_trgm spirit.
 */
export function computeNameSimilarity(a: string, b: string): number {
  const norm = (s: string) =>
    s
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .replace(/\s+/g, ' ');
  const na = norm(a);
  const nb = norm(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;

  const trigrams = (s: string): Set<string> => {
    const padded = `  ${s} `;
    const set = new Set<string>();
    for (let i = 0; i <= padded.length - 3; i++) {
      set.add(padded.slice(i, i + 3));
    }
    return set;
  };
  const ta = trigrams(na);
  const tb = trigrams(nb);
  let overlap = 0;
  for (const g of ta) {
    if (tb.has(g)) overlap++;
  }
  return Number(((2 * overlap) / (ta.size + tb.size)).toFixed(4));
}
