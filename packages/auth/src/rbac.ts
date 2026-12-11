import { ErrorCode, GatewayError, UserRole } from '@nexus/shared';

const ROLE_WEIGHT: Record<UserRole, number> = {
  VIEWER: 1,
  MEMBER: 2,
  ADMIN: 3,
  OWNER: 4,
};

export function hasMinimumRole(actual: UserRole, required: UserRole): boolean {
  return ROLE_WEIGHT[actual] >= ROLE_WEIGHT[required];
}

export function assertMinimumRole(actual: UserRole, required: UserRole): void {
  if (!hasMinimumRole(actual, required)) {
    throw new GatewayError({
      code: ErrorCode.PERMISSION_DENIED,
      message: `Insufficient permissions. Required role: ${required}.`,
      statusCode: 403,
      retryable: false,
      suggestedAction: 'Contact your workspace owner or administrator for elevated access.',
    });
  }
}

export function assertAccountOwnership(
  accountOwnerId: string,
  actorId: string,
  actorRole: UserRole,
  allowAdminRead = false,
): void {
  if (accountOwnerId === actorId) return;
  if (allowAdminRead && hasMinimumRole(actorRole, UserRole.ADMIN)) return;
  throw new GatewayError({
    code: ErrorCode.PERMISSION_DENIED,
    message: 'You do not have permission to access or operate on this account.',
    statusCode: 403,
    retryable: false,
    suggestedAction: 'Use an account you own or ask the account owner.',
  });
}
