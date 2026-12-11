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

// Match the explicit pre-generation replay rejection, never generic 400/transport failures.
export function isPersistedReplayRejection(message: string): boolean {
  return /persisted response contains[\s\S]*rustponses cannot replay/i.test(message);
}

export function responseReplayUnavailable(transport: 'native' | 'app-server'): GatewayError {
  return new GatewayError({
    code: ErrorCode.INVALID_REQUEST,
    statusCode: 400,
    retryable: false,
    message: `Upstream rejected persisted response replay (Rustponses cannot replay). ${transport === 'app-server'
      ? 'The App Server bridge already sent retained client history into a fresh thread; repeating it cannot recover missing upstream state.'
      : 'A complete, authorized and replayable retained chain is unavailable, recovery is disabled, or the single recovery attempt was rejected.'} No reasoning, encrypted content, compaction or tool results were removed. Resume through the original upstream service/account that owns this state, or restore a complete client checkpoint and start a new response chain on that same account. Do not resend only the latest message or repeat executed tools.`,
    suggestedAction: 'Restore the original upstream session or a complete client checkpoint; use a verified native Responses provider for opaque state.',
    details: { source: 'upstream_replay', transport, recovery: 'lossless_recovery_unavailable' },
  });
}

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
