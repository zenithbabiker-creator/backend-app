import type { AuditLogger } from './audit.ts';
import type { AuthConfig } from './config.ts';
import {
  generateId,
  generateRefreshTokenSecret,
  getDummyPasswordHash,
  hashPassword,
  hashTokenSecret,
  isValidEmail,
  isValidUuidV4,
  normalizeEmail,
  signAccessToken,
  timingSafeEqualHex,
  validatePasswordStrength,
  verifyAccessToken,
  verifyPassword,
} from './crypto.ts';
import { AppError } from './errors.ts';
import type { AuthRateLimiter } from './rateLimiter.ts';
import type { AuthStore } from './store.ts';
import type {
  AccountStatus,
  AuthenticatedActor,
  DeviceRecord,
  PublicDeviceDto,
  PublicSessionDto,
  PublicUserDto,
  RefreshTokenRecord,
  RequestMetadata,
  SessionRecord,
  UserRecord,
  UserRole,
} from './types.ts';
import {
  toPublicDeviceDto,
  toPublicSessionDto,
  toPublicUserDto,
  USER_ROLES,
} from './types.ts';

export interface TokenPairResult {
  accessToken: string;
  accessTokenExpiresInSeconds: number;
  refreshToken: string;
  refreshTokenExpiresAt: string;
  tokenType: 'Bearer';
  sessionId: string;
  user: PublicUserDto;
}

export interface CreateUserInput {
  email: string;
  fullName: string;
  role: UserRole;
  password: string;
  status?: 'PENDING_ACTIVATION' | 'ACTIVE';
  assignedStates?: string[];
  assignedFarmIds?: string[];
}

export interface UpdateUserInput {
  fullName?: string;
  role?: UserRole;
  assignedStates?: string[];
  assignedFarmIds?: string[];
}

export interface RegisterDeviceInput {
  installationId: string;
  deviceManufacturer?: string;
  deviceModel?: string;
  androidSdkInt?: number | null;
  appVersion?: string | null;
}

export class AuthService {
  private readonly store: AuthStore;
  private readonly audit: AuditLogger;
  private readonly rateLimiter: AuthRateLimiter;
  private readonly config: AuthConfig;

  constructor(deps: {
    store: AuthStore;
    audit: AuditLogger;
    rateLimiter: AuthRateLimiter;
    config: AuthConfig;
  }) {
    this.store = deps.store;
    this.audit = deps.audit;
    this.rateLimiter = deps.rateLimiter;
    this.config = deps.config;
  }

  private get scryptParams() {
    return {
      N: this.config.scryptN,
      r: this.config.scryptR,
      p: this.config.scryptP,
    };
  }

  private nowIso(): string {
    return new Date(this.config.now()).toISOString();
  }

  private ipKey(meta: RequestMetadata): string {
    return meta.ipAddress?.trim() || 'unknown';
  }

  private assertStringArray(values: unknown, field: string): string[] {
    if (values === undefined) return [];
    if (
      !Array.isArray(values) ||
      values.some((v) => typeof v !== 'string' || v.trim().length === 0)
    ) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `${field} must be an array of non-empty strings.`,
      );
    }
    return [...new Set(values.map((v) => v.trim()))];
  }

  /**
   * Optional env-driven admin seed when INITIAL_ADMIN_EMAIL & INITIAL_ADMIN_PASSWORD are set.
   * Never seeds random unreachable passwords.
   */
  public async ensureInitialAdminFromEnv(): Promise<PublicUserDto | null> {
    if (!this.config.initialAdminEmail || !this.config.initialAdminPassword) {
      return null;
    }
    if (this.store.hasAnyAdmin()) {
      return null;
    }
    const email = normalizeEmail(this.config.initialAdminEmail);
    if (!isValidEmail(email)) {
      throw new Error('INITIAL_ADMIN_EMAIL is not a valid email address.');
    }
    const pwErr = validatePasswordStrength(this.config.initialAdminPassword);
    if (pwErr) {
      throw new Error(`INITIAL_ADMIN_PASSWORD rejected: ${pwErr}`);
    }
    const nowIso = this.nowIso();
    const passwordHash = await hashPassword(
      this.config.initialAdminPassword,
      this.scryptParams,
    );
    const admin: UserRecord = {
      userId: generateId(),
      email,
      fullName: this.config.initialAdminFullName,
      role: 'ADMINISTRATOR',
      status: 'ACTIVE',
      passwordHash,
      tokenVersion: 1,
      assignedStates: [],
      assignedFarmIds: [],
      createdAt: nowIso,
      updatedAt: nowIso,
      lastLoginAt: null,
      suspendedAt: null,
      deactivatedAt: null,
      statusReason: null,
      createdByUserId: null,
    };
    const saved = this.store.createUser(admin);
    this.audit.record({
      action: 'USER_BOOTSTRAPPED',
      actorUserId: saved.userId,
      actorRole: 'ADMINISTRATOR',
      targetType: 'USER',
      targetId: saved.userId,
      outcome: 'ALLOWED',
      details: { source: 'ENV', email: saved.email, role: saved.role },
    });
    return toPublicUserDto(saved);
  }

  /**
   * One-time administrator setup route. Atomically locks once any ADMINISTRATOR exists.
   */
  public async bootstrapFirstAdmin(
    input: { email: string; fullName: string; password: string },
    meta: RequestMetadata,
  ): Promise<PublicUserDto> {
    const rl = this.rateLimiter.checkBootstrapAllowed(this.ipKey(meta));
    if (!rl.allowed) {
      throw new AppError(
        429,
        'RATE_LIMITED',
        'Too many setup attempts. Please retry later.',
        { retryAfterSeconds: rl.retryAfterSeconds },
      );
    }

    if (this.store.hasAnyAdmin()) {
      this.audit.record({
        action: 'USER_BOOTSTRAPPED',
        actorUserId: null,
        actorRole: null,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        requestId: meta.requestId,
        outcome: 'DENIED',
        reasonCode: 'BOOTSTRAP_LOCKED',
        details: { email: normalizeEmail(input.email ?? '') },
      });
      throw new AppError(
        409,
        'BOOTSTRAP_LOCKED',
        'Initial administrator account has already been configured.',
      );
    }

    const created = await this.createUserInternal(
      {
        email: input.email,
        fullName: input.fullName,
        role: 'ADMINISTRATOR',
        password: input.password,
        status: 'ACTIVE',
      },
      null,
    );

    // Guard against concurrent bootstrap race in async hash step
    if (this.store.countActiveAdmins() > 1) {
      this.store.updateUser({
        ...this.store.getUserById(created.userId)!,
        status: 'DEACTIVATED',
        deactivatedAt: this.nowIso(),
        statusReason: 'Superseded by concurrent bootstrap.',
      });
      throw new AppError(
        409,
        'BOOTSTRAP_LOCKED',
        'Initial administrator account has already been configured.',
      );
    }

    this.audit.record({
      action: 'USER_BOOTSTRAPPED',
      actorUserId: created.userId,
      actorRole: 'ADMINISTRATOR',
      targetType: 'USER',
      targetId: created.userId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
      outcome: 'ALLOWED',
      details: { source: 'ONE_TIME_API', email: created.email },
    });
    return created;
  }

  private async createUserInternal(
    input: CreateUserInput,
    actorUserId: string | null,
  ): Promise<PublicUserDto> {
    if (typeof input.email !== 'string') {
      throw new AppError(400, 'VALIDATION_ERROR', 'Email is required.');
    }
    const email = normalizeEmail(input.email);
    if (!isValidEmail(email)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Email format is invalid.');
    }
    if (typeof input.fullName !== 'string' || input.fullName.trim().length < 2) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Full name must be at least 2 characters.',
      );
    }
    if (!(USER_ROLES as readonly string[]).includes(input.role)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid user role.');
    }
    const pwErr = validatePasswordStrength(input.password);
    if (pwErr) {
      throw new AppError(400, 'VALIDATION_ERROR', pwErr);
    }
    if (this.store.getUserByEmail(email)) {
      throw new AppError(
        409,
        'CONFLICT',
        'An account with this email address already exists.',
      );
    }
    const status: AccountStatus = input.status ?? 'PENDING_ACTIVATION';
    if (status !== 'PENDING_ACTIVATION' && status !== 'ACTIVE') {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Initial account status must be PENDING_ACTIVATION or ACTIVE.',
      );
    }
    const assignedStates = this.assertStringArray(
      input.assignedStates,
      'assignedStates',
    );
    const assignedFarmIds = this.assertStringArray(
      input.assignedFarmIds,
      'assignedFarmIds',
    );

    const passwordHash = await hashPassword(input.password, this.scryptParams);
    const nowIso = this.nowIso();
    const record: UserRecord = {
      userId: generateId(),
      email,
      fullName: input.fullName.trim(),
      role: input.role,
      status,
      passwordHash,
      tokenVersion: 1,
      assignedStates,
      assignedFarmIds,
      createdAt: nowIso,
      updatedAt: nowIso,
      lastLoginAt: null,
      suspendedAt: null,
      deactivatedAt: null,
      statusReason: null,
      createdByUserId: actorUserId,
    };
    const saved = this.store.createUser(record);
    return toPublicUserDto(saved);
  }

  public async createUserByAdmin(
    actor: AuthenticatedActor,
    input: CreateUserInput,
    meta: RequestMetadata,
  ): Promise<PublicUserDto> {
    const created = await this.createUserInternal(input, actor.userId);
    this.audit.record({
      action: 'USER_CREATED',
      actorUserId: actor.userId,
      actorRole: actor.role,
      targetType: 'USER',
      targetId: created.userId,
      installationId: actor.installationId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
      outcome: 'ALLOWED',
      details: {
        email: created.email,
        role: created.role,
        status: created.status,
      },
    });
    return created;
  }

  public updateUserByAdmin(
    actor: AuthenticatedActor,
    targetUserId: string,
    input: UpdateUserInput,
    meta: RequestMetadata,
  ): PublicUserDto {
    const existing = this.store.getUserById(targetUserId);
    if (!existing) {
      throw new AppError(404, 'NOT_FOUND', 'User account not found.');
    }

    let nextRole = existing.role;
    if (input.role !== undefined) {
      if (!(USER_ROLES as readonly string[]).includes(input.role)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid user role.');
      }
      if (
        existing.role === 'ADMINISTRATOR' &&
        input.role !== 'ADMINISTRATOR' &&
        existing.status === 'ACTIVE' &&
        this.store.countActiveAdmins() <= 1
      ) {
        throw new AppError(
          409,
          'CONFLICT',
          'Cannot demote the last active administrator account.',
        );
      }
      nextRole = input.role;
    }

    const nextName =
      input.fullName !== undefined ? input.fullName.trim() : existing.fullName;
    if (nextName.length < 2) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Full name must be at least 2 characters.',
      );
    }

    const nextStates =
      input.assignedStates !== undefined
        ? this.assertStringArray(input.assignedStates, 'assignedStates')
        : existing.assignedStates;
    const nextFarmIds =
      input.assignedFarmIds !== undefined
        ? this.assertStringArray(input.assignedFarmIds, 'assignedFarmIds')
        : existing.assignedFarmIds;

    const roleChanged = nextRole !== existing.role;
    const updated: UserRecord = {
      ...existing,
      fullName: nextName,
      role: nextRole,
      assignedStates: nextStates,
      assignedFarmIds: nextFarmIds,
      tokenVersion: roleChanged ? existing.tokenVersion + 1 : existing.tokenVersion,
      updatedAt: this.nowIso(),
    };
    this.store.updateUser(updated);

    if (roleChanged) {
      this.revokeAllUserSessionsInternal(updated.userId, 'ROLE_CHANGED');
    }

    this.audit.record({
      action: 'USER_UPDATED',
      actorUserId: actor.userId,
      actorRole: actor.role,
      targetType: 'USER',
      targetId: updated.userId,
      installationId: actor.installationId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
      outcome: 'ALLOWED',
      details: {
        roleChanged,
        previousRole: existing.role,
        newRole: updated.role,
        assignedStatesCount: updated.assignedStates.length,
        assignedFarmIdsCount: updated.assignedFarmIds.length,
      },
    });
    return toPublicUserDto(updated);
  }

  public activateUser(
    actor: AuthenticatedActor,
    targetUserId: string,
    reason: string | undefined,
    meta: RequestMetadata,
  ): PublicUserDto {
    const existing = this.store.getUserById(targetUserId);
    if (!existing) {
      throw new AppError(404, 'NOT_FOUND', 'User account not found.');
    }
    if (existing.status === 'DEACTIVATED') {
      throw new AppError(
        409,
        'CONFLICT',
        'Deactivated accounts are terminal and cannot be reactivated.',
      );
    }
    const updated: UserRecord = {
      ...existing,
      status: 'ACTIVE',
      suspendedAt: null,
      statusReason: reason?.trim() || null,
      updatedAt: this.nowIso(),
    };
    this.store.updateUser(updated);
    this.audit.record({
      action: 'USER_ACTIVATED',
      actorUserId: actor.userId,
      actorRole: actor.role,
      targetType: 'USER',
      targetId: updated.userId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
      outcome: 'ALLOWED',
      details: { previousStatus: existing.status, reason: updated.statusReason },
    });
    return toPublicUserDto(updated);
  }

  public suspendUser(
    actor: AuthenticatedActor,
    targetUserId: string,
    reason: string | undefined,
    meta: RequestMetadata,
  ): PublicUserDto {
    const existing = this.store.getUserById(targetUserId);
    if (!existing) {
      throw new AppError(404, 'NOT_FOUND', 'User account not found.');
    }
    if (existing.userId === actor.userId) {
      throw new AppError(
        409,
        'CONFLICT',
        'Administrators cannot suspend their own account.',
      );
    }
    if (existing.status === 'DEACTIVATED') {
      throw new AppError(
        409,
        'CONFLICT',
        'Cannot suspend a deactivated account.',
      );
    }
    if (
      existing.role === 'ADMINISTRATOR' &&
      existing.status === 'ACTIVE' &&
      this.store.countActiveAdmins() <= 1
    ) {
      throw new AppError(
        409,
        'CONFLICT',
        'Cannot suspend the last active administrator account.',
      );
    }
    const nowIso = this.nowIso();
    const updated: UserRecord = {
      ...existing,
      status: 'SUSPENDED',
      suspendedAt: nowIso,
      statusReason: reason?.trim() || null,
      tokenVersion: existing.tokenVersion + 1,
      updatedAt: nowIso,
    };
    this.store.updateUser(updated);
    const revokedCount = this.revokeAllUserSessionsInternal(
      updated.userId,
      'ACCOUNT_SUSPENDED',
    );
    this.audit.record({
      action: 'USER_SUSPENDED',
      actorUserId: actor.userId,
      actorRole: actor.role,
      targetType: 'USER',
      targetId: updated.userId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
      outcome: 'ALLOWED',
      details: { reason: updated.statusReason, revokedSessions: revokedCount },
    });
    return toPublicUserDto(updated);
  }

  public deactivateUser(
    actor: AuthenticatedActor,
    targetUserId: string,
    reason: string | undefined,
    meta: RequestMetadata,
  ): PublicUserDto {
    const existing = this.store.getUserById(targetUserId);
    if (!existing) {
      throw new AppError(404, 'NOT_FOUND', 'User account not found.');
    }
    if (existing.userId === actor.userId) {
      throw new AppError(
        409,
        'CONFLICT',
        'Administrators cannot deactivate their own account.',
      );
    }
    if (
      existing.role === 'ADMINISTRATOR' &&
      existing.status === 'ACTIVE' &&
      this.store.countActiveAdmins() <= 1
    ) {
      throw new AppError(
        409,
        'CONFLICT',
        'Cannot deactivate the last active administrator account.',
      );
    }
    const nowIso = this.nowIso();
    const updated: UserRecord = {
      ...existing,
      status: 'DEACTIVATED',
      deactivatedAt: nowIso,
      statusReason: reason?.trim() || null,
      tokenVersion: existing.tokenVersion + 1,
      updatedAt: nowIso,
    };
    this.store.updateUser(updated);
    const revokedCount = this.revokeAllUserSessionsInternal(
      updated.userId,
      'ACCOUNT_DEACTIVATED',
    );
    this.audit.record({
      action: 'USER_DEACTIVATED',
      actorUserId: actor.userId,
      actorRole: actor.role,
      targetType: 'USER',
      targetId: updated.userId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
      outcome: 'ALLOWED',
      details: { reason: updated.statusReason, revokedSessions: revokedCount },
    });
    return toPublicUserDto(updated);
  }

  public async login(
    input: {
      email: string;
      password: string;
      installationId?: string | null;
      deviceManufacturer?: string;
      deviceModel?: string;
      androidSdkInt?: number | null;
      appVersion?: string | null;
    },
    meta: RequestMetadata,
  ): Promise<TokenPairResult> {
    if (typeof input.email !== 'string' || typeof input.password !== 'string') {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Email and password are required.',
      );
    }
    const email = normalizeEmail(input.email);
    const ipKey = this.ipKey(meta);

    const rl = this.rateLimiter.checkLoginAllowed(ipKey, email);
    if (!rl.allowed) {
      this.audit.record({
        action: 'LOGIN_RATE_LIMITED',
        actorUserId: null,
        actorRole: null,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        requestId: meta.requestId,
        outcome: 'DENIED',
        reasonCode: 'RATE_LIMITED',
        details: { email, retryAfterSeconds: rl.retryAfterSeconds },
      });
      throw new AppError(
        429,
        'RATE_LIMITED',
        'Too many failed login attempts. Please wait before trying again.',
        { retryAfterSeconds: rl.retryAfterSeconds },
      );
    }

    const user = this.store.getUserByEmail(email);
    const hashToCheck = user
      ? user.passwordHash
      : await getDummyPasswordHash(this.scryptParams);
    const passwordMatches = await verifyPassword(input.password, hashToCheck);

    if (!user || !passwordMatches) {
      this.rateLimiter.recordLoginFailure(ipKey, email);
      this.audit.record({
        action: 'LOGIN_FAILED',
        actorUserId: user?.userId ?? null,
        actorRole: user?.role ?? null,
        targetType: 'USER',
        targetId: user?.userId ?? null,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        requestId: meta.requestId,
        outcome: 'FAILED',
        reasonCode: 'INVALID_CREDENTIALS',
        details: { email },
      });
      throw new AppError(
        401,
        'INVALID_CREDENTIALS',
        'Invalid email or password.',
      );
    }

    if (user.status !== 'ACTIVE') {
      this.audit.record({
        action: 'LOGIN_FAILED',
        actorUserId: user.userId,
        actorRole: user.role,
        targetType: 'USER',
        targetId: user.userId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        requestId: meta.requestId,
        outcome: 'DENIED',
        reasonCode: 'ACCOUNT_INACTIVE',
        details: { accountStatus: user.status },
      });
      throw new AppError(
        403,
        'ACCOUNT_INACTIVE',
        'Account is not active. Contact an administrator.',
      );
    }

    let boundInstallationId: string | null = null;
    if (input.installationId) {
      if (!isValidUuidV4(input.installationId)) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'installationId must be a valid UUID v4.',
        );
      }
      const existingDevice = this.store.getDeviceByInstallationId(
        input.installationId,
      );
      if (existingDevice) {
        if (existingDevice.status === 'REVOKED') {
          this.audit.record({
            action: 'LOGIN_FAILED',
            actorUserId: user.userId,
            actorRole: user.role,
            targetType: 'DEVICE',
            targetId: existingDevice.installationId,
            installationId: existingDevice.installationId,
            ipAddress: meta.ipAddress,
            userAgent: meta.userAgent,
            requestId: meta.requestId,
            outcome: 'DENIED',
            reasonCode: 'DEVICE_REVOKED',
          });
          throw new AppError(
            401,
            'DEVICE_REVOKED',
            'This device installation has been revoked.',
          );
        }
        if (existingDevice.userId !== user.userId) {
          this.audit.record({
            action: 'LOGIN_FAILED',
            actorUserId: user.userId,
            actorRole: user.role,
            targetType: 'DEVICE',
            targetId: existingDevice.installationId,
            installationId: existingDevice.installationId,
            ipAddress: meta.ipAddress,
            userAgent: meta.userAgent,
            requestId: meta.requestId,
            outcome: 'DENIED',
            reasonCode: 'DEVICE_MISMATCH',
          });
          throw new AppError(
            403,
            'FORBIDDEN',
            'Device installation is registered to another account.',
          );
        }
        this.store.upsertDevice({
          ...existingDevice,
          deviceManufacturer:
            input.deviceManufacturer?.trim() || existingDevice.deviceManufacturer,
          deviceModel: input.deviceModel?.trim() || existingDevice.deviceModel,
          androidSdkInt:
            input.androidSdkInt !== undefined
              ? input.androidSdkInt
              : existingDevice.androidSdkInt,
          appVersion:
            input.appVersion !== undefined
              ? input.appVersion
              : existingDevice.appVersion,
          lastSeenAt: this.nowIso(),
        });
      } else {
        const nowIso = this.nowIso();
        this.store.upsertDevice({
          installationId: input.installationId,
          userId: user.userId,
          deviceManufacturer: input.deviceManufacturer?.trim() || 'Unknown',
          deviceModel: input.deviceModel?.trim() || 'Unknown',
          androidSdkInt: input.androidSdkInt ?? null,
          appVersion: input.appVersion?.trim() || null,
          status: 'ACTIVE',
          registeredAt: nowIso,
          lastSeenAt: nowIso,
          revokedAt: null,
          revokedByUserId: null,
          revokeReason: null,
        });
      }
      boundInstallationId = input.installationId;
    }

    this.rateLimiter.recordLoginSuccess(ipKey, email);

    const nowMs = this.config.now();
    const nowIso = new Date(nowMs).toISOString();
    const updatedUser: UserRecord = {
      ...user,
      lastLoginAt: nowIso,
      updatedAt: nowIso,
    };
    this.store.updateUser(updatedUser);

    const familyId = generateId();
    const sessionId = generateId();
    const refreshExpiryIso = new Date(
      nowMs + this.config.refreshTokenTtlSeconds * 1000,
    ).toISOString();

    const session: SessionRecord = {
      sessionId,
      userId: updatedUser.userId,
      installationId: boundInstallationId,
      tokenFamilyId: familyId,
      status: 'ACTIVE',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent ? meta.userAgent.slice(0, 256) : null,
      createdAt: nowIso,
      lastUsedAt: nowIso,
      expiresAt: refreshExpiryIso,
      revokedAt: null,
      revokedReason: null,
    };
    this.store.createSession(session);

    const rawRefreshToken = generateRefreshTokenSecret();
    const refreshRecord: RefreshTokenRecord = {
      tokenId: generateId(),
      tokenHash: hashTokenSecret(rawRefreshToken),
      familyId,
      sessionId,
      userId: updatedUser.userId,
      installationId: boundInstallationId,
      issuedAt: nowIso,
      expiresAt: refreshExpiryIso,
      rotatedAt: null,
      replacedByTokenId: null,
      revokedAt: null,
      revokedReason: null,
    };
    this.store.createRefreshToken(refreshRecord);

    const { token: accessToken } = signAccessToken(
      {
        sub: updatedUser.userId,
        role: updatedUser.role,
        sid: sessionId,
        iid: boundInstallationId,
        ver: updatedUser.tokenVersion,
        iss: this.config.tokenIssuer,
        aud: this.config.tokenAudience,
      },
      {
        secret: this.config.jwtAccessSecret,
        ttlSeconds: this.config.accessTokenTtlSeconds,
        nowMs,
      },
    );

    this.audit.record({
      action: 'LOGIN_SUCCEEDED',
      actorUserId: updatedUser.userId,
      actorRole: updatedUser.role,
      targetType: 'SESSION',
      targetId: sessionId,
      installationId: boundInstallationId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
      outcome: 'ALLOWED',
    });

    return {
      accessToken,
      accessTokenExpiresInSeconds: this.config.accessTokenTtlSeconds,
      refreshToken: rawRefreshToken,
      refreshTokenExpiresAt: refreshExpiryIso,
      tokenType: 'Bearer',
      sessionId,
      user: toPublicUserDto(updatedUser),
    };
  }

  public refresh(
    input: { refreshToken: string; installationId?: string | null },
    meta: RequestMetadata,
  ): TokenPairResult {
    const rl = this.rateLimiter.checkRefreshAllowed(this.ipKey(meta));
    if (!rl.allowed) {
      throw new AppError(
        429,
        'RATE_LIMITED',
        'Too many token refresh attempts. Please retry later.',
        { retryAfterSeconds: rl.retryAfterSeconds },
      );
    }

    if (
      typeof input.refreshToken !== 'string' ||
      input.refreshToken.trim().length < 20
    ) {
      throw new AppError(
        401,
        'REFRESH_TOKEN_INVALID',
        'Refresh token is invalid.',
      );
    }

    const tokenHash = hashTokenSecret(input.refreshToken.trim());
    const stored = this.store.getRefreshTokenByHash(tokenHash);
    if (!stored || !timingSafeEqualHex(stored.tokenHash, tokenHash)) {
      throw new AppError(
        401,
        'REFRESH_TOKEN_INVALID',
        'Refresh token is invalid.',
      );
    }

    // Reuse detection: any presentation of an already rotated or revoked token
    // compromises the entire family and immediately terminates the session.
    if (stored.rotatedAt !== null || stored.revokedAt !== null) {
      this.revokeTokenFamilyInternal(stored.familyId, 'TOKEN_REUSE_DETECTED');
      this.revokeSessionInternal(stored.sessionId, 'TOKEN_REUSE_DETECTED');
      this.audit.record({
        action: 'REFRESH_TOKEN_REUSE_DETECTED',
        actorUserId: stored.userId,
        actorRole: this.store.getUserById(stored.userId)?.role ?? null,
        targetType: 'SESSION',
        targetId: stored.sessionId,
        installationId: stored.installationId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        requestId: meta.requestId,
        outcome: 'DENIED',
        reasonCode: 'REFRESH_TOKEN_REVOKED',
        details: { familyId: stored.familyId, reusedTokenId: stored.tokenId },
      });
      throw new AppError(
        401,
        'REFRESH_TOKEN_REVOKED',
        'Refresh token has been revoked. Please sign in again.',
      );
    }

    const nowMs = this.config.now();
    const nowIso = new Date(nowMs).toISOString();

    if (Date.parse(stored.expiresAt) <= nowMs) {
      this.store.updateRefreshToken({
        ...stored,
        revokedAt: nowIso,
        revokedReason: 'EXPIRED',
      });
      throw new AppError(
        401,
        'REFRESH_TOKEN_EXPIRED',
        'Refresh token has expired. Please sign in again.',
      );
    }

    const session = this.store.getSessionById(stored.sessionId);
    if (
      !session ||
      session.status !== 'ACTIVE' ||
      Date.parse(session.expiresAt) <= nowMs
    ) {
      throw new AppError(
        401,
        'SESSION_REVOKED',
        'Session is no longer active. Please sign in again.',
      );
    }

    if (
      session.installationId &&
      input.installationId &&
      input.installationId !== session.installationId
    ) {
      this.audit.record({
        action: 'DEVICE_MISMATCH',
        actorUserId: stored.userId,
        actorRole: this.store.getUserById(stored.userId)?.role ?? null,
        targetType: 'SESSION',
        targetId: session.sessionId,
        installationId: input.installationId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        requestId: meta.requestId,
        outcome: 'DENIED',
        reasonCode: 'DEVICE_MISMATCH',
      });
      throw new AppError(
        401,
        'DEVICE_MISMATCH',
        'Refresh request does not match the bound device installation.',
      );
    }

    if (session.installationId) {
      const device = this.store.getDeviceByInstallationId(session.installationId);
      if (!device || device.status === 'REVOKED') {
        this.revokeSessionInternal(session.sessionId, 'DEVICE_REVOKED');
        throw new AppError(
          401,
          'DEVICE_REVOKED',
          'This device installation has been revoked.',
        );
      }
      this.store.upsertDevice({ ...device, lastSeenAt: nowIso });
    }

    const user = this.store.getUserById(stored.userId);
    if (!user || user.status !== 'ACTIVE') {
      this.revokeSessionInternal(session.sessionId, 'ACCOUNT_INACTIVE');
      throw new AppError(
        403,
        'ACCOUNT_INACTIVE',
        'Account is not active. Contact an administrator.',
      );
    }

    // Rotate refresh token
    const newRawRefresh = generateRefreshTokenSecret();
    const newTokenId = generateId();
    const refreshExpiryIso = new Date(
      nowMs + this.config.refreshTokenTtlSeconds * 1000,
    ).toISOString();

    this.store.updateRefreshToken({
      ...stored,
      rotatedAt: nowIso,
      replacedByTokenId: newTokenId,
      revokedAt: nowIso,
      revokedReason: 'ROTATED',
    });

    this.store.createRefreshToken({
      tokenId: newTokenId,
      tokenHash: hashTokenSecret(newRawRefresh),
      familyId: stored.familyId,
      sessionId: session.sessionId,
      userId: user.userId,
      installationId: session.installationId,
      issuedAt: nowIso,
      expiresAt: refreshExpiryIso,
      rotatedAt: null,
      replacedByTokenId: null,
      revokedAt: null,
      revokedReason: null,
    });

    this.store.updateSession({
      ...session,
      lastUsedAt: nowIso,
      expiresAt: refreshExpiryIso,
      ipAddress: meta.ipAddress ?? session.ipAddress,
    });

    const { token: accessToken } = signAccessToken(
      {
        sub: user.userId,
        role: user.role,
        sid: session.sessionId,
        iid: session.installationId,
        ver: user.tokenVersion,
        iss: this.config.tokenIssuer,
        aud: this.config.tokenAudience,
      },
      {
        secret: this.config.jwtAccessSecret,
        ttlSeconds: this.config.accessTokenTtlSeconds,
        nowMs,
      },
    );

    this.audit.record({
      action: 'REFRESH_SUCCEEDED',
      actorUserId: user.userId,
      actorRole: user.role,
      targetType: 'SESSION',
      targetId: session.sessionId,
      installationId: session.installationId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
      outcome: 'ALLOWED',
    });

    return {
      accessToken,
      accessTokenExpiresInSeconds: this.config.accessTokenTtlSeconds,
      refreshToken: newRawRefresh,
      refreshTokenExpiresAt: refreshExpiryIso,
      tokenType: 'Bearer',
      sessionId: session.sessionId,
      user: toPublicUserDto(user),
    };
  }

  public authenticateAccessToken(
    accessToken: string,
    headerInstallationId: string | null,
    meta: RequestMetadata,
  ): AuthenticatedActor {
    const nowMs = this.config.now();
    const claims = verifyAccessToken(accessToken, {
      secret: this.config.jwtAccessSecret,
      issuer: this.config.tokenIssuer,
      audience: this.config.tokenAudience,
      nowMs,
    });

    const session = this.store.getSessionById(claims.sid);
    if (
      !session ||
      session.status !== 'ACTIVE' ||
      session.userId !== claims.sub ||
      Date.parse(session.expiresAt) <= nowMs
    ) {
      throw new AppError(
        401,
        'SESSION_REVOKED',
        'Session has been revoked or expired.',
      );
    }

    const user = this.store.getUserById(claims.sub);
    if (!user) {
      throw new AppError(401, 'TOKEN_INVALID', 'Authenticated user not found.');
    }
    if (user.status !== 'ACTIVE') {
      throw new AppError(
        403,
        'ACCOUNT_INACTIVE',
        'Account is not active. Contact an administrator.',
      );
    }
    if (user.tokenVersion !== claims.ver) {
      throw new AppError(
        401,
        'SESSION_REVOKED',
        'Access token has been invalidated due to a security update.',
      );
    }

    if (claims.iid) {
      if (headerInstallationId && headerInstallationId !== claims.iid) {
        this.audit.record({
          action: 'DEVICE_MISMATCH',
          actorUserId: user.userId,
          actorRole: user.role,
          targetType: 'DEVICE',
          targetId: claims.iid,
          installationId: headerInstallationId,
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
          requestId: meta.requestId,
          outcome: 'DENIED',
          reasonCode: 'DEVICE_MISMATCH',
        });
        throw new AppError(
          401,
          'DEVICE_MISMATCH',
          'Request installation header does not match token binding.',
        );
      }
      const device = this.store.getDeviceByInstallationId(claims.iid);
      if (!device || device.status === 'REVOKED' || device.userId !== user.userId) {
        throw new AppError(
          401,
          'DEVICE_REVOKED',
          'Device installation is revoked or unauthorized.',
        );
      }
    } else if (headerInstallationId) {
      const device = this.store.getDeviceByInstallationId(headerInstallationId);
      if (device && device.status === 'REVOKED') {
        throw new AppError(
          401,
          'DEVICE_REVOKED',
          'Device installation has been revoked.',
        );
      }
      if (device && device.userId !== user.userId && user.role !== 'ADMINISTRATOR') {
        throw new AppError(
          403,
          'FORBIDDEN',
          'Device installation is registered to another account.',
        );
      }
    }

    return {
      userId: user.userId,
      email: user.email,
      fullName: user.fullName,
      role: user.role,
      sessionId: session.sessionId,
      installationId: session.installationId,
      tokenVersion: user.tokenVersion,
      assignedStates: [...user.assignedStates],
      assignedFarmIds: [...user.assignedFarmIds],
    };
  }

  public logout(actor: AuthenticatedActor, meta: RequestMetadata): void {
    this.revokeSessionInternal(actor.sessionId, 'USER_LOGOUT');
    this.audit.record({
      action: 'LOGOUT',
      actorUserId: actor.userId,
      actorRole: actor.role,
      targetType: 'SESSION',
      targetId: actor.sessionId,
      installationId: actor.installationId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
      outcome: 'ALLOWED',
    });
  }

  public logoutByRefreshToken(
    refreshToken: string,
    meta: RequestMetadata,
  ): void {
    if (typeof refreshToken !== 'string' || refreshToken.trim().length < 20) {
      throw new AppError(
        401,
        'REFRESH_TOKEN_INVALID',
        'Refresh token is invalid.',
      );
    }
    const tokenHash = hashTokenSecret(refreshToken.trim());
    const stored = this.store.getRefreshTokenByHash(tokenHash);
    if (!stored || !timingSafeEqualHex(stored.tokenHash, tokenHash)) {
      throw new AppError(
        401,
        'REFRESH_TOKEN_INVALID',
        'Refresh token is invalid.',
      );
    }
    this.revokeSessionInternal(stored.sessionId, 'USER_LOGOUT');
    this.audit.record({
      action: 'LOGOUT',
      actorUserId: stored.userId,
      actorRole: this.store.getUserById(stored.userId)?.role ?? null,
      targetType: 'SESSION',
      targetId: stored.sessionId,
      installationId: stored.installationId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
      outcome: 'ALLOWED',
      details: { via: 'REFRESH_TOKEN' },
    });
  }

  public logoutAll(actor: AuthenticatedActor, meta: RequestMetadata): number {
    const user = this.store.getUserById(actor.userId);
    if (user) {
      this.store.updateUser({
        ...user,
        tokenVersion: user.tokenVersion + 1,
        updatedAt: this.nowIso(),
      });
    }
    const revoked = this.revokeAllUserSessionsInternal(actor.userId, 'USER_LOGOUT_ALL');
    this.audit.record({
      action: 'LOGOUT_ALL',
      actorUserId: actor.userId,
      actorRole: actor.role,
      targetType: 'USER',
      targetId: actor.userId,
      installationId: actor.installationId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
      outcome: 'ALLOWED',
      details: { revokedSessions: revoked },
    });
    return revoked;
  }

  public async changePassword(
    actor: AuthenticatedActor,
    input: { currentPassword: string; newPassword: string },
    meta: RequestMetadata,
  ): Promise<void> {
    const rl = this.rateLimiter.checkPasswordChangeAllowed(actor.userId);
    if (!rl.allowed) {
      throw new AppError(
        429,
        'RATE_LIMITED',
        'Too many password change attempts. Please retry later.',
        { retryAfterSeconds: rl.retryAfterSeconds },
      );
    }

    if (
      typeof input.currentPassword !== 'string' ||
      typeof input.newPassword !== 'string'
    ) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Current and new passwords are required.',
      );
    }
    const user = this.store.getUserById(actor.userId);
    if (!user) {
      throw new AppError(404, 'NOT_FOUND', 'User account not found.');
    }
    const valid = await verifyPassword(input.currentPassword, user.passwordHash);
    if (!valid) {
      this.audit.record({
        action: 'PASSWORD_CHANGED',
        actorUserId: actor.userId,
        actorRole: actor.role,
        targetType: 'USER',
        targetId: actor.userId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        requestId: meta.requestId,
        outcome: 'DENIED',
        reasonCode: 'INVALID_CREDENTIALS',
      });
      throw new AppError(
        401,
        'INVALID_CREDENTIALS',
        'Current password is incorrect.',
      );
    }
    if (input.currentPassword === input.newPassword) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'New password must differ from the current password.',
      );
    }
    const pwErr = validatePasswordStrength(input.newPassword);
    if (pwErr) {
      throw new AppError(400, 'VALIDATION_ERROR', pwErr);
    }

    const newHash = await hashPassword(input.newPassword, this.scryptParams);
    this.store.updateUser({
      ...user,
      passwordHash: newHash,
      tokenVersion: user.tokenVersion + 1,
      updatedAt: this.nowIso(),
    });
    const revoked = this.revokeAllUserSessionsInternal(
      user.userId,
      'PASSWORD_CHANGED',
    );
    this.audit.record({
      action: 'PASSWORD_CHANGED',
      actorUserId: actor.userId,
      actorRole: actor.role,
      targetType: 'USER',
      targetId: actor.userId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
      outcome: 'ALLOWED',
      details: { revokedSessions: revoked },
    });
  }

  public async resetPasswordByAdmin(
    actor: AuthenticatedActor,
    targetUserId: string,
    newPassword: string,
    meta: RequestMetadata,
  ): Promise<void> {
    const user = this.store.getUserById(targetUserId);
    if (!user) {
      throw new AppError(404, 'NOT_FOUND', 'User account not found.');
    }
    const pwErr = validatePasswordStrength(newPassword);
    if (pwErr) {
      throw new AppError(400, 'VALIDATION_ERROR', pwErr);
    }
    const newHash = await hashPassword(newPassword, this.scryptParams);
    this.store.updateUser({
      ...user,
      passwordHash: newHash,
      tokenVersion: user.tokenVersion + 1,
      updatedAt: this.nowIso(),
    });
    const revoked = this.revokeAllUserSessionsInternal(
      user.userId,
      'PASSWORD_RESET_BY_ADMIN',
    );
    this.audit.record({
      action: 'PASSWORD_RESET_BY_ADMIN',
      actorUserId: actor.userId,
      actorRole: actor.role,
      targetType: 'USER',
      targetId: user.userId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
      outcome: 'ALLOWED',
      details: { revokedSessions: revoked },
    });
  }

  public registerDevice(
    actor: AuthenticatedActor,
    input: RegisterDeviceInput,
    meta: RequestMetadata,
  ): PublicDeviceDto {
    if (
      typeof input.installationId !== 'string' ||
      !isValidUuidV4(input.installationId)
    ) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'installationId must be a valid UUID v4.',
      );
    }
    const existing = this.store.getDeviceByInstallationId(input.installationId);
    if (existing) {
      if (existing.status === 'REVOKED') {
        throw new AppError(
          401,
          'DEVICE_REVOKED',
          'This device installation has been revoked and cannot be re-registered.',
        );
      }
      if (existing.userId !== actor.userId && actor.role !== 'ADMINISTRATOR') {
        this.audit.record({
          action: 'ACCESS_DENIED',
          actorUserId: actor.userId,
          actorRole: actor.role,
          targetType: 'DEVICE',
          targetId: existing.installationId,
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
          requestId: meta.requestId,
          outcome: 'DENIED',
          reasonCode: 'FORBIDDEN',
          details: { attemptedAction: 'REGISTER_FOREIGN_DEVICE' },
        });
        throw new AppError(
          403,
          'FORBIDDEN',
          'Device installation is registered to another account.',
        );
      }
    }

    const nowIso = this.nowIso();
    const record: DeviceRecord = {
      installationId: input.installationId,
      userId: existing ? existing.userId : actor.userId,
      deviceManufacturer:
        input.deviceManufacturer?.trim().slice(0, 80) ||
        existing?.deviceManufacturer ||
        'Unknown',
      deviceModel:
        input.deviceModel?.trim().slice(0, 80) ||
        existing?.deviceModel ||
        'Unknown',
      androidSdkInt:
        input.androidSdkInt !== undefined
          ? input.androidSdkInt
          : (existing?.androidSdkInt ?? null),
      appVersion:
        input.appVersion !== undefined
          ? input.appVersion?.trim().slice(0, 40) || null
          : (existing?.appVersion ?? null),
      status: 'ACTIVE',
      registeredAt: existing?.registeredAt ?? nowIso,
      lastSeenAt: nowIso,
      revokedAt: null,
      revokedByUserId: null,
      revokeReason: null,
    };
    const saved = this.store.upsertDevice(record);
    this.audit.record({
      action: 'DEVICE_REGISTERED',
      actorUserId: actor.userId,
      actorRole: actor.role,
      targetType: 'DEVICE',
      targetId: saved.installationId,
      installationId: saved.installationId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
      outcome: 'ALLOWED',
      details: {
        deviceModel: saved.deviceModel,
        appVersion: saved.appVersion,
      },
    });
    return toPublicDeviceDto(saved);
  }

  public revokeDevice(
    actor: AuthenticatedActor,
    installationId: string,
    reason: string | undefined,
    meta: RequestMetadata,
  ): PublicDeviceDto {
    const device = this.store.getDeviceByInstallationId(installationId);
    if (!device) {
      throw new AppError(404, 'NOT_FOUND', 'Device installation not found.');
    }
    if (device.userId !== actor.userId && actor.role !== 'ADMINISTRATOR') {
      this.audit.record({
        action: 'ACCESS_DENIED',
        actorUserId: actor.userId,
        actorRole: actor.role,
        targetType: 'DEVICE',
        targetId: installationId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        requestId: meta.requestId,
        outcome: 'DENIED',
        reasonCode: 'FORBIDDEN',
      });
      throw new AppError(
        403,
        'FORBIDDEN',
        'You are not authorized to revoke this device.',
      );
    }

    const nowIso = this.nowIso();
    const updated: DeviceRecord = {
      ...device,
      status: 'REVOKED',
      revokedAt: nowIso,
      revokedByUserId: actor.userId,
      revokeReason: reason?.trim() || 'REVOKED',
    };
    this.store.upsertDevice(updated);

    const sessions = this.store.listSessionsByDevice(installationId);
    let revokedSessions = 0;
    for (const s of sessions) {
      if (s.status === 'ACTIVE') {
        this.revokeSessionInternal(s.sessionId, 'DEVICE_REVOKED');
        revokedSessions++;
      }
    }

    this.audit.record({
      action: 'DEVICE_REVOKED',
      actorUserId: actor.userId,
      actorRole: actor.role,
      targetType: 'DEVICE',
      targetId: installationId,
      installationId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
      outcome: 'ALLOWED',
      details: { reason: updated.revokeReason, revokedSessions },
    });
    return toPublicDeviceDto(updated);
  }

  public listSessionsForUser(
    targetUserId: string,
    currentSessionId: string | null,
  ): PublicSessionDto[] {
    return this.store
      .listSessionsByUser(targetUserId)
      .map((s) => toPublicSessionDto(s, currentSessionId));
  }

  public revokeSessionById(
    actor: AuthenticatedActor,
    sessionId: string,
    meta: RequestMetadata,
  ): PublicSessionDto {
    const session = this.store.getSessionById(sessionId);
    if (!session) {
      throw new AppError(404, 'NOT_FOUND', 'Session not found.');
    }
    if (session.userId !== actor.userId && actor.role !== 'ADMINISTRATOR') {
      this.audit.record({
        action: 'ACCESS_DENIED',
        actorUserId: actor.userId,
        actorRole: actor.role,
        targetType: 'SESSION',
        targetId: sessionId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        requestId: meta.requestId,
        outcome: 'DENIED',
        reasonCode: 'FORBIDDEN',
      });
      throw new AppError(
        403,
        'FORBIDDEN',
        'You are not authorized to revoke this session.',
      );
    }

    const updated = this.revokeSessionInternal(
      sessionId,
      actor.role === 'ADMINISTRATOR' && session.userId !== actor.userId
        ? 'ADMIN_REVOKED'
        : 'USER_REVOKED',
    );
    this.audit.record({
      action: 'SESSION_REVOKED',
      actorUserId: actor.userId,
      actorRole: actor.role,
      targetType: 'SESSION',
      targetId: sessionId,
      installationId: session.installationId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
      outcome: 'ALLOWED',
    });
    return toPublicSessionDto(updated, actor.sessionId);
  }

  public revokeAllSessionsForUserByAdmin(
    actor: AuthenticatedActor,
    targetUserId: string,
    meta: RequestMetadata,
  ): number {
    const user = this.store.getUserById(targetUserId);
    if (!user) {
      throw new AppError(404, 'NOT_FOUND', 'User account not found.');
    }
    this.store.updateUser({
      ...user,
      tokenVersion: user.tokenVersion + 1,
      updatedAt: this.nowIso(),
    });
    const revoked = this.revokeAllUserSessionsInternal(
      targetUserId,
      'ADMIN_REVOKED_ALL',
    );
    this.audit.record({
      action: 'SESSION_REVOKED',
      actorUserId: actor.userId,
      actorRole: actor.role,
      targetType: 'USER',
      targetId: targetUserId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
      outcome: 'ALLOWED',
      details: { scope: 'ALL_SESSIONS', revokedSessions: revoked },
    });
    return revoked;
  }

  private revokeSessionInternal(
    sessionId: string,
    reason: string,
  ): SessionRecord {
    const session = this.store.getSessionById(sessionId);
    if (!session) {
      throw new AppError(404, 'NOT_FOUND', 'Session not found.');
    }
    const nowIso = this.nowIso();
    const updated: SessionRecord =
      session.status === 'REVOKED'
        ? session
        : {
            ...session,
            status: 'REVOKED',
            revokedAt: nowIso,
            revokedReason: reason,
          };
    this.store.updateSession(updated);

    for (const token of this.store.listRefreshTokensBySession(sessionId)) {
      if (token.revokedAt === null) {
        this.store.updateRefreshToken({
          ...token,
          revokedAt: nowIso,
          revokedReason: reason,
        });
      }
    }
    return updated;
  }

  private revokeTokenFamilyInternal(familyId: string, reason: string): void {
    const nowIso = this.nowIso();
    for (const token of this.store.listRefreshTokensByFamily(familyId)) {
      if (token.revokedAt === null) {
        this.store.updateRefreshToken({
          ...token,
          revokedAt: nowIso,
          revokedReason: reason,
        });
      }
    }
  }

  private revokeAllUserSessionsInternal(userId: string, reason: string): number {
    const nowIso = this.nowIso();
    let count = 0;
    for (const s of this.store.listSessionsByUser(userId)) {
      if (s.status === 'ACTIVE') {
        this.store.updateSession({
          ...s,
          status: 'REVOKED',
          revokedAt: nowIso,
          revokedReason: reason,
        });
        count++;
      }
    }
    for (const token of this.store.listRefreshTokensByUser(userId)) {
      if (token.revokedAt === null) {
        this.store.updateRefreshToken({
          ...token,
          revokedAt: nowIso,
          revokedReason: reason,
        });
      }
    }
    return count;
  }
}
