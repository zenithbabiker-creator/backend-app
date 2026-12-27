import express, { type Express } from 'express';
import { AuditLogger, InMemoryAuditStore, type AuditStore } from './auth/audit.ts';
import { loadAuthConfig, type AuthConfig } from './auth/config.ts';
import { AppError } from './auth/errors.ts';
import {
  createCorsMiddleware,
  createErrorHandler,
  requestContextMiddleware,
} from './auth/middleware.ts';
import { AuthRateLimiter } from './auth/rateLimiter.ts';
import { createApiRouter } from './auth/routes.ts';
import { AuthService } from './auth/service.ts';
import {
  InMemoryAuthStore,
  InMemoryResourceScopeStore,
  type AuthStore,
  type ResourceScopeStore,
} from './auth/store.ts';
import { InMemoryDomainStore } from './domain/inMemoryStore.ts';
import type { DomainStore } from './domain/repository.ts';
import { createDomainRouter } from './domain/routes.ts';
import { GeospatialDomainService } from './domain/service.ts';
import { InMemoryMediaStore } from './media/inMemoryStore.ts';
import {
  InMemoryObjectStorage,
  type ObjectStorageAdapter,
} from './media/objectStorage.ts';
import type { MediaStore } from './media/repository.ts';
import { createMediaRouter } from './media/routes.ts';
import { MediaService } from './media/service.ts';
import { loadMediaConfig, type MediaConfig } from './media/types.ts';
import { InMemorySyncStore } from './sync/inMemoryStore.ts';
import { SyncRateLimiter, type SyncRateLimitConfig } from './sync/rateLimiter.ts';
import type { SyncStore } from './sync/repository.ts';
import { createSyncRouter } from './sync/routes.ts';
import { SyncService } from './sync/service.ts';

export interface AppDependencies {
  app: Express;
  config: AuthConfig;
  authService: AuthService;
  authStore: AuthStore;
  resourceStore: ResourceScopeStore;
  domainStore: DomainStore;
  domainService: GeospatialDomainService;
  mediaStore: MediaStore;
  objectStorage: ObjectStorageAdapter;
  mediaService: MediaService;
  syncStore: SyncStore;
  syncService: SyncService;
  syncRateLimiter: SyncRateLimiter;
  auditLogger: AuditLogger;
  rateLimiter: AuthRateLimiter;
}

export function createApp(options?: {
  config?: Partial<AuthConfig>;
  mediaConfig?: Partial<MediaConfig>;
  syncRateLimits?: Partial<SyncRateLimitConfig>;
  authStore?: AuthStore;
  resourceStore?: ResourceScopeStore;
  domainStore?: DomainStore;
  mediaStore?: MediaStore;
  objectStorage?: ObjectStorageAdapter;
  syncStore?: SyncStore;
  auditStore?: AuditStore;
}): AppDependencies {
  const config = loadAuthConfig(options?.config);
  const mediaConfig = loadMediaConfig({
    ...options?.mediaConfig,
    now: () => new Date(config.now()),
  });
  const authStore = options?.authStore ?? new InMemoryAuthStore();
  const resourceStore = options?.resourceStore ?? new InMemoryResourceScopeStore();
  const domainStore = options?.domainStore ?? new InMemoryDomainStore();
  const mediaStore =
    options?.mediaStore ?? new InMemoryMediaStore(mediaConfig.extraCategories);
  const objectStorage = options?.objectStorage ?? new InMemoryObjectStorage();
  const syncStore = options?.syncStore ?? new InMemorySyncStore();
  const auditStore = options?.auditStore ?? new InMemoryAuditStore();
  const auditLogger = new AuditLogger(auditStore, config.now);
  const rateLimiter = new AuthRateLimiter(config.rateLimits, config.now);
  const syncRateLimiter = new SyncRateLimiter(options?.syncRateLimits, config.now);
  const authService = new AuthService({
    store: authStore,
    audit: auditLogger,
    rateLimiter,
    config,
  });
  const domainService = new GeospatialDomainService({
    store: domainStore,
    authStore,
    resourceStore,
    audit: auditLogger,
    now: () => new Date(config.now()),
  });
  const mediaService = new MediaService({
    store: mediaStore,
    storage: objectStorage,
    domainStore,
    resourceStore,
    audit: auditLogger,
    config: mediaConfig,
  });
  const syncService = new SyncService({
    syncStore,
    domainStore,
    domainService,
    resourceStore,
    audit: auditLogger,
    now: config.now,
  });

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use(requestContextMiddleware);
  // Safe structured JSON access log (never logs headers, tokens, passwords, or bodies)
  app.use((req, res, next) => {
    const startMs = Date.now();
    res.on('finish', () => {
      if (process.env.NODE_ENV === 'test' || process.env.DISABLE_ACCESS_LOGS === '1') {
        return;
      }
      const entry = {
        ts: new Date().toISOString(),
        level: res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info',
        event: 'http_request',
        requestId: req.requestMeta?.requestId ?? null,
        method: req.method,
        path: req.path,
        status: res.statusCode,
        durationMs: Date.now() - startMs,
        actorUserId: req.auth?.userId ?? null,
        actorRole: req.auth?.role ?? null,
      };
      console.log(JSON.stringify(entry));
    });
    next();
  });
  app.use(createCorsMiddleware(config.allowedOrigins));
  app.use(express.json({ limit: '512kb' }));

  // Liveness check (process is running)
  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', service: 'app-agri-tech-backend' });
  });

  // Readiness check (reports honest persistence mode; returns 503 in production if still in-memory)
  const usesInMemoryPersistence =
    authStore instanceof InMemoryAuthStore ||
    domainStore instanceof InMemoryDomainStore ||
    mediaStore instanceof InMemoryMediaStore ||
    syncStore instanceof InMemorySyncStore ||
    objectStorage instanceof InMemoryObjectStorage;

  app.get('/ready', (_req, res) => {
    const isProduction = process.env.NODE_ENV === 'production';
    const ready = !isProduction || !usesInMemoryPersistence;
    res.status(ready ? 200 : 503).json({
      status: ready ? 'ready' : 'not_ready',
      persistenceMode: usesInMemoryPersistence ? 'in-memory' : 'external',
      checks: {
        authStore: authStore instanceof InMemoryAuthStore ? 'in-memory' : 'external',
        domainStore: domainStore instanceof InMemoryDomainStore ? 'in-memory' : 'external',
        mediaStore: mediaStore instanceof InMemoryMediaStore ? 'in-memory' : 'external',
        syncStore: syncStore instanceof InMemorySyncStore ? 'in-memory' : 'external',
        objectStorage: objectStorage instanceof InMemoryObjectStorage ? 'in-memory' : 'external',
      },
    });
  });

  app.use(
    '/api/v1',
    createApiRouter({
      authService,
      authStore,
      resourceStore,
      audit: auditLogger,
    }),
  );

  app.use(
    '/api/v1',
    createDomainRouter({
      domainService,
      authService,
      audit: auditLogger,
    }),
  );

  app.use(
    '/api/v1',
    createMediaRouter({
      mediaService,
      authService,
      audit: auditLogger,
      hardMaxUploadBytes: Math.max(
        mediaConfig.maxImageBytes,
        mediaConfig.maxDocumentBytes,
      ),
      hardMaxPartBytes: mediaConfig.maxPartBytes,
    }),
  );

  app.use(
    '/api/v1',
    createSyncRouter({
      syncService,
      syncStore,
      rateLimiter: syncRateLimiter,
      authService,
      audit: auditLogger,
    }),
  );

  app.use((_req, _res, next) => {
    next(new AppError(404, 'NOT_FOUND', 'Endpoint not found.'));
  });

  app.use(createErrorHandler(auditLogger));

  return {
    app,
    config,
    authService,
    authStore,
    resourceStore,
    domainStore,
    domainService,
    mediaStore,
    objectStorage,
    mediaService,
    syncStore,
    syncService,
    syncRateLimiter,
    auditLogger,
    rateLimiter,
  };
}
