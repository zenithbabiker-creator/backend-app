import { Router, type NextFunction, type Request, type Response } from 'express';
import type { AuditLogger } from '../auth/audit.ts';
import { AppError, buildErrorEnvelope, isAppError } from '../auth/errors.ts';
import {
  createRequireAuth,
  createRequireRole,
  getRequestMeta,
} from '../auth/middleware.ts';
import type { AuthService } from '../auth/service.ts';
import type { SyncRateLimiter } from './rateLimiter.ts';
import type { SyncStore } from './repository.ts';
import type { SyncService } from './service.ts';
import type { SyncPushEnvelope } from './types.ts';

type AsyncHandler = (
  req: Request,
  res: Response,
  next: NextFunction,
) => Promise<void> | void;

function wrapSync(fn: AsyncHandler) {
  return (req: Request, res: Response, next: NextFunction): void => {
    Promise.resolve(fn(req, res, next)).catch((err) => {
      if (isAppError(err)) {
        const meta = getRequestMeta(req);
        if (err.retryAfterSeconds !== undefined) {
          res.setHeader('Retry-After', String(err.retryAfterSeconds));
        }
        // Explicit accepted: false so sync clients never misread errors as success
        const envelope = buildErrorEnvelope(err, meta.requestId);
        res.status(err.statusCode).json({ accepted: false, ...envelope });
        return;
      }
      next(err);
    });
  };
}

function getHeaderString(req: Request, name: string): string | null {
  const val = req.headers[name.toLowerCase()];
  if (typeof val === 'string' && val.trim()) return val.trim();
  return null;
}

export function createSyncRouter(deps: {
  syncService: SyncService;
  syncStore: SyncStore;
  rateLimiter: SyncRateLimiter;
  authService: AuthService;
  audit: AuditLogger;
}): Router {
  const { syncService, syncStore, rateLimiter, authService, audit } = deps;
  const router = Router();
  const requireAuth = createRequireAuth(authService, audit);
  const requireAdmin = createRequireRole(['ADMINISTRATOR'], audit);

  function enforceSyncRateLimit(req: Request, res: Response): void {
    const actor = req.auth!;
    // Key strictly on token-verified identity/installation so rotating X-Installation-Id cannot bypass rate limits.
    const verifiedInstallId = actor.installationId ?? 'default';
    const key = `${actor.userId}:${verifiedInstallId}`;
    const info = rateLimiter.consume(key);
    res.setHeader('X-RateLimit-Limit', String(info.limit));
    res.setHeader('X-RateLimit-Remaining', String(info.remaining));
  }

  // ---------------------------------------------------------------------------
  // 1. Android-exact Push Endpoint: POST /api/v1/field/sync/push
  // ---------------------------------------------------------------------------
  router.post(
    '/field/sync/push',
    requireAuth,
    wrapSync(async (req, res) => {
      enforceSyncRateLimit(req, res);
      const envelope = req.body as SyncPushEnvelope;
      const result = await syncService.pushOperation(
        req.auth!,
        envelope,
        getHeaderString(req, 'idempotency-key'),
        getRequestMeta(req),
      );
      res.status(200).json(result);
    }),
  );

  // Batch Push Endpoint returning explicit per-operation status (never hides failures)
  router.post(
    '/field/sync/push/batch',
    requireAuth,
    wrapSync(async (req, res) => {
      enforceSyncRateLimit(req, res);
      const body = req.body as { operations?: SyncPushEnvelope[] };
      const result = await syncService.pushBatch(
        req.auth!,
        body?.operations ?? [],
        getRequestMeta(req),
      );
      const status = result.allAccepted ? 200 : 207;
      res.status(status).json(result);
    }),
  );

  // ---------------------------------------------------------------------------
  // 2. Pull Synchronization (Android-compatible + canonical cursor endpoint)
  // ---------------------------------------------------------------------------
  const handlePull = wrapSync(async (req, res) => {
    enforceSyncRateLimit(req, res);
    const cursor =
      typeof req.query.cursor === 'string' && req.query.cursor.trim()
        ? req.query.cursor.trim()
        : undefined;
    const sinceRaw =
      typeof req.query.since === 'string' ? Number(req.query.since) : undefined;
    const limitRaw =
      typeof req.query.limit === 'string'
        ? Number.parseInt(req.query.limit, 10)
        : undefined;
    const installationId =
      (typeof req.query.installationId === 'string' &&
      req.query.installationId.trim()
        ? req.query.installationId.trim()
        : null) ?? getHeaderString(req, 'x-installation-id');

    const response = await syncService.pullUpdates(
      req.auth!,
      {
        installationId,
        cursor,
        sinceEpochMs:
          sinceRaw !== undefined && Number.isFinite(sinceRaw)
            ? sinceRaw
            : undefined,
        limit:
          limitRaw !== undefined && Number.isFinite(limitRaw)
            ? limitRaw
            : undefined,
      },
      getRequestMeta(req),
    );
    res.status(200).json(response);
  });

  router.get('/field/reviews/pull', requireAuth, handlePull);
  router.get('/sync/pull', requireAuth, handlePull);

  // Pull recovery checkpoint lookup
  router.get(
    '/sync/checkpoints/:installationId',
    requireAuth,
    wrapSync(async (req, res) => {
      const checkpoint = await syncService.getPullCheckpoint(
        req.auth!,
        String(req.params.installationId),
      );
      if (!checkpoint) {
        throw new AppError(404, 'NOT_FOUND', 'No pull checkpoint recorded for this installation.');
      }
      res.json({ checkpoint });
    }),
  );

  // ---------------------------------------------------------------------------
  // 3. Admin Observability & Tombstone Management
  // ---------------------------------------------------------------------------
  router.get(
    '/admin/sync/operations',
    requireAuth,
    requireAdmin,
    wrapSync(async (req, res) => {
      const limitRaw =
        typeof req.query.limit === 'string'
          ? Number.parseInt(req.query.limit, 10)
          : undefined;
      const items = await syncStore.listOperations(
        limitRaw && Number.isFinite(limitRaw) ? limitRaw : 100,
      );
      res.json({ items });
    }),
  );

  router.get(
    '/admin/sync/conflicts',
    requireAuth,
    requireAdmin,
    wrapSync(async (req, res) => {
      const limitRaw =
        typeof req.query.limit === 'string'
          ? Number.parseInt(req.query.limit, 10)
          : undefined;
      const items = await syncStore.listConflicts(
        limitRaw && Number.isFinite(limitRaw) ? limitRaw : 100,
      );
      res.json({ items });
    }),
  );

  router.post(
    '/admin/sync/tombstones',
    requireAuth,
    requireAdmin,
    wrapSync(async (req, res) => {
      if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Request body must be a JSON object.');
      }
      const body = req.body as Record<string, unknown>;
      const tombstone = await syncService.recordAuthorizedTombstone({
        actor: req.auth!,
        entityType: String(body.entityType ?? ''),
        entityId: String(body.entityId ?? ''),
        farmId: String(body.farmId ?? ''),
        reason: typeof body.reason === 'string' ? body.reason : null,
      });
      res.status(201).json({ tombstone });
    }),
  );

  return router;
}
