export const UserRole = {
  OWNER: 'OWNER',
  ADMIN: 'ADMIN',
  MEMBER: 'MEMBER',
  VIEWER: 'VIEWER',
} as const;
export type UserRole = (typeof UserRole)[keyof typeof UserRole];

export const AccountStatus = {
  CONNECTED: 'CONNECTED',
  AVAILABLE: 'AVAILABLE',
  RATE_LIMITED: 'RATE_LIMITED',
  REAUTH_REQUIRED: 'REAUTH_REQUIRED',
  DISCONNECTED: 'DISCONNECTED',
  ERROR: 'ERROR',
  DISABLED: 'DISABLED',
  UNKNOWN: 'UNKNOWN',
} as const;
export type AccountStatus = (typeof AccountStatus)[keyof typeof AccountStatus];

export const SubscriptionPlan = {
  PLUS: 'PLUS',
  PRO: 'PRO',
  FREE: 'FREE',
  TEAM: 'TEAM',
  ENTERPRISE: 'ENTERPRISE',
  UNKNOWN: 'UNKNOWN',
} as const;
export type SubscriptionPlan = (typeof SubscriptionPlan)[keyof typeof SubscriptionPlan];

export const JobStatus = {
  QUEUED: 'QUEUED',
  ACTIVE: 'ACTIVE',
  PAUSED_RATE_LIMIT: 'PAUSED_RATE_LIMIT',
  COMPLETED: 'COMPLETED',
  FAILED: 'FAILED',
  CANCELLED: 'CANCELLED',
} as const;
export type JobStatus = (typeof JobStatus)[keyof typeof JobStatus];

export const TurnStatus = {
  PENDING: 'PENDING',
  STREAMING: 'STREAMING',
  COMPLETED: 'COMPLETED',
  INTERRUPTED: 'INTERRUPTED',
  FAILED: 'FAILED',
} as const;
export type TurnStatus = (typeof TurnStatus)[keyof typeof TurnStatus];
