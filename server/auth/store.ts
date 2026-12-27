import type {
  AccountStatus,
  DeviceRecord,
  DiagnosisResourceRecord,
  FarmResourceRecord,
  RefreshTokenRecord,
  ReviewRequestResourceRecord,
  SessionRecord,
  UserRecord,
  UserRole,
} from './types.ts';

export interface UserListFilter {
  role?: UserRole;
  status?: AccountStatus;
  search?: string;
  limit?: number;
  offset?: number;
}

/**
 * Storage contract for authentication, devices, sessions, and refresh tokens.
 * Swap InMemoryAuthStore with a PostgreSQL implementation in database deployment.
 */
export interface AuthStore {
  createUser(user: UserRecord): UserRecord;
  getUserById(userId: string): UserRecord | null;
  getUserByEmail(email: string): UserRecord | null;
  updateUser(user: UserRecord): UserRecord;
  listUsers(filter: UserListFilter): { items: UserRecord[]; total: number };
  countActiveAdmins(): number;
  hasAnyAdmin(): boolean;

  upsertDevice(device: DeviceRecord): DeviceRecord;
  getDeviceByInstallationId(installationId: string): DeviceRecord | null;
  listDevicesByUser(userId: string): DeviceRecord[];
  listAllDevices(): DeviceRecord[];

  createSession(session: SessionRecord): SessionRecord;
  getSessionById(sessionId: string): SessionRecord | null;
  updateSession(session: SessionRecord): SessionRecord;
  listSessionsByUser(userId: string): SessionRecord[];
  listSessionsByDevice(installationId: string): SessionRecord[];

  createRefreshToken(token: RefreshTokenRecord): RefreshTokenRecord;
  getRefreshTokenByHash(tokenHash: string): RefreshTokenRecord | null;
  updateRefreshToken(token: RefreshTokenRecord): RefreshTokenRecord;
  listRefreshTokensByFamily(familyId: string): RefreshTokenRecord[];
  listRefreshTokensBySession(sessionId: string): RefreshTokenRecord[];
  listRefreshTokensByUser(userId: string): RefreshTokenRecord[];
}

export interface ResourceScopeStore {
  createFarm(farm: FarmResourceRecord): FarmResourceRecord;
  getFarmById(farmId: string): FarmResourceRecord | null;
  updateFarm(farm: FarmResourceRecord): FarmResourceRecord;
  listAllFarms(): FarmResourceRecord[];

  createDiagnosis(diagnosis: DiagnosisResourceRecord): DiagnosisResourceRecord;
  listDiagnosesByFarm(farmId: string): DiagnosisResourceRecord[];

  createReviewRequest(request: ReviewRequestResourceRecord): ReviewRequestResourceRecord;
  getReviewRequestById(requestId: string): ReviewRequestResourceRecord | null;
  updateReviewRequest(request: ReviewRequestResourceRecord): ReviewRequestResourceRecord;
  listReviewRequestsByFarm(farmId: string): ReviewRequestResourceRecord[];
}

export class InMemoryAuthStore implements AuthStore {
  private readonly usersById = new Map<string, UserRecord>();
  private readonly userIdByEmail = new Map<string, string>();
  private readonly devicesByInstallId = new Map<string, DeviceRecord>();
  private readonly sessionsById = new Map<string, SessionRecord>();
  private readonly tokensByHash = new Map<string, RefreshTokenRecord>();

  public createUser(user: UserRecord): UserRecord {
    const emailKey = user.email.toLowerCase();
    if (this.userIdByEmail.has(emailKey)) {
      throw new Error(`DUPLICATE_EMAIL:${emailKey}`);
    }
    const copy = structuredClone(user);
    this.usersById.set(copy.userId, copy);
    this.userIdByEmail.set(emailKey, copy.userId);
    return structuredClone(copy);
  }

  public getUserById(userId: string): UserRecord | null {
    const found = this.usersById.get(userId);
    return found ? structuredClone(found) : null;
  }

  public getUserByEmail(email: string): UserRecord | null {
    const id = this.userIdByEmail.get(email.toLowerCase());
    if (!id) return null;
    return this.getUserById(id);
  }

  public updateUser(user: UserRecord): UserRecord {
    const existing = this.usersById.get(user.userId);
    if (!existing) {
      throw new Error(`USER_NOT_FOUND:${user.userId}`);
    }
    const oldEmail = existing.email.toLowerCase();
    const newEmail = user.email.toLowerCase();
    if (oldEmail !== newEmail && this.userIdByEmail.has(newEmail)) {
      throw new Error(`DUPLICATE_EMAIL:${newEmail}`);
    }
    if (oldEmail !== newEmail) {
      this.userIdByEmail.delete(oldEmail);
      this.userIdByEmail.set(newEmail, user.userId);
    }
    const copy = structuredClone(user);
    this.usersById.set(copy.userId, copy);
    return structuredClone(copy);
  }

  public listUsers(filter: UserListFilter): { items: UserRecord[]; total: number } {
    const needle = filter.search?.trim().toLowerCase() ?? '';
    const filtered = [...this.usersById.values()]
      .filter((u) => {
        if (filter.role && u.role !== filter.role) return false;
        if (filter.status && u.status !== filter.status) return false;
        if (
          needle &&
          !u.email.toLowerCase().includes(needle) &&
          !u.fullName.toLowerCase().includes(needle)
        ) {
          return false;
        }
        return true;
      })
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));

    const limit = Math.min(200, Math.max(1, filter.limit ?? 50));
    const offset = Math.max(0, filter.offset ?? 0);
    return {
      items: filtered.slice(offset, offset + limit).map((u) => structuredClone(u)),
      total: filtered.length,
    };
  }

  public countActiveAdmins(): number {
    let count = 0;
    for (const u of this.usersById.values()) {
      if (u.role === 'ADMINISTRATOR' && u.status === 'ACTIVE') count++;
    }
    return count;
  }

  public hasAnyAdmin(): boolean {
    for (const u of this.usersById.values()) {
      if (u.role === 'ADMINISTRATOR') return true;
    }
    return false;
  }

  public upsertDevice(device: DeviceRecord): DeviceRecord {
    const copy = structuredClone(device);
    this.devicesByInstallId.set(copy.installationId, copy);
    return structuredClone(copy);
  }

  public getDeviceByInstallationId(installationId: string): DeviceRecord | null {
    const found = this.devicesByInstallId.get(installationId);
    return found ? structuredClone(found) : null;
  }

  public listDevicesByUser(userId: string): DeviceRecord[] {
    return [...this.devicesByInstallId.values()]
      .filter((d) => d.userId === userId)
      .map((d) => structuredClone(d));
  }

  public listAllDevices(): DeviceRecord[] {
    return [...this.devicesByInstallId.values()].map((d) => structuredClone(d));
  }

  public createSession(session: SessionRecord): SessionRecord {
    const copy = structuredClone(session);
    this.sessionsById.set(copy.sessionId, copy);
    return structuredClone(copy);
  }

  public getSessionById(sessionId: string): SessionRecord | null {
    const found = this.sessionsById.get(sessionId);
    return found ? structuredClone(found) : null;
  }

  public updateSession(session: SessionRecord): SessionRecord {
    const copy = structuredClone(session);
    this.sessionsById.set(copy.sessionId, copy);
    return structuredClone(copy);
  }

  public listSessionsByUser(userId: string): SessionRecord[] {
    return [...this.sessionsById.values()]
      .filter((s) => s.userId === userId)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
      .map((s) => structuredClone(s));
  }

  public listSessionsByDevice(installationId: string): SessionRecord[] {
    return [...this.sessionsById.values()]
      .filter((s) => s.installationId === installationId)
      .map((s) => structuredClone(s));
  }

  public createRefreshToken(token: RefreshTokenRecord): RefreshTokenRecord {
    const copy = structuredClone(token);
    this.tokensByHash.set(copy.tokenHash, copy);
    return structuredClone(copy);
  }

  public getRefreshTokenByHash(tokenHash: string): RefreshTokenRecord | null {
    const found = this.tokensByHash.get(tokenHash);
    return found ? structuredClone(found) : null;
  }

  public updateRefreshToken(token: RefreshTokenRecord): RefreshTokenRecord {
    const copy = structuredClone(token);
    this.tokensByHash.set(copy.tokenHash, copy);
    return structuredClone(copy);
  }

  public listRefreshTokensByFamily(familyId: string): RefreshTokenRecord[] {
    return [...this.tokensByHash.values()]
      .filter((t) => t.familyId === familyId)
      .map((t) => structuredClone(t));
  }

  public listRefreshTokensBySession(sessionId: string): RefreshTokenRecord[] {
    return [...this.tokensByHash.values()]
      .filter((t) => t.sessionId === sessionId)
      .map((t) => structuredClone(t));
  }

  public listRefreshTokensByUser(userId: string): RefreshTokenRecord[] {
    return [...this.tokensByHash.values()]
      .filter((t) => t.userId === userId)
      .map((t) => structuredClone(t));
  }
}

export class InMemoryResourceScopeStore implements ResourceScopeStore {
  private readonly farms = new Map<string, FarmResourceRecord>();
  private readonly diagnoses = new Map<string, DiagnosisResourceRecord>();
  private readonly reviewRequests = new Map<string, ReviewRequestResourceRecord>();

  public createFarm(farm: FarmResourceRecord): FarmResourceRecord {
    if (this.farms.has(farm.farmId)) {
      throw new Error(`DUPLICATE_FARM:${farm.farmId}`);
    }
    const copy = structuredClone(farm);
    this.farms.set(copy.farmId, copy);
    return structuredClone(copy);
  }

  public getFarmById(farmId: string): FarmResourceRecord | null {
    const found = this.farms.get(farmId);
    return found ? structuredClone(found) : null;
  }

  public updateFarm(farm: FarmResourceRecord): FarmResourceRecord {
    const copy = structuredClone(farm);
    this.farms.set(copy.farmId, copy);
    return structuredClone(copy);
  }

  public listAllFarms(): FarmResourceRecord[] {
    return [...this.farms.values()].map((f) => structuredClone(f));
  }

  public createDiagnosis(diagnosis: DiagnosisResourceRecord): DiagnosisResourceRecord {
    const copy = structuredClone(diagnosis);
    this.diagnoses.set(copy.diagnosisId, copy);
    return structuredClone(copy);
  }

  public listDiagnosesByFarm(farmId: string): DiagnosisResourceRecord[] {
    return [...this.diagnoses.values()]
      .filter((d) => d.farmId === farmId)
      .map((d) => structuredClone(d));
  }

  public createReviewRequest(
    request: ReviewRequestResourceRecord,
  ): ReviewRequestResourceRecord {
    const copy = structuredClone(request);
    this.reviewRequests.set(copy.requestId, copy);
    return structuredClone(copy);
  }

  public getReviewRequestById(requestId: string): ReviewRequestResourceRecord | null {
    const found = this.reviewRequests.get(requestId);
    return found ? structuredClone(found) : null;
  }

  public updateReviewRequest(
    request: ReviewRequestResourceRecord,
  ): ReviewRequestResourceRecord {
    const copy = structuredClone(request);
    this.reviewRequests.set(copy.requestId, copy);
    return structuredClone(copy);
  }

  public listReviewRequestsByFarm(farmId: string): ReviewRequestResourceRecord[] {
    return [...this.reviewRequests.values()]
      .filter((r) => r.farmId === farmId)
      .map((r) => structuredClone(r));
  }
}
