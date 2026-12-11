import type { CodexAdapter, CodexAuthContext } from '@nexus/codex-adapter';
import { normalizeCodexError } from '@nexus/codex-adapter';
import type { AppConfig } from '@nexus/config';
import { prisma, type CodexAccount } from '@nexus/database';
import { ErrorCode, GatewayError } from '@nexus/shared';
import { getAuthorizedCodexContext, markAccountRateLimited } from './account-service.js';
import { refreshAccountQuota } from './account-health.js';
import type { InferenceInput, ResponseRunner, InferenceResult, ReasoningEvent } from './responses-bridge.js';
import { handoff } from './native/affinity.js';

export function isTransientFailure(error: unknown): boolean {
  if (error instanceof GatewayError && error.details?.source === 'gateway_capacity') return false;
  if (error instanceof GatewayError) return error.code !== ErrorCode.RATE_LIMITED && error.code !== ErrorCode.STREAM_INTERRUPTED && [500, 502, 503, 504].includes(error.statusCode);
  return error instanceof Error && /ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|socket hang up|timed? ?out|RPC.*(?:500|502|503|504)/i.test(error.message);
}

export function accountEligible(account: Pick<CodexAccount, 'disabled' | 'status' | 'cooldownUntil' | 'rateLimitResetAt' | 'quotaSnapshot'>, now = Date.now()): boolean {
  if (account.disabled || ['DISCONNECTED', 'DISABLED', 'REAUTH_REQUIRED', 'ERROR', 'UNKNOWN'].includes(account.status)) return false;
  if (account.cooldownUntil && account.cooldownUntil.getTime() > now) return false;
  if (account.status === 'RATE_LIMITED' && (!account.rateLimitResetAt || account.rateLimitResetAt.getTime() > now)) return false;
  const quota = account.quotaSnapshot as { windows?: Array<{ usedPercent?: number; resetsAt?: string | null }> } | null;
  return !quota?.windows?.some(window => (window.usedPercent ?? 0) >= 100 && (!window.resetsAt || new Date(window.resetsAt).getTime() > now));
}

export class InferenceRouter {
  private active = new Map<string, number>();
  constructor(private config: AppConfig, private adapter: CodexAdapter, private runner: ResponseRunner) {}

  async run(options: {
    ownerId: string; defaultAccountId: string; accountIds: string[]; automatic: boolean; pinnedAccountId?: string;
    input: InferenceInput; signal: AbortSignal;
    onAccountSelected?: (accountId: string) => Promise<void>;
    onText: (delta: string, accountId: string) => void;
    onReasoning?: (event: ReasoningEvent, accountId: string) => void;
  }): Promise<{ result: InferenceResult; accountId: string }> {
    const { input, signal } = options;
    const opaque = input.input.some(item => item.type === 'reasoning' && typeof item.encrypted_content === 'string');
    const automatic = options.automatic && !options.pinnedAccountId && !opaque;
    const fixedId = options.pinnedAccountId ?? options.defaultAccountId;
    const accounts = await prisma.codexAccount.findMany({ where: { ownerId: options.ownerId, id: { in: automatic ? options.accountIds : [fixedId] }, nativeProvider: { is: null } } });
    const candidates = automatic ? accounts.filter(account => accountEligible(account)).sort((a, b) =>
      (this.active.get(a.id) ?? 0) - (this.active.get(b.id) ?? 0) ||
      (a.lastSuccessAt?.getTime() ?? 0) - (b.lastSuccessAt?.getTime() ?? 0) ||
      Number(b.id === options.defaultAccountId) - Number(a.id === options.defaultAccountId) || a.id.localeCompare(b.id),
    ).slice(0, 3) : accounts;
    if (!candidates.length) {
      if (options.pinnedAccountId) throw new GatewayError({ code: ErrorCode.CODEX_UNAVAILABLE, statusCode: 503, message: `The original App Server account is unavailable. ${handoff}` });
      const exhausted = accounts.some(account => account.status === 'RATE_LIMITED');
      const resets = accounts.map(account => account.rateLimitResetAt).filter((date): date is Date => date !== null && date.getTime() > Date.now());
      throw new GatewayError({ code: exhausted ? ErrorCode.RATE_LIMITED : ErrorCode.CODEX_UNAVAILABLE, message: 'No eligible account is available. Check quota, cooldowns and connection status.', statusCode: exhausted ? 429 : 503, ...(resets.length ? { details: { resetAt: new Date(Math.min(...resets.map(date => date.getTime()))).toISOString() } } : {}) });
    }
    let lastFailure: unknown;
    for (const account of candidates) {
      if (signal.aborted) throw new GatewayError({ code: ErrorCode.STREAM_INTERRUPTED, message: 'Request cancelled.', statusCode: 408 });
      let emitted = false;
      let dispatched = false;
      this.active.set(account.id, (this.active.get(account.id) ?? 0) + 1);
      try {
        const auth: CodexAuthContext = await getAuthorizedCodexContext(account.id, options.ownerId, this.config);
        if (this.adapter.readRateLimits && (!account.quotaCheckedAt || Date.now() - account.quotaCheckedAt.getTime() > 60_000)) {
          const quota = await refreshAccountQuota(account.id, options.ownerId, this.config, this.adapter);
          const exhausted = quota.windows.some(window => window.usedPercent >= 100 && (!window.resetsAt || new Date(window.resetsAt).getTime() > Date.now()));
          if (exhausted) {
            if (automatic) continue; // preflight only: no model request was sent
            throw new GatewayError({ code: ErrorCode.RATE_LIMITED, message: 'The selected account has exhausted its provider quota. This conversation stays on its original account; wait for reset or start a separate conversation on an authorized eligible account.', statusCode: 429, retryable: false, details: { upstreamCode: 'usage_limit_reached' } });
          }
        }
        const models = await this.adapter.listModels(auth);
        if (!models.some(model => model.id === input.model && !model.isHidden)) {
          lastFailure = new GatewayError({ code: ErrorCode.UNSUPPORTED_MODEL, message: 'Model is not available on the selected accounts. Choose a model returned by /v1/models.', statusCode: 400 });
          if (automatic) continue;
          throw lastFailure;
        }
        await options.onAccountSelected?.(account.id);
        dispatched = true;
        const result = await this.runner(auth, input, delta => {
          emitted = true;
          options.onText(delta, account.id);
        }, signal, event => { emitted = true; options.onReasoning?.(event, account.id); });
        return { result, accountId: account.id };
      } catch (error) {
        let failure = error instanceof GatewayError ? error : normalizeCodexError(error);
        if (options.pinnedAccountId && [401, 403, 429, 503].includes(failure.statusCode) && failure.details?.source !== 'gateway_capacity' && !failure.message.includes('Checkpoint Handoff')) {
          failure = new GatewayError({ code: failure.code, statusCode: failure.statusCode, retryable: failure.retryable, details: failure.details, message: `${failure.message} ${handoff}` });
        }
        lastFailure = failure;
        if (failure.code === ErrorCode.RATE_LIMITED) {
          const reset = typeof failure.details?.resetAt === 'string' ? new Date(failure.details.resetAt) : undefined;
          await markAccountRateLimited(account.id, failure.message, reset && Number.isFinite(reset.getTime()) ? reset : undefined);
          throw failure; // never rotate identities in response to provider 429
        }
        if (failure.code === ErrorCode.EXPIRED_OAUTH_AUTH || failure.code === ErrorCode.REVOKED_AUTH) {
          await prisma.codexAccount.update({ where: { id: account.id }, data: { status: 'REAUTH_REQUIRED', lastErrorCode: failure.code, lastErrorMessage: failure.message } });
        }
        const transient = isTransientFailure(error) || isTransientFailure(failure);
        if (transient) await prisma.codexAccount.update({ where: { id: account.id }, data: { cooldownUntil: new Date(Date.now() + 30_000), lastErrorCode: failure.code, lastErrorMessage: failure.message } });
        // An upstream turn can execute before its first output; never replay a dispatched inference.
        if (dispatched || emitted || !automatic || !transient || signal.aborted) throw failure;
      } finally {
        const count = (this.active.get(account.id) ?? 1) - 1;
        if (count > 0) this.active.set(account.id, count); else this.active.delete(account.id);
      }
    }
    throw lastFailure ?? new GatewayError({ code: ErrorCode.RATE_LIMITED, message: 'All eligible accounts are currently unavailable or exhausted.', statusCode: 429 });
  }
}
