import { redactSecrets } from '@nexus/security';
import { ErrorCode, GatewayError, isPersistedReplayRejection, responseReplayUnavailable } from '@nexus/shared';

export function normalizeCodexError(err: unknown): GatewayError {
  if (err instanceof GatewayError) return err;

  const rawMessage = err instanceof Error ? err.message : String(err);
  const safeMessage = redactSecrets(rawMessage);
  const lower = safeMessage.toLowerCase();

  // App Server may wrap this in RPC/JSON, or send it as a plain error event.
  // It is a state-compatibility failure, not a transient unhealthy account.
  if (isPersistedReplayRejection(rawMessage) || /encrypted content[\s\S]*(could not be verified|item_id did not match)/i.test(rawMessage)) return responseReplayUnavailable('app-server');

  // Upstream error events often arrive as JSON inside the RPC error message.
  // Preserve their 4xx classification rather than cooling down healthy accounts.
  let upstream: { status?: number; error?: { message?: string; code?: string; type?: string } } | undefined;
  try { upstream = JSON.parse(rawMessage); } catch {}
  if (upstream && typeof upstream.status === 'number' && [400, 403, 404, 409, 413, 415, 422].includes(upstream.status)) {
    return new GatewayError({ code: upstream.status === 403 ? ErrorCode.PERMISSION_DENIED : ErrorCode.INVALID_REQUEST, statusCode: upstream.status, message: redactSecrets(upstream.error?.message ?? 'Upstream rejected the request.'), retryable: false, details: { source: 'upstream_request', ...(upstream.error?.code ? { upstreamCode: upstream.error.code } : {}) } });
  }
  if (/RPC\s+-(32600|32602):/i.test(rawMessage)) return new GatewayError({ code: ErrorCode.INVALID_REQUEST, statusCode: 400, message: safeMessage, retryable: false });
  if (/RPC\s+-32601:/i.test(rawMessage)) return new GatewayError({ code: ErrorCode.INVALID_REQUEST, statusCode: 501, message: 'The installed App Server does not support this RPC method.', retryable: false });

  if (/\b(?:workspace is out of credits|insufficient[_ ]quota|credits? (?:have been |are )?exhausted|out of credits)\b/i.test(rawMessage)) {
    return new GatewayError({ code: ErrorCode.RATE_LIMITED, statusCode: 429, retryable: false,
      message: 'The selected upstream workspace is out of credits. Ask its owner to refill credits. This conversation remains on its original account; no account switch or inference retry was performed.',
      suggestedAction: 'Refill the original workspace, or start a separate conversation with an authorized eligible account. Existing opaque reasoning cannot be moved between accounts.',
      details: { source: 'upstream_quota', upstreamCode: 'insufficient_quota' },
    });
  }

  if (lower.includes('rate limit') || lower.includes('429') || lower.includes('quota')) {
    return new GatewayError({
      code: ErrorCode.RATE_LIMITED,
      message: 'Provider rate limit reached for this ChatGPT account.',
      statusCode: 429,
      retryable: true,
      suggestedAction: 'Wait until the provider rate-limit window resets before resuming queued tasks.',
    });
  }

  if (lower.includes('unauthorized') || lower.includes('401') || lower.includes('token expired')) {
    return new GatewayError({
      code: ErrorCode.EXPIRED_OAUTH_AUTH,
      message: 'ChatGPT OAuth authorization expired or was rejected.',
      statusCode: 401,
      retryable: false,
      suggestedAction: 'Re-authenticate the ChatGPT account via Sign in with ChatGPT.',
    });
  }

  if (lower.includes('model') && (lower.includes('unsupported') || lower.includes('not found') || lower.includes('-32600'))) {
    return new GatewayError({
      code: ErrorCode.UNSUPPORTED_MODEL,
      message: 'The selected model is not supported for this subscription plan.',
      statusCode: 400,
      retryable: false,
      suggestedAction: 'Refresh available models and choose a supported model.',
    });
  }

  if (lower.includes('timeout') || lower.includes('timed out')) {
    return new GatewayError({
      code: ErrorCode.NETWORK_TIMEOUT,
      message: 'Codex App Server request timed out.',
      statusCode: 504,
      retryable: true,
      suggestedAction: 'Retry the request or increase CODEX_REQUEST_TIMEOUT_MS.',
    });
  }

  if (lower.includes('enoent') || lower.includes('spawn') || lower.includes('exited')) {
    return new GatewayError({
      code: ErrorCode.CODEX_UNAVAILABLE,
      message: 'Codex App Server process is unavailable.',
      statusCode: 503,
      retryable: true,
      suggestedAction: 'Verify @openai/codex is installed and reachable at CODEX_BIN_PATH.',
    });
  }

  return new GatewayError({
    code: ErrorCode.INTERNAL_ERROR,
    message: safeMessage || 'Unexpected Codex App Server error.',
    statusCode: 500,
    retryable: false,
    suggestedAction: 'Inspect gateway logs for the corresponding request ID.',
  });
}
