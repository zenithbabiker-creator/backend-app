import { Router, type NextFunction, type Request, type Response } from 'express';
import type { AuditLogger } from './audit.ts';
import {
  canAuthorDiagnosis,
  canCreateFarm,
  canCreateOrCloseReviewRequest,
  canReadFarm,
  canRespondToReviewRequest,
  canUpdateFarm,
} from './authorization.ts';
import { generateId, isValidUuid } from './crypto.ts';
import { AppError } from './errors.ts';
import {
  createRequireAuth,
  createRequireRole,
  getRequestMeta,
} from './middleware.ts';
import type { AuthService } from './service.ts';
import type { AuthStore, ResourceScopeStore } from './store.ts';
import type {
  AccountStatus,
  AuditOutcome,
  FarmResourceRecord,
  ReviewRequestResourceRecord,
  UserRole,
} from './types.ts';
import { toPublicDeviceDto, toPublicUserDto, USER_ROLES } from './types.ts';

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

function parseOptionalQueryInt(raw: unknown): number | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? n : undefined;
}

function deriveShortCode(farmId: string): string {
  const compact = farmId.replace(/-/g, '').toUpperCase();
  if (compact.length < 8) return 'SD-UNKNOWN';
  return `SD-${compact.slice(-8, -4)}-${compact.slice(-4)}`;
}

export function createApiRouter(deps: {
  authService: AuthService;
  authStore: AuthStore;
  resourceStore: ResourceScopeStore;
  audit: AuditLogger;
}): Router {
  const { authService, authStore, resourceStore, audit } = deps;
  const router = Router();

  const requireAuth = createRequireAuth(authService, audit);
  const requireAdmin = createRequireRole(['ADMINISTRATOR'], audit);
  const requireExpert = createRequireRole(['AGRICULTURAL_EXPERT'], audit);

  function denyResource(
    req: Request,
    targetType: string,
    targetId: string,
    attemptedAction: string,
  ): never {
    const meta = getRequestMeta(req);
    const actor = req.auth!;
    audit.record({
      action: 'ACCESS_DENIED',
      actorUserId: actor.userId,
      actorRole: actor.role,
      targetType,
      targetId,
      installationId: actor.installationId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
      outcome: 'DENIED',
      reasonCode: 'RESOURCE_OUT_OF_SCOPE',
      details: { attemptedAction },
    });
    throw new AppError(
      403,
      'RESOURCE_OUT_OF_SCOPE',
      'You are not authorized to access this resource.',
    );
  }

  // ---------------------------------------------------------------------------
  // 1. Authentication & Session Lifecycle (/api/v1/auth)
  // ---------------------------------------------------------------------------
  const authRouter = Router();

  authRouter.get('/bootstrap-status', (_req: Request, res: Response) => {
    res.json({ initialized: authStore.hasAnyAdmin() });
  });

  authRouter.post(
    '/bootstrap-admin',
    wrap(async (req, res) => {
      const body = getBodyObject(req);
      const user = await authService.bootstrapFirstAdmin(
        {
          email: String(body.email ?? ''),
          fullName: String(body.fullName ?? ''),
          password: String(body.password ?? ''),
        },
        getRequestMeta(req),
      );
      res.status(201).json({ user });
    }),
  );

  authRouter.post(
    '/login',
    wrap(async (req, res) => {
      const body = getBodyObject(req);
      const result = await authService.login(
        {
          email: body.email as string,
          password: body.password as string,
          installationId:
            typeof body.installationId === 'string' && body.installationId.trim()
              ? body.installationId.trim()
              : typeof req.headers['x-installation-id'] === 'string' &&
                  req.headers['x-installation-id'].trim()
                ? req.headers['x-installation-id'].trim()
                : null,
          deviceManufacturer:
            typeof body.deviceManufacturer === 'string'
              ? body.deviceManufacturer
              : undefined,
          deviceModel:
            typeof body.deviceModel === 'string' ? body.deviceModel : undefined,
          androidSdkInt:
            typeof body.androidSdkInt === 'number' &&
            Number.isInteger(body.androidSdkInt)
              ? body.androidSdkInt
              : undefined,
          appVersion:
            typeof body.appVersion === 'string' ? body.appVersion : undefined,
        },
        getRequestMeta(req),
      );
      res.status(200).json(result);
    }),
  );

  authRouter.post(
    '/refresh',
    wrap((req, res) => {
      const body = getBodyObject(req);
      const headerIid =
        typeof req.headers['x-installation-id'] === 'string' &&
        req.headers['x-installation-id'].trim()
          ? req.headers['x-installation-id'].trim()
          : null;
      const bodyIid =
        typeof body.installationId === 'string' && body.installationId.trim()
          ? body.installationId.trim()
          : null;
      const result = authService.refresh(
        {
          refreshToken: body.refreshToken as string,
          installationId: bodyIid ?? headerIid,
        },
        getRequestMeta(req),
      );
      res.status(200).json(result);
    }),
  );

  authRouter.post(
    '/logout',
    wrap((req, res) => {
      const meta = getRequestMeta(req);
      const authHeader = req.headers.authorization;
      if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
        const token = authHeader.slice(7).trim();
        const headerIid =
          typeof req.headers['x-installation-id'] === 'string'
            ? req.headers['x-installation-id'].trim() || null
            : null;
        const actor = authService.authenticateAccessToken(token, headerIid, meta);
        authService.logout(actor, meta);
        res.status(204).end();
        return;
      }
      const body = getBodyObject(req);
      authService.logoutByRefreshToken(body.refreshToken as string, meta);
      res.status(204).end();
    }),
  );

  authRouter.post(
    '/logout-all',
    requireAuth,
    wrap((req, res) => {
      const revokedSessions = authService.logoutAll(req.auth!, getRequestMeta(req));
      res.status(200).json({ revokedSessions });
    }),
  );

  authRouter.get(
    '/me',
    requireAuth,
    wrap((req, res) => {
      const user = authStore.getUserById(req.auth!.userId);
      if (!user) {
        throw new AppError(404, 'NOT_FOUND', 'Authenticated user not found.');
      }
      res.json({
        user: toPublicUserDto(user),
        sessionId: req.auth!.sessionId,
        installationId: req.auth!.installationId,
      });
    }),
  );

  authRouter.post(
    '/change-password',
    requireAuth,
    wrap(async (req, res) => {
      const body = getBodyObject(req);
      await authService.changePassword(
        req.auth!,
        {
          currentPassword: body.currentPassword as string,
          newPassword: body.newPassword as string,
        },
        getRequestMeta(req),
      );
      res.status(200).json({ message: 'Password updated. Please sign in again.' });
    }),
  );

  authRouter.get(
    '/sessions',
    requireAuth,
    wrap((req, res) => {
      const sessions = authService.listSessionsForUser(
        req.auth!.userId,
        req.auth!.sessionId,
      );
      res.json({ items: sessions });
    }),
  );

  authRouter.delete(
    '/sessions/:sessionId',
    requireAuth,
    wrap((req, res) => {
      const session = authService.revokeSessionById(
        req.auth!,
        String(req.params.sessionId),
        getRequestMeta(req),
      );
      res.json({ session });
    }),
  );

  router.use('/auth', authRouter);

  // ---------------------------------------------------------------------------
  // 2. Device / Installation Registration (/api/v1/devices)
  // ---------------------------------------------------------------------------
  const devicesRouter = Router();
  devicesRouter.use(requireAuth);

  devicesRouter.post(
    '/register',
    wrap((req, res) => {
      const body = getBodyObject(req);
      const device = authService.registerDevice(
        req.auth!,
        {
          installationId: body.installationId as string,
          deviceManufacturer:
            typeof body.deviceManufacturer === 'string'
              ? body.deviceManufacturer
              : undefined,
          deviceModel:
            typeof body.deviceModel === 'string' ? body.deviceModel : undefined,
          androidSdkInt:
            typeof body.androidSdkInt === 'number' &&
            Number.isInteger(body.androidSdkInt)
              ? body.androidSdkInt
              : undefined,
          appVersion:
            typeof body.appVersion === 'string' ? body.appVersion : undefined,
        },
        getRequestMeta(req),
      );
      res.status(200).json({ device });
    }),
  );

  devicesRouter.get(
    '/',
    wrap((req, res) => {
      const actor = req.auth!;
      const items =
        actor.role === 'ADMINISTRATOR'
          ? authStore.listAllDevices().map(toPublicDeviceDto)
          : authStore.listDevicesByUser(actor.userId).map(toPublicDeviceDto);
      res.json({ items });
    }),
  );

  devicesRouter.post(
    '/:installationId/revoke',
    wrap((req, res) => {
      const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
      const device = authService.revokeDevice(
        req.auth!,
        String(req.params.installationId),
        typeof body.reason === 'string' ? body.reason : undefined,
        getRequestMeta(req),
      );
      res.json({ device });
    }),
  );

  router.use('/devices', devicesRouter);

  // ---------------------------------------------------------------------------
  // 3. Field Representative Resources (/api/v1/field)
  //    Strictly derives owner from validated token — never trusts client employeeId/role.
  // ---------------------------------------------------------------------------
  const fieldRouter = Router();
  fieldRouter.use(requireAuth);

  fieldRouter.get(
    '/farms',
    wrap((req, res) => {
      const actor = req.auth!;
      if (actor.role === 'AGRICULTURAL_EXPERT') {
        denyResource(req, 'ENDPOINT', 'GET /api/v1/field/farms', 'LIST_FIELD_FARMS');
      }
      const items = resourceStore
        .listAllFarms()
        .filter((f) => canReadFarm(actor, f));
      res.json({ items });
    }),
  );

  fieldRouter.post(
    '/farms',
    wrap((req, res) => {
      const actor = req.auth!;
      if (!canCreateFarm(actor)) {
        denyResource(req, 'FARM', 'NEW', 'CREATE_FARM');
      }
      const body = getBodyObject(req);
      const farmNameOrCode =
        typeof body.farmNameOrCode === 'string' ? body.farmNameOrCode.trim() : '';
      const state = typeof body.state === 'string' ? body.state.trim() : '';
      const locality =
        typeof body.locality === 'string' ? body.locality.trim() : '';
      const areaName =
        typeof body.areaName === 'string' ? body.areaName.trim() : '';
      if (!farmNameOrCode || !state || !locality) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'farmNameOrCode, state, and locality are required.',
        );
      }

      const farmId =
        typeof body.farmId === 'string' && isValidUuid(body.farmId)
          ? body.farmId
          : generateId();
      if (resourceStore.getFarmById(farmId)) {
        throw new AppError(409, 'CONFLICT', 'A farm with this farmId already exists.');
      }

      // SECURITY: Never trust client-supplied employeeId / ownerUserId / role for non-admins.
      let ownerUserId = actor.userId;
      if (actor.role === 'ADMINISTRATOR' && typeof body.ownerUserId === 'string') {
        const owner = authStore.getUserById(body.ownerUserId);
        if (!owner || owner.role !== 'FIELD_REPRESENTATIVE') {
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            'ownerUserId must reference an existing FIELD_REPRESENTATIVE user.',
          );
        }
        ownerUserId = owner.userId;
      }

      const nowIso = new Date().toISOString();
      const farm: FarmResourceRecord = {
        farmId,
        shortCode: deriveShortCode(farmId),
        farmNameOrCode,
        state,
        locality,
        areaName,
        ownerUserId,
        assignedExpertUserIds: [],
        notes: typeof body.notes === 'string' ? body.notes.trim() || null : null,
        createdAt: nowIso,
        updatedAt: nowIso,
        createdByUserId: actor.userId,
        updatedByUserId: actor.userId,
      };
      const saved = resourceStore.createFarm(farm);
      const meta = getRequestMeta(req);
      audit.record({
        action: 'FARM_CREATED',
        actorUserId: actor.userId,
        actorRole: actor.role,
        targetType: 'FARM',
        targetId: saved.farmId,
        installationId: actor.installationId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        requestId: meta.requestId,
        outcome: 'ALLOWED',
        details: { ownerUserId: saved.ownerUserId, state: saved.state },
      });
      res.status(201).json({ farm: saved });
    }),
  );

  fieldRouter.get(
    '/farms/:farmId',
    wrap((req, res) => {
      const farm = resourceStore.getFarmById(String(req.params.farmId));
      if (!farm) {
        throw new AppError(404, 'NOT_FOUND', 'Farm not found.');
      }
      if (!canReadFarm(req.auth!, farm)) {
        denyResource(req, 'FARM', farm.farmId, 'READ_FARM');
      }
      res.json({
        farm,
        diagnoses: resourceStore.listDiagnosesByFarm(farm.farmId),
        reviewRequests: resourceStore.listReviewRequestsByFarm(farm.farmId),
      });
    }),
  );

  fieldRouter.patch(
    '/farms/:farmId',
    wrap((req, res) => {
      const farm = resourceStore.getFarmById(String(req.params.farmId));
      if (!farm) {
        throw new AppError(404, 'NOT_FOUND', 'Farm not found.');
      }
      if (!canUpdateFarm(req.auth!, farm)) {
        denyResource(req, 'FARM', farm.farmId, 'UPDATE_FARM');
      }
      const body = getBodyObject(req);
      const updated: FarmResourceRecord = {
        ...farm,
        farmNameOrCode:
          typeof body.farmNameOrCode === 'string' && body.farmNameOrCode.trim()
            ? body.farmNameOrCode.trim()
            : farm.farmNameOrCode,
        areaName:
          typeof body.areaName === 'string' ? body.areaName.trim() : farm.areaName,
        notes:
          body.notes === null
            ? null
            : typeof body.notes === 'string'
              ? body.notes.trim() || null
              : farm.notes,
        updatedAt: new Date().toISOString(),
        updatedByUserId: req.auth!.userId,
      };
      const saved = resourceStore.updateFarm(updated);
      const meta = getRequestMeta(req);
      audit.record({
        action: 'FARM_UPDATED',
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        targetType: 'FARM',
        targetId: saved.farmId,
        installationId: req.auth!.installationId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        requestId: meta.requestId,
        outcome: 'ALLOWED',
      });
      res.json({ farm: saved });
    }),
  );

  fieldRouter.post(
    '/review-requests/:requestId/respond',
    wrap((req, res) => {
      const request = resourceStore.getReviewRequestById(
        String(req.params.requestId),
      );
      if (!request) {
        throw new AppError(404, 'NOT_FOUND', 'Review request not found.');
      }
      const farm = resourceStore.getFarmById(request.farmId);
      if (!farm) {
        throw new AppError(404, 'NOT_FOUND', 'Linked farm not found.');
      }
      if (!canRespondToReviewRequest(req.auth!, farm)) {
        denyResource(
          req,
          'REVIEW_REQUEST',
          request.requestId,
          'RESPOND_REVIEW_REQUEST',
        );
      }
      if (request.status === 'CLOSED') {
        throw new AppError(
          409,
          'CONFLICT',
          'Cannot respond to a closed review request.',
        );
      }
      const body = getBodyObject(req);
      const responseText =
        typeof body.repResponseText === 'string' ? body.repResponseText.trim() : '';
      if (!responseText) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'repResponseText is required.',
        );
      }
      const nowIso = new Date().toISOString();
      const updated: ReviewRequestResourceRecord = {
        ...request,
        status: 'SENT_TO_EXPERT',
        repResponseText: responseText,
        respondedByUserId: req.auth!.userId,
        respondedAt: nowIso,
        updatedAt: nowIso,
      };
      const saved = resourceStore.updateReviewRequest(updated);
      const meta = getRequestMeta(req);
      audit.record({
        action: 'REVIEW_REQUEST_RESPONDED',
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        targetType: 'REVIEW_REQUEST',
        targetId: saved.requestId,
        installationId: req.auth!.installationId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        requestId: meta.requestId,
        outcome: 'ALLOWED',
      });
      res.json({ reviewRequest: saved });
    }),
  );

  router.use('/field', fieldRouter);

  // ---------------------------------------------------------------------------
  // 4. Agricultural Expert Resources (/api/v1/expert)
  //    Strictly enforces assigned scope and scientific role separation.
  // ---------------------------------------------------------------------------
  const expertRouter = Router();
  expertRouter.use(requireAuth, requireExpert);

  expertRouter.get(
    '/cases',
    wrap((req, res) => {
      const actor = req.auth!;
      const items = resourceStore
        .listAllFarms()
        .filter((f) => canReadFarm(actor, f));
      res.json({ items });
    }),
  );

  expertRouter.get(
    '/cases/:farmId',
    wrap((req, res) => {
      const farm = resourceStore.getFarmById(String(req.params.farmId));
      if (!farm) {
        throw new AppError(404, 'NOT_FOUND', 'Case farm not found.');
      }
      if (!canReadFarm(req.auth!, farm)) {
        denyResource(req, 'FARM', farm.farmId, 'READ_EXPERT_CASE');
      }
      res.json({
        farm,
        diagnoses: resourceStore.listDiagnosesByFarm(farm.farmId),
        reviewRequests: resourceStore.listReviewRequestsByFarm(farm.farmId),
      });
    }),
  );

  expertRouter.post(
    '/cases/:farmId/diagnoses',
    wrap((req, res) => {
      const farm = resourceStore.getFarmById(String(req.params.farmId));
      if (!farm) {
        throw new AppError(404, 'NOT_FOUND', 'Case farm not found.');
      }
      if (!canAuthorDiagnosis(req.auth!, farm)) {
        denyResource(req, 'FARM', farm.farmId, 'AUTHOR_DIAGNOSIS');
      }
      const body = getBodyObject(req);
      const visitId = typeof body.visitId === 'string' ? body.visitId.trim() : '';
      const diagnosisStatus =
        typeof body.diagnosisStatus === 'string'
          ? body.diagnosisStatus.trim()
          : '';
      const conditionCategory =
        typeof body.conditionCategory === 'string'
          ? body.conditionCategory.trim()
          : 'UNKNOWN';
      if (!visitId || !diagnosisStatus) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'visitId and diagnosisStatus are required.',
        );
      }
      const nowIso = new Date().toISOString();
      // SECURITY: expertUserId ALWAYS derived from validated token, never body.expertId
      const diagnosis = resourceStore.createDiagnosis({
        diagnosisId: generateId(),
        farmId: farm.farmId,
        visitId,
        diagnosisStatus,
        diseaseOrStressName:
          typeof body.diseaseOrStressName === 'string'
            ? body.diseaseOrStressName.trim() || null
            : null,
        conditionCategory,
        expertUserId: req.auth!.userId,
        expertNotes:
          typeof body.expertNotes === 'string'
            ? body.expertNotes.trim() || null
            : null,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      const meta = getRequestMeta(req);
      audit.record({
        action: 'DIAGNOSIS_RECORDED',
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        targetType: 'DIAGNOSIS',
        targetId: diagnosis.diagnosisId,
        installationId: req.auth!.installationId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        requestId: meta.requestId,
        outcome: 'ALLOWED',
        details: { farmId: farm.farmId, diagnosisStatus },
      });
      res.status(201).json({ diagnosis });
    }),
  );

  expertRouter.post(
    '/cases/:farmId/review-requests',
    wrap((req, res) => {
      const farm = resourceStore.getFarmById(String(req.params.farmId));
      if (!farm) {
        throw new AppError(404, 'NOT_FOUND', 'Case farm not found.');
      }
      if (!canCreateOrCloseReviewRequest(req.auth!, farm)) {
        denyResource(req, 'FARM', farm.farmId, 'CREATE_REVIEW_REQUEST');
      }
      const body = getBodyObject(req);
      const visitId = typeof body.visitId === 'string' ? body.visitId.trim() : '';
      const requestedDetails =
        typeof body.requestedDetails === 'string'
          ? body.requestedDetails.trim()
          : '';
      if (!visitId || !requestedDetails) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'visitId and requestedDetails are required.',
        );
      }
      const requestId = generateId();
      const nowIso = new Date().toISOString();
      const created = resourceStore.createReviewRequest({
        requestId,
        requestNumber: `RR-${requestId.slice(0, 8).toUpperCase()}`,
        farmId: farm.farmId,
        visitId,
        requestedByExpertUserId: req.auth!.userId,
        requestedDetails,
        status: 'OPEN_AWAITING_REP',
        repResponseText: null,
        respondedByUserId: null,
        respondedAt: null,
        closedAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      const meta = getRequestMeta(req);
      audit.record({
        action: 'REVIEW_REQUEST_CREATED',
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        targetType: 'REVIEW_REQUEST',
        targetId: created.requestId,
        installationId: req.auth!.installationId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        requestId: meta.requestId,
        outcome: 'ALLOWED',
        details: { farmId: farm.farmId },
      });
      res.status(201).json({ reviewRequest: created });
    }),
  );

  expertRouter.post(
    '/review-requests/:requestId/close',
    wrap((req, res) => {
      const request = resourceStore.getReviewRequestById(
        String(req.params.requestId),
      );
      if (!request) {
        throw new AppError(404, 'NOT_FOUND', 'Review request not found.');
      }
      const farm = resourceStore.getFarmById(request.farmId);
      if (!farm) {
        throw new AppError(404, 'NOT_FOUND', 'Linked farm not found.');
      }
      if (!canCreateOrCloseReviewRequest(req.auth!, farm)) {
        denyResource(
          req,
          'REVIEW_REQUEST',
          request.requestId,
          'CLOSE_REVIEW_REQUEST',
        );
      }
      const nowIso = new Date().toISOString();
      const updated = resourceStore.updateReviewRequest({
        ...request,
        status: 'CLOSED',
        closedAt: nowIso,
        updatedAt: nowIso,
      });
      const meta = getRequestMeta(req);
      audit.record({
        action: 'REVIEW_REQUEST_CLOSED',
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        targetType: 'REVIEW_REQUEST',
        targetId: updated.requestId,
        installationId: req.auth!.installationId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        requestId: meta.requestId,
        outcome: 'ALLOWED',
      });
      res.json({ reviewRequest: updated });
    }),
  );

  router.use('/expert', expertRouter);

  // ---------------------------------------------------------------------------
  // 5. Administrative Management (/api/v1/admin)
  // ---------------------------------------------------------------------------
  const adminRouter = Router();
  adminRouter.use(requireAuth, requireAdmin);

  adminRouter.get(
    '/users',
    wrap((req, res) => {
      const roleParam =
        typeof req.query.role === 'string' &&
        (USER_ROLES as readonly string[]).includes(req.query.role)
          ? (req.query.role as UserRole)
          : undefined;
      const validStatuses: readonly AccountStatus[] = [
        'PENDING_ACTIVATION',
        'ACTIVE',
        'SUSPENDED',
        'DEACTIVATED',
      ];
      const statusParam =
        typeof req.query.status === 'string' &&
        (validStatuses as readonly string[]).includes(req.query.status)
          ? (req.query.status as AccountStatus)
          : undefined;
      const result = authStore.listUsers({
        role: roleParam,
        status: statusParam,
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        limit: parseOptionalQueryInt(req.query.limit),
        offset: parseOptionalQueryInt(req.query.offset),
      });
      res.json({
        items: result.items.map(toPublicUserDto),
        total: result.total,
      });
    }),
  );

  adminRouter.post(
    '/users',
    wrap(async (req, res) => {
      const body = getBodyObject(req);
      const user = await authService.createUserByAdmin(
        req.auth!,
        {
          email: body.email as string,
          fullName: body.fullName as string,
          role: body.role as UserRole,
          password: body.password as string,
          status:
            body.status === 'ACTIVE' || body.status === 'PENDING_ACTIVATION'
              ? body.status
              : undefined,
          assignedStates: body.assignedStates as string[] | undefined,
          assignedFarmIds: body.assignedFarmIds as string[] | undefined,
        },
        getRequestMeta(req),
      );
      res.status(201).json({ user });
    }),
  );

  adminRouter.get(
    '/users/:userId',
    wrap((req, res) => {
      const user = authStore.getUserById(String(req.params.userId));
      if (!user) {
        throw new AppError(404, 'NOT_FOUND', 'User account not found.');
      }
      res.json({ user: toPublicUserDto(user) });
    }),
  );

  adminRouter.patch(
    '/users/:userId',
    wrap((req, res) => {
      const body = getBodyObject(req);
      const user = authService.updateUserByAdmin(
        req.auth!,
        String(req.params.userId),
        {
          fullName:
            typeof body.fullName === 'string' ? body.fullName : undefined,
          role: body.role as UserRole | undefined,
          assignedStates: body.assignedStates as string[] | undefined,
          assignedFarmIds: body.assignedFarmIds as string[] | undefined,
        },
        getRequestMeta(req),
      );
      res.json({ user });
    }),
  );

  adminRouter.post(
    '/users/:userId/activate',
    wrap((req, res) => {
      const body =
        req.body && typeof req.body === 'object'
          ? (req.body as Record<string, unknown>)
          : {};
      const user = authService.activateUser(
        req.auth!,
        String(req.params.userId),
        typeof body.reason === 'string' ? body.reason : undefined,
        getRequestMeta(req),
      );
      res.json({ user });
    }),
  );

  adminRouter.post(
    '/users/:userId/suspend',
    wrap((req, res) => {
      const body =
        req.body && typeof req.body === 'object'
          ? (req.body as Record<string, unknown>)
          : {};
      const user = authService.suspendUser(
        req.auth!,
        String(req.params.userId),
        typeof body.reason === 'string' ? body.reason : undefined,
        getRequestMeta(req),
      );
      res.json({ user });
    }),
  );

  adminRouter.post(
    '/users/:userId/deactivate',
    wrap((req, res) => {
      const body =
        req.body && typeof req.body === 'object'
          ? (req.body as Record<string, unknown>)
          : {};
      const user = authService.deactivateUser(
        req.auth!,
        String(req.params.userId),
        typeof body.reason === 'string' ? body.reason : undefined,
        getRequestMeta(req),
      );
      res.json({ user });
    }),
  );

  adminRouter.post(
    '/users/:userId/reset-password',
    wrap(async (req, res) => {
      const body = getBodyObject(req);
      await authService.resetPasswordByAdmin(
        req.auth!,
        String(req.params.userId),
        body.newPassword as string,
        getRequestMeta(req),
      );
      res.status(200).json({ message: 'Password reset and all sessions revoked.' });
    }),
  );

  adminRouter.get(
    '/users/:userId/sessions',
    wrap((req, res) => {
      const userId = String(req.params.userId);
      if (!authStore.getUserById(userId)) {
        throw new AppError(404, 'NOT_FOUND', 'User account not found.');
      }
      res.json({
        items: authService.listSessionsForUser(userId, req.auth!.sessionId),
      });
    }),
  );

  adminRouter.post(
    '/users/:userId/sessions/revoke-all',
    wrap((req, res) => {
      const revokedSessions = authService.revokeAllSessionsForUserByAdmin(
        req.auth!,
        String(req.params.userId),
        getRequestMeta(req),
      );
      res.json({ revokedSessions });
    }),
  );

  adminRouter.delete(
    '/sessions/:sessionId',
    wrap((req, res) => {
      const session = authService.revokeSessionById(
        req.auth!,
        String(req.params.sessionId),
        getRequestMeta(req),
      );
      res.json({ session });
    }),
  );

  adminRouter.get(
    '/devices',
    wrap((_req, res) => {
      res.json({ items: authStore.listAllDevices().map(toPublicDeviceDto) });
    }),
  );

  adminRouter.post(
    '/devices/:installationId/revoke',
    wrap((req, res) => {
      const body =
        req.body && typeof req.body === 'object'
          ? (req.body as Record<string, unknown>)
          : {};
      const device = authService.revokeDevice(
        req.auth!,
        String(req.params.installationId),
        typeof body.reason === 'string' ? body.reason : undefined,
        getRequestMeta(req),
      );
      res.json({ device });
    }),
  );

  adminRouter.post(
    '/assignments/expert',
    wrap((req, res) => {
      const body = getBodyObject(req);
      const farmId = typeof body.farmId === 'string' ? body.farmId.trim() : '';
      const expertUserId =
        typeof body.expertUserId === 'string' ? body.expertUserId.trim() : '';
      const farm = resourceStore.getFarmById(farmId);
      if (!farm) throw new AppError(404, 'NOT_FOUND', 'Farm not found.');
      const expert = authStore.getUserById(expertUserId);
      if (!expert || expert.role !== 'AGRICULTURAL_EXPERT') {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'expertUserId must reference an AGRICULTURAL_EXPERT account.',
        );
      }
      const nextAssigned = [...new Set([...farm.assignedExpertUserIds, expertUserId])];
      const saved = resourceStore.updateFarm({
        ...farm,
        assignedExpertUserIds: nextAssigned,
        updatedAt: new Date().toISOString(),
        updatedByUserId: req.auth!.userId,
      });
      const meta = getRequestMeta(req);
      audit.record({
        action: 'ADMIN_ASSIGNMENT_UPDATED',
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        targetType: 'FARM',
        targetId: farm.farmId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        requestId: meta.requestId,
        outcome: 'ALLOWED',
        details: { expertUserId },
      });
      res.json({ farm: saved });
    }),
  );

  adminRouter.get(
    '/audit-logs',
    wrap((req, res) => {
      const outcomeParam =
        req.query.outcome === 'ALLOWED' ||
        req.query.outcome === 'DENIED' ||
        req.query.outcome === 'FAILED'
          ? (req.query.outcome as AuditOutcome)
          : undefined;
      const result = audit.query({
        action: typeof req.query.action === 'string' ? req.query.action : undefined,
        actorUserId:
          typeof req.query.actorUserId === 'string'
            ? req.query.actorUserId
            : undefined,
        targetId:
          typeof req.query.targetId === 'string' ? req.query.targetId : undefined,
        outcome: outcomeParam,
        limit: parseOptionalQueryInt(req.query.limit),
        offset: parseOptionalQueryInt(req.query.offset),
      });
      res.json(result);
    }),
  );

  router.use('/admin', adminRouter);

  return router;
}
