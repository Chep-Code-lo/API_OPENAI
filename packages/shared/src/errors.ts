export const ErrorCode = {
  INVALID_OAUTH_AUTH: 'INVALID_OAUTH_AUTH',
  EXPIRED_OAUTH_AUTH: 'EXPIRED_OAUTH_AUTH',
  REVOKED_AUTH: 'REVOKED_AUTH',
  RATE_LIMITED: 'RATE_LIMITED',
  UNSUPPORTED_MODEL: 'UNSUPPORTED_MODEL',
  CODEX_UNAVAILABLE: 'CODEX_UNAVAILABLE',
  WORKER_CRASH: 'WORKER_CRASH',
  NETWORK_TIMEOUT: 'NETWORK_TIMEOUT',
  STREAM_INTERRUPTED: 'STREAM_INTERRUPTED',
  DATABASE_UNAVAILABLE: 'DATABASE_UNAVAILABLE',
  REDIS_UNAVAILABLE: 'REDIS_UNAVAILABLE',
  PERMISSION_DENIED: 'PERMISSION_DENIED',
  UNAUTHORIZED: 'UNAUTHORIZED',
  INVALID_REQUEST: 'INVALID_REQUEST',
  DUPLICATE_REQUEST: 'DUPLICATE_REQUEST',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  SIWC_NOT_CONFIGURED: 'SIWC_NOT_CONFIGURED',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const;
export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

export interface StructuredErrorPayload {
  code: ErrorCode;
  message: string;
  requestId: string;
  retryable: boolean;
  suggestedAction: string;
  details?: Record<string, unknown>;
}

export class GatewayError extends Error {
  public readonly code: ErrorCode;
  public readonly statusCode: number;
  public readonly retryable: boolean;
  public readonly suggestedAction: string;
  public readonly details?: Record<string, unknown>;

  constructor(params: {
    code: ErrorCode;
    message: string;
    statusCode?: number;
    retryable?: boolean;
    suggestedAction?: string;
    details?: Record<string, unknown>;
  }) {
    super(params.message);
    this.name = 'GatewayError';
    this.code = params.code;
    this.statusCode = params.statusCode ?? 500;
    this.retryable = params.retryable ?? false;
    this.suggestedAction = params.suggestedAction ?? 'Contact your administrator or retry later.';
    this.details = params.details;
  }

  toJSON(requestId: string): StructuredErrorPayload {
    return {
      code: this.code,
      message: this.message,
      requestId,
      retryable: this.retryable,
      suggestedAction: this.suggestedAction,
      ...(this.details ? { details: this.details } : {}),
    };
  }
}
