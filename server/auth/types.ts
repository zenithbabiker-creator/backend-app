export type UserRole =
  | 'FIELD_REPRESENTATIVE'
  | 'AGRICULTURAL_EXPERT'
  | 'ADMINISTRATOR';

export const USER_ROLES: readonly UserRole[] = [
  'FIELD_REPRESENTATIVE',
  'AGRICULTURAL_EXPERT',
  'ADMINISTRATOR',
] as const;

export type AccountStatus =
  | 'PENDING_ACTIVATION'
  | 'ACTIVE'
  | 'SUSPENDED'
  | 'DEACTIVATED';

export type DeviceStatus = 'ACTIVE' | 'REVOKED';

export type SessionStatus = 'ACTIVE' | 'REVOKED' | 'EXPIRED';

export type AuditOutcome = 'ALLOWED' | 'DENIED' | 'FAILED';

export type ReviewRequestStatus =
  | 'OPEN_AWAITING_REP'
  | 'RESPONDED_PENDING_SYNC'
  | 'SENT_TO_EXPERT'
  | 'CLOSED';

export interface UserRecord {
  userId: string;
  email: string;
  fullName: string;
  role: UserRole;
  status: AccountStatus;
  passwordHash: string;
  tokenVersion: number;
  assignedStates: string[];
  assignedFarmIds: string[];
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string | null;
  suspendedAt: string | null;
  deactivatedAt: string | null;
  statusReason: string | null;
  createdByUserId: string | null;
}

/**
 * Public-safe user projection. Never includes passwordHash or internal secrets.
 */
export interface PublicUserDto {
  userId: string;
  email: string;
  fullName: string;
  role: UserRole;
  status: AccountStatus;
  assignedStates: string[];
  assignedFarmIds: string[];
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string | null;
  suspendedAt: string | null;
  deactivatedAt: string | null;
  statusReason: string | null;
}

export interface DeviceRecord {
  installationId: string;
  userId: string;
  deviceManufacturer: string;
  deviceModel: string;
  androidSdkInt: number | null;
  appVersion: string | null;
  status: DeviceStatus;
  registeredAt: string;
  lastSeenAt: string;
  revokedAt: string | null;
  revokedByUserId: string | null;
  revokeReason: string | null;
}

export interface PublicDeviceDto {
  installationId: string;
  userId: string;
  deviceManufacturer: string;
  deviceModel: string;
  androidSdkInt: number | null;
  appVersion: string | null;
  status: DeviceStatus;
  registeredAt: string;
  lastSeenAt: string;
  revokedAt: string | null;
  revokeReason: string | null;
}

export interface SessionRecord {
  sessionId: string;
  userId: string;
  installationId: string | null;
  tokenFamilyId: string;
  status: SessionStatus;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;
  lastUsedAt: string;
  expiresAt: string;
  revokedAt: string | null;
  revokedReason: string | null;
}

export interface PublicSessionDto {
  sessionId: string;
  userId: string;
  installationId: string | null;
  status: SessionStatus;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;
  lastUsedAt: string;
  expiresAt: string;
  revokedAt: string | null;
  revokedReason: string | null;
  isCurrent: boolean;
}

/**
 * Stores ONLY a SHA-256 hash of the refresh token secret — never the raw token.
 */
export interface RefreshTokenRecord {
  tokenId: string;
  tokenHash: string;
  familyId: string;
  sessionId: string;
  userId: string;
  installationId: string | null;
  issuedAt: string;
  expiresAt: string;
  rotatedAt: string | null;
  replacedByTokenId: string | null;
  revokedAt: string | null;
  revokedReason: string | null;
}

export interface AccessTokenClaims {
  sub: string;
  role: UserRole;
  sid: string;
  iid: string | null;
  jti: string;
  ver: number;
  iss: string;
  aud: string;
  iat: number;
  exp: number;
}

export interface AuthenticatedActor {
  userId: string;
  email: string;
  fullName: string;
  role: UserRole;
  sessionId: string;
  installationId: string | null;
  tokenVersion: number;
  assignedStates: string[];
  assignedFarmIds: string[];
}

export interface AuditLogRecord {
  auditId: string;
  action: string;
  actorUserId: string | null;
  actorRole: UserRole | null;
  targetType: string | null;
  targetId: string | null;
  installationId: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  requestId: string | null;
  outcome: AuditOutcome;
  reasonCode: string | null;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface FarmResourceRecord {
  farmId: string;
  shortCode: string;
  farmNameOrCode: string;
  state: string;
  locality: string;
  areaName: string;
  ownerUserId: string;
  assignedExpertUserIds: string[];
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  createdByUserId: string;
  updatedByUserId: string;
}

export interface DiagnosisResourceRecord {
  diagnosisId: string;
  farmId: string;
  visitId: string;
  diagnosisStatus: string;
  diseaseOrStressName: string | null;
  conditionCategory: string;
  expertUserId: string;
  expertNotes: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ReviewRequestResourceRecord {
  requestId: string;
  requestNumber: string;
  farmId: string;
  visitId: string;
  requestedByExpertUserId: string;
  requestedDetails: string;
  status: ReviewRequestStatus;
  repResponseText: string | null;
  respondedByUserId: string | null;
  respondedAt: string | null;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RequestMetadata {
  requestId: string;
  ipAddress: string | null;
  userAgent: string | null;
}

export function toPublicUserDto(user: UserRecord): PublicUserDto {
  return {
    userId: user.userId,
    email: user.email,
    fullName: user.fullName,
    role: user.role,
    status: user.status,
    assignedStates: [...user.assignedStates],
    assignedFarmIds: [...user.assignedFarmIds],
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    lastLoginAt: user.lastLoginAt,
    suspendedAt: user.suspendedAt,
    deactivatedAt: user.deactivatedAt,
    statusReason: user.statusReason,
  };
}

export function toPublicDeviceDto(device: DeviceRecord): PublicDeviceDto {
  return {
    installationId: device.installationId,
    userId: device.userId,
    deviceManufacturer: device.deviceManufacturer,
    deviceModel: device.deviceModel,
    androidSdkInt: device.androidSdkInt,
    appVersion: device.appVersion,
    status: device.status,
    registeredAt: device.registeredAt,
    lastSeenAt: device.lastSeenAt,
    revokedAt: device.revokedAt,
    revokeReason: device.revokeReason,
  };
}

export function toPublicSessionDto(
  session: SessionRecord,
  currentSessionId: string | null,
): PublicSessionDto {
  return {
    sessionId: session.sessionId,
    userId: session.userId,
    installationId: session.installationId,
    status: session.status,
    ipAddress: session.ipAddress,
    userAgent: session.userAgent,
    createdAt: session.createdAt,
    lastUsedAt: session.lastUsedAt,
    expiresAt: session.expiresAt,
    revokedAt: session.revokedAt,
    revokedReason: session.revokedReason,
    isCurrent: currentSessionId !== null && session.sessionId === currentSessionId,
  };
}
