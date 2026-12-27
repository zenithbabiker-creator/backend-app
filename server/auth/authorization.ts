import type {
  AuthenticatedActor,
  DeviceRecord,
  FarmResourceRecord,
  SessionRecord,
  UserRole,
} from './types.ts';

export function hasRole(
  actor: AuthenticatedActor,
  allowedRoles: readonly UserRole[],
): boolean {
  return allowedRoles.includes(actor.role);
}

export function isExpertAssignedToFarm(
  actor: AuthenticatedActor,
  farm: FarmResourceRecord,
): boolean {
  if (actor.role !== 'AGRICULTURAL_EXPERT') return false;
  if (farm.assignedExpertUserIds.includes(actor.userId)) return true;
  if (actor.assignedFarmIds.includes(farm.farmId)) return true;
  const normalizedFarmState = farm.state.trim().toLowerCase();
  return actor.assignedStates.some(
    (s) => s.trim().toLowerCase() === normalizedFarmState,
  );
}

export function canCreateFarm(actor: AuthenticatedActor): boolean {
  return actor.role === 'FIELD_REPRESENTATIVE' || actor.role === 'ADMINISTRATOR';
}

export function canReadFarm(
  actor: AuthenticatedActor,
  farm: FarmResourceRecord,
): boolean {
  switch (actor.role) {
    case 'ADMINISTRATOR':
      return true;
    case 'FIELD_REPRESENTATIVE':
      return farm.ownerUserId === actor.userId;
    case 'AGRICULTURAL_EXPERT':
      return isExpertAssignedToFarm(actor, farm);
    default:
      return false;
  }
}

export function canUpdateFarm(
  actor: AuthenticatedActor,
  farm: FarmResourceRecord,
): boolean {
  switch (actor.role) {
    case 'ADMINISTRATOR':
      return true;
    case 'FIELD_REPRESENTATIVE':
      return farm.ownerUserId === actor.userId;
    case 'AGRICULTURAL_EXPERT':
      return false;
    default:
      return false;
  }
}

/**
 * Scientific separation rule: only assigned AGRICULTURAL_EXPERT accounts may
 * author or confirm diagnoses. Representatives and Administrators are denied.
 */
export function canAuthorDiagnosis(
  actor: AuthenticatedActor,
  farm: FarmResourceRecord,
): boolean {
  return isExpertAssignedToFarm(actor, farm);
}

export function canCreateOrCloseReviewRequest(
  actor: AuthenticatedActor,
  farm: FarmResourceRecord,
): boolean {
  return isExpertAssignedToFarm(actor, farm);
}

export function canRespondToReviewRequest(
  actor: AuthenticatedActor,
  farm: FarmResourceRecord,
): boolean {
  return (
    actor.role === 'FIELD_REPRESENTATIVE' && farm.ownerUserId === actor.userId
  );
}

export function canManageDevice(
  actor: AuthenticatedActor,
  device: DeviceRecord,
): boolean {
  return actor.role === 'ADMINISTRATOR' || device.userId === actor.userId;
}

export function canManageSession(
  actor: AuthenticatedActor,
  session: SessionRecord,
): boolean {
  return actor.role === 'ADMINISTRATOR' || session.userId === actor.userId;
}

export function canManageUsers(actor: AuthenticatedActor): boolean {
  return actor.role === 'ADMINISTRATOR';
}

export function canViewAuditLogs(actor: AuthenticatedActor): boolean {
  return actor.role === 'ADMINISTRATOR';
}
