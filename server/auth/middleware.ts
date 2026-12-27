import type { NextFunction, Request, Response } from 'express';
import type { AuditLogger } from './audit.ts';
import { generateId } from './crypto.ts';
import { AppError, buildErrorEnvelope, isAppError } from './errors.ts';
import type { AuthService } from './service.ts';
import type { AuthenticatedActor, RequestMetadata, UserRole } from './types.ts';

declare global {
  namespace Express {
    interface Request {
      requestMeta?: RequestMetadata;
      auth?: AuthenticatedActor;
    }
  }
}

export function getRequestMeta(req: Request): RequestMetadata {
  if (req.requestMeta) return req.requestMeta;
  const meta: RequestMetadata = {
    requestId: generateId(),
    ipAddress: req.ip || req.socket?.remoteAddress || null,
    userAgent:
      typeof req.headers['user-agent'] === 'string'
        ? req.headers['user-agent']
        : null,
  };
  req.requestMeta = meta;
  return meta;
}

export function requestContextMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const meta = getRequestMeta(req);
  res.setHeader('X-Request-Id', meta.requestId);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (
    req.path.startsWith('/api/v1/auth') ||
    req.path.startsWith('/api/v1/admin') ||
    req.path.startsWith('/api/v1/field') ||
    req.path.startsWith('/api/v1/sync') ||
    req.path.startsWith('/api/v1/farms') ||
    req.path.startsWith('/api/v1/visits') ||
    req.path.startsWith('/api/v1/media')
  ) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
  }
  next();
}

export function createCorsMiddleware(allowedOrigins: string[]) {
  const allowSet = new Set(allowedOrigins);
  return (req: Request, res: Response, next: NextFunction): void => {
    const origin = req.headers.origin;
    if (origin && allowSet.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader(
        'Access-Control-Allow-Headers',
        [
          'Authorization',
          'Content-Type',
          'Accept',
          'X-Installation-Id',
          'Idempotency-Key',
          'X-Content-SHA256',
          'X-Original-SHA256',
          'X-Part-SHA256',
          'X-Metadata-Json',
          'X-Media-Category',
          'X-Entity-Type',
          'X-Entity-Id',
          'X-Farm-Id',
          'X-Visit-Id',
          'X-Treatment-Id',
          'X-Followup-Id',
          'X-Request-Id',
        ].join(', '),
      );
      res.setHeader(
        'Access-Control-Expose-Headers',
        'X-Request-Id, Retry-After, X-Content-SHA256, X-Original-SHA256, X-RateLimit-Limit, X-RateLimit-Remaining',
      );
      res.setHeader(
        'Access-Control-Allow-Methods',
        'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      );
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  };
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || typeof header !== 'string') return null;
  const parts = header.trim().split(/\s+/);
  if (parts.length !== 2 || parts[0].toLowerCase() !== 'bearer' || !parts[1]) {
    return null;
  }
  return parts[1];
}

export function createRequireAuth(authService: AuthService, audit: AuditLogger) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const meta = getRequestMeta(req);
    const token = extractBearerToken(req);
    if (!token) {
      audit.record({
        action: 'ACCESS_DENIED',
        actorUserId: null,
        actorRole: null,
        targetType: 'ENDPOINT',
        targetId: `${req.method} ${req.path}`,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        requestId: meta.requestId,
        outcome: 'DENIED',
        reasonCode: 'AUTH_REQUIRED',
      });
      next(new AppError(401, 'AUTH_REQUIRED', 'Authentication is required.'));
      return;
    }
    const headerIid =
      typeof req.headers['x-installation-id'] === 'string' &&
      req.headers['x-installation-id'].trim().length > 0
        ? req.headers['x-installation-id'].trim()
        : null;
    try {
      req.auth = authService.authenticateAccessToken(token, headerIid, meta);
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function createRequireRole(
  allowedRoles: readonly UserRole[],
  audit: AuditLogger,
) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const meta = getRequestMeta(req);
    const actor = req.auth;
    if (!actor) {
      next(new AppError(401, 'AUTH_REQUIRED', 'Authentication is required.'));
      return;
    }
    if (!allowedRoles.includes(actor.role)) {
      audit.record({
        action: 'ACCESS_DENIED',
        actorUserId: actor.userId,
        actorRole: actor.role,
        targetType: 'ENDPOINT',
        targetId: `${req.method} ${req.baseUrl}${req.path}`,
        installationId: actor.installationId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        requestId: meta.requestId,
        outcome: 'DENIED',
        reasonCode: 'FORBIDDEN',
        details: { requiredRoles: [...allowedRoles] },
      });
      next(
        new AppError(
          403,
          'FORBIDDEN',
          'You do not have permission to perform this action.',
        ),
      );
      return;
    }
    next();
  };
}

export function createErrorHandler(audit: AuditLogger) {
  return (
    err: unknown,
    req: Request,
    res: Response,
    _next: NextFunction,
  ): void => {
    const meta = getRequestMeta(req);

    if (
      err &&
      typeof err === 'object' &&
      'type' in err &&
      (err as { type?: string }).type === 'entity.parse.failed'
    ) {
      const appErr = new AppError(
        400,
        'VALIDATION_ERROR',
        'Request body contains invalid JSON.',
      );
      res.status(appErr.statusCode).json(buildErrorEnvelope(appErr, meta.requestId));
      return;
    }

    if (isAppError(err)) {
      if (err.retryAfterSeconds !== undefined) {
        res.setHeader('Retry-After', String(err.retryAfterSeconds));
      }
      res.status(err.statusCode).json(buildErrorEnvelope(err, meta.requestId));
      return;
    }

    audit.record({
      action: 'UNHANDLED_ERROR',
      actorUserId: req.auth?.userId ?? null,
      actorRole: req.auth?.role ?? null,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
      outcome: 'FAILED',
      reasonCode: 'INTERNAL_ERROR',
    });

    const fallback = new AppError(
      500,
      'INTERNAL_ERROR',
      'An unexpected server error occurred.',
    );
    res
      .status(fallback.statusCode)
      .json(buildErrorEnvelope(fallback, meta.requestId));
  };
}
