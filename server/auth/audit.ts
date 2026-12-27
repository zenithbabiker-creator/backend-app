import { generateId } from './crypto.ts';
import type { AuditLogRecord, AuditOutcome, UserRole } from './types.ts';

const SENSITIVE_KEY_PATTERN =
  /(password|passwd|secret|token|hash|authorization|cookie|credential|apikey|api_key|privatekey|private_key)/i;

const MAX_DEPTH = 4;
const MAX_STRING_LEN = 512;

export function redactSensitiveDetails(
  value: unknown,
  depth = 0,
): unknown {
  if (depth > MAX_DEPTH) return '[TRUNCATED_DEPTH]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return value.length > MAX_STRING_LEN
      ? `${value.slice(0, MAX_STRING_LEN)}...[TRUNCATED]`
      : value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => redactSensitiveDetails(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = redactSensitiveDetails(entry, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

export interface AuditEntryInput {
  action: string;
  actorUserId: string | null;
  actorRole: UserRole | null;
  targetType?: string | null;
  targetId?: string | null;
  installationId?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
  outcome: AuditOutcome;
  reasonCode?: string | null;
  details?: Record<string, unknown>;
}

export interface AuditLogFilter {
  action?: string;
  actorUserId?: string;
  targetId?: string;
  outcome?: AuditOutcome;
  limit?: number;
  offset?: number;
}

export interface AuditStore {
  append(record: AuditLogRecord): void;
  query(filter: AuditLogFilter): { items: AuditLogRecord[]; total: number };
}

export class InMemoryAuditStore implements AuditStore {
  private readonly records: AuditLogRecord[] = [];
  private readonly maxEntries: number;

  constructor(maxEntries = 50_000) {
    this.maxEntries = maxEntries;
  }

  public append(record: AuditLogRecord): void {
    // Store immutable cloned snapshot
    this.records.push(structuredClone(record));
    if (this.records.length > this.maxEntries) {
      this.records.shift();
    }
  }

  public query(filter: AuditLogFilter): { items: AuditLogRecord[]; total: number } {
    const filtered = this.records
      .filter((r) => {
        if (filter.action && r.action !== filter.action) return false;
        if (filter.actorUserId && r.actorUserId !== filter.actorUserId) return false;
        if (filter.targetId && r.targetId !== filter.targetId) return false;
        if (filter.outcome && r.outcome !== filter.outcome) return false;
        return true;
      })
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));

    const limit = Math.min(200, Math.max(1, filter.limit ?? 50));
    const offset = Math.max(0, filter.offset ?? 0);
    return {
      items: filtered.slice(offset, offset + limit).map((r) => structuredClone(r)),
      total: filtered.length,
    };
  }
}

export class AuditLogger {
  private readonly store: AuditStore;
  private readonly now: () => number;

  constructor(store: AuditStore = new InMemoryAuditStore(), now: () => number = () => Date.now()) {
    this.store = store;
    this.now = now;
  }

  public record(input: AuditEntryInput): AuditLogRecord {
    const sanitized = input.details
      ? (redactSensitiveDetails(input.details) as Record<string, unknown>)
      : {};
    const entry: AuditLogRecord = {
      auditId: generateId(),
      action: input.action,
      actorUserId: input.actorUserId,
      actorRole: input.actorRole,
      targetType: input.targetType ?? null,
      targetId: input.targetId ?? null,
      installationId: input.installationId ?? null,
      ipAddress: input.ipAddress ?? null,
      userAgent: input.userAgent ? input.userAgent.slice(0, 256) : null,
      requestId: input.requestId ?? null,
      outcome: input.outcome,
      reasonCode: input.reasonCode ?? null,
      details: sanitized,
      createdAt: new Date(this.now()).toISOString(),
    };
    this.store.append(entry);
    return entry;
  }

  public query(filter: AuditLogFilter): { items: AuditLogRecord[]; total: number } {
    return this.store.query(filter);
  }
}
