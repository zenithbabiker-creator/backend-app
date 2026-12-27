import { Router, type NextFunction, type Request, type Response } from 'express';
import type { AuditLogger } from '../auth/audit.ts';
import { AppError } from '../auth/errors.ts';
import {
  createRequireAuth,
  createRequireRole,
  getRequestMeta,
} from '../auth/middleware.ts';
import type { AuthService } from '../auth/service.ts';
import type { LocationQuality } from '../domain/enums.ts';
import type { MediaService } from './service.ts';
import type {
  InitiateResumableUploadInput,
  MediaMetadataInput,
  PhotoSlotType,
} from './types.ts';

type AsyncHandler = (
  req: Request,
  res: Response,
  next: NextFunction,
) => Promise<void> | void;

function wrap(fn: AsyncHandler) {
  return (req: Request, res: Response, next: NextFunction): void => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

function getHeaderString(req: Request, name: string): string | null {
  const val = req.headers[name.toLowerCase()];
  if (typeof val === 'string' && val.trim()) return val.trim();
  return null;
}

function parseHeaderNumber(req: Request, name: string): number | null {
  const raw = getHeaderString(req, name);
  if (raw === null) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

/**
 * Streams raw binary body with a hard ceiling so oversized payloads are rejected
 * immediately without buffering unbounded memory.
 */
function readRawBinaryBody(req: Request, hardLimitBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const contentLengthHeader = req.headers['content-length'];
    if (typeof contentLengthHeader === 'string') {
      const declaredLen = Number.parseInt(contentLengthHeader, 10);
      if (Number.isFinite(declaredLen) && declaredLen > hardLimitBytes) {
        req.resume();
        reject(
          new AppError(
            413,
            'VALIDATION_ERROR',
            `Request body (${declaredLen} bytes) exceeds maximum allowed size (${hardLimitBytes} bytes).`,
          ),
        );
        return;
      }
    }

    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      total += chunk.length;
      if (total > hardLimitBytes) {
        settled = true;
        req.resume();
        reject(
          new AppError(
            413,
            'VALIDATION_ERROR',
            `Request body exceeds maximum allowed size (${hardLimitBytes} bytes).`,
          ),
        );
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });

    req.on('error', () => {
      if (settled) return;
      settled = true;
      reject(new AppError(400, 'VALIDATION_ERROR', 'Upload stream was interrupted.'));
    });

    req.on('aborted', () => {
      if (settled) return;
      settled = true;
      reject(new AppError(400, 'VALIDATION_ERROR', 'Upload stream was aborted by client.'));
    });
  });
}

function extractDirectUploadMetadata(req: Request): MediaMetadataInput {
  let metaObj: Record<string, unknown> = {};
  const metaJsonHeader = getHeaderString(req, 'x-metadata-json');
  if (metaJsonHeader) {
    try {
      const parsed = JSON.parse(metaJsonHeader);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        metaObj = parsed as Record<string, unknown>;
      } else {
        throw new Error('not object');
      }
    } catch {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'X-Metadata-Json header must contain a valid JSON object.',
      );
    }
  }

  const str = (key: string, header?: string): string | null => {
    if (typeof metaObj[key] === 'string' && (metaObj[key] as string).trim()) {
      return (metaObj[key] as string).trim();
    }
    return header ? getHeaderString(req, header) : null;
  };

  const num = (key: string, header?: string): number | null => {
    if (typeof metaObj[key] === 'number' && Number.isFinite(metaObj[key] as number)) {
      return metaObj[key] as number;
    }
    return header ? parseHeaderNumber(req, header) : null;
  };

  const contentTypeHeader = getHeaderString(req, 'content-type') ?? '';
  const declaredMimeType = str('declaredMimeType') ?? contentTypeHeader;

  return {
    mediaCategory:
      str('mediaCategory', 'x-media-category') ??
      str('entityType', 'x-entity-type') ??
      '',
    clientEntityId:
      str('clientEntityId', 'x-entity-id') ??
      str('photoId') ??
      str('attachmentId'),
    farmId: str('farmId', 'x-farm-id') ?? '',
    visitId: str('visitId', 'x-visit-id'),
    treatmentId: str('treatmentId', 'x-treatment-id'),
    followUpId: str('followUpId', 'x-followup-id'),
    requestId: str('requestId', 'x-request-id'),
    photoSlotType: (str('photoSlotType', 'x-slot-type') ??
      str('slotType')) as PhotoSlotType | null,
    capturedAt: str('capturedAt', 'x-captured-at'),
    latitude: num('latitude', 'x-latitude'),
    longitude: num('longitude', 'x-longitude'),
    gpsAccuracyMeters: num('gpsAccuracyMeters', 'x-gps-accuracy-meters'),
    locationQuality: str('locationQuality', 'x-location-quality') as
      | LocationQuality
      | null,
    notes: str('notes'),
    declaredMimeType,
    contentSha256: str('contentSha256', 'x-content-sha256') ?? '',
    originalSha256: str('originalSha256', 'x-original-sha256'),
    originalFileSizeBytes: num('originalFileSizeBytes', 'x-original-file-size'),
    idempotencyKey: str('idempotencyKey', 'idempotency-key'),
    installationId: str('installationId', 'x-installation-id'),
  };
}

export function createMediaRouter(deps: {
  mediaService: MediaService;
  authService: AuthService;
  audit: AuditLogger;
  hardMaxUploadBytes: number;
  hardMaxPartBytes: number;
}): Router {
  const { mediaService, authService, audit, hardMaxUploadBytes, hardMaxPartBytes } =
    deps;
  const router = Router();
  const requireAuth = createRequireAuth(authService, audit);
  const requireAdmin = createRequireRole(['ADMINISTRATOR'], audit);

  async function handleDirectBinaryUpload(
    req: Request,
    res: Response,
  ): Promise<void> {
    const meta = getRequestMeta(req);
    const actor = req.auth!;
    let input: MediaMetadataInput | null = null;
    try {
      input = extractDirectUploadMetadata(req);
      const bytes = await readRawBinaryBody(req, hardMaxUploadBytes);
      const result = await mediaService.uploadSingle(actor, input, bytes, meta);
      res.status(result.replayed ? 200 : 201).json(result);
    } catch (err) {
      // Log stream/header failures (e.g., oversized before service call) without deleting local copies
      if (!input) {
        const appErr = err instanceof AppError ? err : null;
        await mediaService.recordFailure({
          actor,
          meta,
          mediaCategory: getHeaderString(req, 'x-entity-type'),
          clientEntityId: getHeaderString(req, 'x-entity-id'),
          idempotencyKey: getHeaderString(req, 'idempotency-key'),
          reasonCode: appErr?.code ?? 'INTERNAL_ERROR',
          message: appErr?.message ?? 'Upload failed before processing.',
        });
      }
      throw err;
    }
  }

  // Android-compatible binary upload endpoint (enforces required metadata contract)
  router.post(
    '/field/media/upload',
    requireAuth,
    wrap(async (req, res) => {
      await handleDirectBinaryUpload(req, res);
    }),
  );

  // Canonical Media API (/api/v1/media)
  const mediaRouter = Router();
  mediaRouter.use(requireAuth);

  // Single-shot upload
  mediaRouter.post(
    '/',
    wrap(async (req, res) => {
      await handleDirectBinaryUpload(req, res);
    }),
  );

  // Resumable upload protocol
  mediaRouter.post(
    '/uploads',
    wrap(async (req, res) => {
      if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Request body must be a JSON object.');
      }
      const result = await mediaService.initiateResumableUpload(
        req.auth!,
        req.body as InitiateResumableUploadInput,
        getRequestMeta(req),
      );
      if (result.existing) {
        res.status(200).json(result.existing);
        return;
      }
      res.status(201).json({ session: result.session });
    }),
  );

  mediaRouter.get(
    '/uploads/:uploadId',
    wrap(async (req, res) => {
      const session = await mediaService.getUploadSession(
        req.auth!,
        String(req.params.uploadId),
        getRequestMeta(req),
      );
      res.json({ session });
    }),
  );

  mediaRouter.put(
    '/uploads/:uploadId/parts/:partNumber',
    wrap(async (req, res) => {
      const partNumber = Number.parseInt(String(req.params.partNumber), 10);
      const bytes = await readRawBinaryBody(req, hardMaxPartBytes);
      const session = await mediaService.uploadPart(
        req.auth!,
        String(req.params.uploadId),
        partNumber,
        bytes,
        getHeaderString(req, 'x-part-sha256'),
        getRequestMeta(req),
      );
      res.status(200).json({ session });
    }),
  );

  mediaRouter.post(
    '/uploads/:uploadId/complete',
    wrap(async (req, res) => {
      const result = await mediaService.completeResumableUpload(
        req.auth!,
        String(req.params.uploadId),
        getRequestMeta(req),
      );
      res.status(result.replayed ? 200 : 201).json(result);
    }),
  );

  mediaRouter.delete(
    '/uploads/:uploadId',
    wrap(async (req, res) => {
      await mediaService.abortResumableUpload(
        req.auth!,
        String(req.params.uploadId),
        getRequestMeta(req),
      );
      res.status(204).end();
    }),
  );

  // List authorized media
  mediaRouter.get(
    '/',
    wrap(async (req, res) => {
      const strParam = (name: string): string | undefined => {
        const val = req.query[name];
        return typeof val === 'string' && val.trim() ? val.trim() : undefined;
      };
      const items = await mediaService.listAuthorizedMedia(req.auth!, {
        farmId: strParam('farmId'),
        visitId: strParam('visitId'),
        treatmentId: strParam('treatmentId'),
        followUpId: strParam('followUpId'),
        requestId: strParam('requestId'),
        mediaCategory: strParam('category')?.toUpperCase(),
      });
      res.json({ items });
    }),
  );

  // Metadata lookup (never exposes credentials or internal S3 object keys)
  mediaRouter.get(
    '/:mediaId',
    wrap(async (req, res) => {
      const media = await mediaService.getMediaMetadata(
        req.auth!,
        String(req.params.mediaId),
        getRequestMeta(req),
      );
      res.json({ media });
    }),
  );

  // Authorized binary download (streams safely with nosniff + attachment filename)
  mediaRouter.get(
    '/:mediaId/download',
    wrap(async (req, res) => {
      const result = await mediaService.downloadMediaBinary(
        req.auth!,
        String(req.params.mediaId),
        getRequestMeta(req),
      );
      res.setHeader('Content-Type', result.media.detectedMimeType);
      res.setHeader('Content-Length', String(result.bytes.length));
      res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('ETag', `"${result.media.contentSha256}"`);
      res.setHeader('X-Content-SHA256', result.media.contentSha256);
      if (result.media.originalSha256) {
        res.setHeader('X-Original-SHA256', result.media.originalSha256);
      }
      res.status(200).send(result.bytes);
    }),
  );

  router.use('/media', mediaRouter);

  // Admin upload failure inspection
  router.get(
    '/admin/media/upload-failures',
    requireAuth,
    requireAdmin,
    wrap(async (req, res) => {
      const limitRaw =
        typeof req.query.limit === 'string'
          ? Number.parseInt(req.query.limit, 10)
          : undefined;
      const items = await mediaService.listUploadFailuresForAdmin(
        req.auth!,
        limitRaw && Number.isFinite(limitRaw) ? limitRaw : 100,
      );
      res.json({ items });
    }),
  );

  return router;
}
