import { Router, type NextFunction, type Request, type Response } from 'express';
import type { AuditLogger } from '../auth/audit.ts';
import { AppError } from '../auth/errors.ts';
import { createRequireAuth, getRequestMeta } from '../auth/middleware.ts';
import type { AuthService } from '../auth/service.ts';
import type { GeospatialDomainService } from './service.ts';
import type {
  CreateAffectedAreaInput,
  CreateBoundaryInput,
  CreateFarmInput,
  CreateSymptomInput,
  CreateVisitInput,
  DuplicateSearchInput,
  UpdateFarmInput,
} from './types.ts';
import type { ExpertReviewWorkflowStatus } from './enums.ts';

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

function getBodyObject(req: Request): Record<string, unknown> {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Request body must be a JSON object.',
    );
  }
  return req.body as Record<string, unknown>;
}

/**
 * Phase B4 REST API routes mounted at /api/v1:
 *   - /api/v1/farms/*
 *   - /api/v1/visits/*
 */
export function createDomainRouter(deps: {
  domainService: GeospatialDomainService;
  authService: AuthService;
  audit: AuditLogger;
}): Router {
  const { domainService, authService, audit } = deps;
  const router = Router();
  const requireAuth = createRequireAuth(authService, audit);

  // ---------------------------------------------------------------------------
  // Farms (/api/v1/farms)
  // ---------------------------------------------------------------------------
  const farmsRouter = Router();
  farmsRouter.use(requireAuth);

  farmsRouter.post(
    '/duplicate-candidates',
    wrap(async (req, res) => {
      const body = getBodyObject(req);
      const result = await domainService.findDuplicateCandidates(
        req.auth!,
        body as DuplicateSearchInput,
        getRequestMeta(req),
      );
      res.status(200).json(result);
    }),
  );

  farmsRouter.get(
    '/',
    wrap(async (req, res) => {
      const items = await domainService.listFarms(req.auth!);
      res.json({ items });
    }),
  );

  farmsRouter.post(
    '/',
    wrap(async (req, res) => {
      const body = getBodyObject(req);
      const result = await domainService.createFarm(
        req.auth!,
        body as unknown as CreateFarmInput,
        getRequestMeta(req),
      );
      res.status(201).json(result);
    }),
  );

  farmsRouter.get(
    '/:farmId',
    wrap(async (req, res) => {
      const farm = await domainService.getFarmById(
        req.auth!,
        String(req.params.farmId),
        getRequestMeta(req),
      );
      res.json({ farm });
    }),
  );

  farmsRouter.patch(
    '/:farmId',
    wrap(async (req, res) => {
      const body = getBodyObject(req);
      const result = await domainService.updateFarm(
        req.auth!,
        String(req.params.farmId),
        body as UpdateFarmInput,
        getRequestMeta(req),
      );
      res.json(result);
    }),
  );

  farmsRouter.get(
    '/:farmId/duplicates',
    wrap(async (req, res) => {
      const farm = await domainService.getFarmById(
        req.auth!,
        String(req.params.farmId),
        getRequestMeta(req),
      );
      const radiusRaw =
        typeof req.query.radiusMeters === 'string'
          ? Number(req.query.radiusMeters)
          : undefined;
      const limitRaw =
        typeof req.query.limit === 'string'
          ? Number(req.query.limit)
          : undefined;
      const result = await domainService.findDuplicateCandidates(
        req.auth!,
        {
          excludeFarmId: farm.farmId,
          farmNameOrCode: farm.farmNameOrCode,
          state: farm.state,
          locality: farm.locality,
          latitude: farm.latitude,
          longitude: farm.longitude,
          radiusMeters:
            radiusRaw !== undefined && Number.isFinite(radiusRaw)
              ? radiusRaw
              : 500,
          limit:
            limitRaw !== undefined && Number.isFinite(limitRaw)
              ? limitRaw
              : 10,
        },
        getRequestMeta(req),
      );
      res.json(result);
    }),
  );

  // Boundaries (Versioned, Polygon & MultiPolygon)
  farmsRouter.post(
    '/:farmId/boundaries',
    wrap(async (req, res) => {
      const body = getBodyObject(req);
      const boundary = await domainService.createBoundary(
        req.auth!,
        String(req.params.farmId),
        body as unknown as CreateBoundaryInput,
        getRequestMeta(req),
      );
      res.status(201).json({ boundary });
    }),
  );

  farmsRouter.get(
    '/:farmId/boundaries',
    wrap(async (req, res) => {
      const items = await domainService.listBoundaries(
        req.auth!,
        String(req.params.farmId),
        getRequestMeta(req),
      );
      res.json({ items });
    }),
  );

  farmsRouter.get(
    '/:farmId/boundaries/current',
    wrap(async (req, res) => {
      const boundary = await domainService.getCurrentBoundary(
        req.auth!,
        String(req.params.farmId),
        getRequestMeta(req),
      );
      if (!boundary) {
        throw new AppError(404, 'NOT_FOUND', 'No boundary recorded for this farm.');
      }
      res.json({ boundary });
    }),
  );

  // Visits scoped to farm
  farmsRouter.post(
    '/:farmId/visits',
    wrap(async (req, res) => {
      const body = getBodyObject(req);
      const headerIdem =
        typeof req.headers['idempotency-key'] === 'string' &&
        req.headers['idempotency-key'].trim()
          ? req.headers['idempotency-key'].trim()
          : undefined;
      const input: CreateVisitInput = {
        ...(body as unknown as CreateVisitInput),
        idempotencyKey:
          typeof body.idempotencyKey === 'string' && body.idempotencyKey.trim()
            ? body.idempotencyKey.trim()
            : headerIdem,
      };
      const result = await domainService.createVisit(
        req.auth!,
        String(req.params.farmId),
        input,
        getRequestMeta(req),
      );
      res.status(result.replayed ? 200 : 201).json(result);
    }),
  );

  farmsRouter.get(
    '/:farmId/visits',
    wrap(async (req, res) => {
      const items = await domainService.listVisitsByFarm(
        req.auth!,
        String(req.params.farmId),
        getRequestMeta(req),
      );
      res.json({ items });
    }),
  );

  farmsRouter.get(
    '/:farmId/affected-areas',
    wrap(async (req, res) => {
      const items = await domainService.listAffectedAreasByFarm(
        req.auth!,
        String(req.params.farmId),
        getRequestMeta(req),
      );
      res.json({ items });
    }),
  );

  router.use('/farms', farmsRouter);

  // ---------------------------------------------------------------------------
  // Visits (/api/v1/visits) — Strictly Immutable Historical Records
  // ---------------------------------------------------------------------------
  const visitsRouter = Router();
  visitsRouter.use(requireAuth);

  visitsRouter.get(
    '/:visitId',
    wrap(async (req, res) => {
      const result = await domainService.getVisitById(
        req.auth!,
        String(req.params.visitId),
        getRequestMeta(req),
      );
      res.json(result);
    }),
  );

  // Explicit HTTP 409/405 guards proving visits cannot be overwritten or deleted
  visitsRouter.put('/:visitId', (_req, _res, next) => {
    next(
      new AppError(
        409,
        'CONFLICT',
        'Visits are immutable historical records and cannot be overwritten. Create a new visit instead.',
      ),
    );
  });

  visitsRouter.patch('/:visitId', (_req, _res, next) => {
    next(
      new AppError(
        409,
        'CONFLICT',
        'Visits are immutable historical records and cannot be modified. Create a new visit or append a review status event.',
      ),
    );
  });

  visitsRouter.delete('/:visitId', (_req, _res, next) => {
    next(
      new AppError(
        405,
        'FORBIDDEN',
        'Visits are immutable historical records and cannot be deleted.',
      ),
    );
  });

  // Append-only review status transition (does not modify the visits row)
  visitsRouter.post(
    '/:visitId/review-status',
    wrap(async (req, res) => {
      const body = getBodyObject(req);
      const event = await domainService.appendVisitReviewStatus(
        req.auth!,
        String(req.params.visitId),
        {
          status: body.status as ExpertReviewWorkflowStatus,
          reason: typeof body.reason === 'string' ? body.reason : null,
        },
        getRequestMeta(req),
      );
      res.status(201).json({ event });
    }),
  );

  // Visit symptoms (append-only)
  visitsRouter.post(
    '/:visitId/symptoms',
    wrap(async (req, res) => {
      const body = getBodyObject(req);
      const symptom = await domainService.createSymptom(
        req.auth!,
        String(req.params.visitId),
        body as unknown as CreateSymptomInput,
        getRequestMeta(req),
      );
      res.status(201).json({ symptom });
    }),
  );

  visitsRouter.get(
    '/:visitId/symptoms',
    wrap(async (req, res) => {
      const items = await domainService.listSymptomsByVisit(
        req.auth!,
        String(req.params.visitId),
        getRequestMeta(req),
      );
      res.json({ items });
    }),
  );

  // Affected areas (multiple geometries per visit)
  visitsRouter.post(
    '/:visitId/affected-areas',
    wrap(async (req, res) => {
      const body = getBodyObject(req);
      const affectedArea = await domainService.createAffectedArea(
        req.auth!,
        String(req.params.visitId),
        body as unknown as CreateAffectedAreaInput,
        getRequestMeta(req),
      );
      res.status(201).json({ affectedArea });
    }),
  );

  visitsRouter.get(
    '/:visitId/affected-areas',
    wrap(async (req, res) => {
      const items = await domainService.listAffectedAreasByVisit(
        req.auth!,
        String(req.params.visitId),
        getRequestMeta(req),
      );
      res.json({ items });
    }),
  );

  router.use('/visits', visitsRouter);

  return router;
}
