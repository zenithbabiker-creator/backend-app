import { isValidUuid } from '../auth/crypto.ts';
import { AppError } from '../auth/errors.ts';
import { assertValidWgs84Coord } from './geo.ts';

export function assertEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fieldName: string,
): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `${fieldName} must be one of: ${allowed.join(', ')}.`,
    );
  }
  return value as T;
}

export function parseOptionalEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fieldName: string,
): T | null {
  if (value === undefined || value === null || value === '') return null;
  return assertEnum(value, allowed, fieldName);
}

export function parseRequiredString(
  value: unknown,
  fieldName: string,
  maxLength = 500,
): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new AppError(400, 'VALIDATION_ERROR', `${fieldName} is required.`);
  }
  const trimmed = value.trim();
  if (trimmed.length > maxLength) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `${fieldName} exceeds maximum length of ${maxLength} characters.`,
    );
  }
  return trimmed;
}

export function parseOptionalString(
  value: unknown,
  fieldName: string,
  maxLength = 2000,
): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw new AppError(400, 'VALIDATION_ERROR', `${fieldName} must be a string or null.`);
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > maxLength) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `${fieldName} exceeds maximum length of ${maxLength} characters.`,
    );
  }
  return trimmed;
}

export function parseOptionalUuid(value: unknown, fieldName: string): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !isValidUuid(value)) {
    throw new AppError(400, 'VALIDATION_ERROR', `${fieldName} must be a valid UUID.`);
  }
  return value;
}

export function parseRequiredUuid(value: unknown, fieldName: string): string {
  const parsed = parseOptionalUuid(value, fieldName);
  if (!parsed) {
    throw new AppError(400, 'VALIDATION_ERROR', `${fieldName} must be a valid UUID.`);
  }
  return parsed;
}

export function parseIsoTimestamp(value: unknown, fieldName: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `${fieldName} must be a valid ISO-8601 timestamp string.`,
    );
  }
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `${fieldName} is not a valid ISO-8601 timestamp.`,
    );
  }
  return new Date(ms).toISOString();
}

export function parseOptionalIsoTimestamp(
  value: unknown,
  fieldName: string,
): string | null {
  if (value === undefined || value === null || value === '') return null;
  return parseIsoTimestamp(value, fieldName);
}

export function parseOptionalNumber(
  value: unknown,
  fieldName: string,
  options?: { min?: number; max?: number; positiveOnly?: boolean },
): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `${fieldName} must be a finite number or null.`,
    );
  }
  if (options?.positiveOnly && value <= 0) {
    throw new AppError(400, 'VALIDATION_ERROR', `${fieldName} must be greater than 0.`);
  }
  if (options?.min !== undefined && value < options.min) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `${fieldName} must be >= ${options.min}.`,
    );
  }
  if (options?.max !== undefined && value > options.max) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `${fieldName} must be <= ${options.max}.`,
    );
  }
  return value;
}

export function parseLatLonPair(
  latitude: unknown,
  longitude: unknown,
  context: string,
): { latitude: number | null; longitude: number | null } {
  const latMissing = latitude === undefined || latitude === null;
  const lonMissing = longitude === undefined || longitude === null;
  if (latMissing && lonMissing) {
    return { latitude: null, longitude: null };
  }
  if (latMissing !== lonMissing) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `${context}: latitude and longitude must either both be provided or both be null.`,
    );
  }
  const [lon, lat] = assertValidWgs84Coord(longitude, latitude, context);
  return { latitude: lat, longitude: lon };
}

export function deriveShortCode(farmId: string): string {
  const compact = farmId.replace(/-/g, '').toUpperCase();
  if (compact.length < 8) return 'SD-UNKNOWN';
  return `SD-${compact.slice(-8, -4)}-${compact.slice(-4)}`;
}

/**
 * Privacy masking for farmer personal reference when viewer is not the owning
 * field representative or an administrator.
 */
export function maskFarmerReference(ref: string | null): string | null {
  if (!ref) return null;
  const trimmed = ref.trim();
  if (trimmed.length <= 2) return '**';
  return `${trimmed.slice(0, 1)}${'*'.repeat(Math.min(6, trimmed.length - 2))}${trimmed.slice(-1)}`;
}
