import crypto from 'node:crypto';
import { AppError } from '../auth/errors.ts';
import type { MediaCategoryRule } from './types.ts';

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

export interface DetectedFileSignature {
  mimeType: string;
  extension: string;
}

export function sha256Hex(bytes: Buffer): string {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

export function normalizeMediaCategory(raw: string): string {
  const upper = raw.trim().toUpperCase();
  // Android emits X-Entity-Type: ATTACHMENT; map cleanly to canonical REQUEST_ATTACHMENT
  if (upper === 'ATTACHMENT') return 'REQUEST_ATTACHMENT';
  return upper;
}

export function normalizeMimeType(raw: string): string {
  return raw.split(';')[0].trim().toLowerCase();
}

export function parseRequiredSha256(raw: unknown, fieldName: string): string {
  if (typeof raw !== 'string') {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `${fieldName} is required and must be a 64-character SHA-256 hex digest.`,
    );
  }
  const normalized = raw.trim().toLowerCase();
  if (!SHA256_HEX_RE.test(normalized)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `${fieldName} must be a valid 64-character lowercase SHA-256 hex digest.`,
    );
  }
  return normalized;
}

export function parseOptionalSha256(raw: unknown, fieldName: string): string | null {
  if (raw === undefined || raw === null || raw === '') return null;
  return parseRequiredSha256(raw, fieldName);
}

/**
 * Inspects actual binary magic bytes. Never trusts Content-Type or filename extension alone.
 */
export function detectMimeTypeFromContent(bytes: Buffer): DetectedFileSignature | null {
  if (bytes.length < 4) return null;

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mimeType: 'image/jpeg', extension: 'jpg' };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { mimeType: 'image/png', extension: 'png' };
  }

  // WebP: RIFF <4 bytes> WEBP
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
    bytes.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { mimeType: 'image/webp', extension: 'webp' };
  }

  // PDF: %PDF-
  if (bytes.length >= 5 && bytes.subarray(0, 5).toString('ascii') === '%PDF-') {
    return { mimeType: 'application/pdf', extension: 'pdf' };
  }

  return null;
}

export function extensionForMimeType(mimeType: string): string {
  switch (mimeType) {
    case 'image/jpeg':
      return 'jpg';
    case 'image/png':
      return 'png';
    case 'image/webp':
      return 'webp';
    case 'application/pdf':
      return 'pdf';
    default:
      return 'bin';
  }
}

export function validateDeclaredMimeForCategory(
  category: MediaCategoryRule,
  declaredMimeRaw: string,
): string {
  const mime = normalizeMimeType(declaredMimeRaw);
  if (!mime || !category.allowedMimeTypes.includes(mime)) {
    throw new AppError(
      415,
      'VALIDATION_ERROR',
      `MIME type '${mime || 'unknown'}' is not allowed for category '${category.categoryCode}'. Allowed: ${category.allowedMimeTypes.join(', ')}.`,
    );
  }
  return mime;
}

export function validateBinaryContent(params: {
  bytes: Buffer;
  category: MediaCategoryRule;
  declaredMimeType: string;
  expectedContentSha256: string;
  maxAllowedBytes: number;
}): {
  detectedMimeType: string;
  extension: string;
  actualSha256: string;
} {
  const { bytes, category, declaredMimeType, expectedContentSha256, maxAllowedBytes } =
    params;

  if (bytes.length === 0) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Uploaded file body cannot be empty.');
  }

  if (bytes.length > maxAllowedBytes) {
    throw new AppError(
      413,
      'VALIDATION_ERROR',
      `File size (${bytes.length} bytes) exceeds maximum allowed (${maxAllowedBytes} bytes) for '${category.categoryCode}'.`,
    );
  }

  const detected = detectMimeTypeFromContent(bytes);
  if (!detected) {
    throw new AppError(
      415,
      'VALIDATION_ERROR',
      'File content signature is unsupported or potentially unsafe.',
    );
  }

  if (!category.allowedMimeTypes.includes(detected.mimeType)) {
    throw new AppError(
      415,
      'VALIDATION_ERROR',
      `Detected file type '${detected.mimeType}' is not allowed for category '${category.categoryCode}'.`,
    );
  }

  const normalizedDeclared = normalizeMimeType(declaredMimeType);
  if (normalizedDeclared !== detected.mimeType) {
    throw new AppError(
      415,
      'VALIDATION_ERROR',
      `Declared Content-Type '${normalizedDeclared}' does not match actual file content '${detected.mimeType}'.`,
    );
  }

  const actualSha256 = sha256Hex(bytes);
  const expectedBuf = Buffer.from(expectedContentSha256, 'hex');
  const actualBuf = Buffer.from(actualSha256, 'hex');
  if (
    expectedBuf.length !== actualBuf.length ||
    !crypto.timingSafeEqual(expectedBuf, actualBuf)
  ) {
    throw new AppError(
      422,
      'VALIDATION_ERROR',
      'SHA-256 integrity verification failed for uploaded file content.',
    );
  }

  return {
    detectedMimeType: detected.mimeType,
    extension: detected.extension,
    actualSha256,
  };
}
