import { normalizeCodexError } from './error-normalizer.js';
import { StdioJsonRpcTransport } from './transport.js';
import type {
  CodexAdapter,
  CodexAuthContext,
  CodexModelInfo,
  CodexStreamEvent,
  CodexUsageInfo,
  CodexRateLimits,
} from './types.js';

interface ActiveSession {
  transport: StdioJsonRpcTransport;
  initialized: boolean;
  planType?: string;
}

export class AppServerCodexAdapter implements CodexAdapter {
  public readonly mode = 'app-server' as const;
  private sessions = new Map<string, ActiveSession>();

  constructor(
    private readonly binPath: string,
    private readonly requestTimeoutMs = 120000,
  ) {}

  private async getOrCreateSession(auth: CodexAuthContext): Promise<ActiveSession> {
    const existing = this.sessions.get(auth.accountId);
    if (existing && existing.initialized) {
      return existing;
    }

    const transport = new StdioJsonRpcTransport(
      this.binPath,
      auth.workspacePath,
      auth.accessToken,
      this.requestTimeoutMs,
      auth.codexHome,
    );

    transport.setServerRequestHandler(async (method) => {
      if (method === 'account/chatgptAuthTokens/refresh' && auth.onRefreshToken) {
        const accessToken = await auth.onRefreshToken();
        return { accessToken };
      }
      if (method === 'commandExecution/requestApproval' || method === 'fileChange/requestApproval') {
        // Explicit safety guardrail: deny interactive host-level approvals by default in headless gateway
        return { decision: 'decline' };
      }
      throw new Error(`Unsupported server request: ${method}`);
    });

    transport.on('exit', () => {
      this.sessions.delete(auth.accountId);
    });

    transport.start();
    const initResult = await transport.request<{ planType?: string }>('initialize', {
      clientInfo: { name: 'nexus-codex-gateway', version: '1.0.0' },
      capabilities: { experimentalApi: false },
    });
    transport.notify('initialized', {});

    if (auth.codexHome) {
      const current = await transport.request<{ account?: { type?: string; planType?: string } }>('account/read', {});
      if (current.account?.type !== 'chatgpt') {
        await transport.close();
        throw new Error('ChatGPT session expired. Reconnect this account from Accounts.');
      }
      initResult.planType = current.account.planType?.toUpperCase();
    }

    const session: ActiveSession = {
      transport,
      initialized: true,
      planType: initResult?.planType,
    };
    this.sessions.set(auth.accountId, session);
    return session;
  }

  async initializeSession(auth: CodexAuthContext): Promise<{ connected: boolean; planType?: string }> {
    try {
      const session = await this.getOrCreateSession(auth);
      return { connected: true, planType: session.planType };
    } catch (err) {
      throw normalizeCodexError(err);
    }
  }

  async listModels(auth: CodexAuthContext, includeHidden = false): Promise<CodexModelInfo[]> {
    try {
      const session = await this.getOrCreateSession(auth);
      const res = await session.transport.request<{ data?: Array<Record<string, unknown>> }>('model/list', {
        includeHidden,
      });
      const items = Array.isArray(res?.data) ? res.data : [];
      return items.map((m) => ({
        id: String(m.id ?? m.model ?? ''),
        displayName: String(m.displayName ?? m.id ?? 'Unknown Model'),
        isHidden: Boolean(m.hidden ?? false),
        capabilities: { ...((m.capabilities as Record<string, unknown>) ?? {}), reasoningEfforts: m.supportedReasoningEfforts ?? [], defaultReasoningEffort: m.defaultReasoningEffort ?? null },
      }));
    } catch (err) {
      throw normalizeCodexError(err);
    }
  }

  async startThread(
    auth: CodexAuthContext,
    params: { title?: string; modelId?: string },
  ): Promise<{ threadId: string }> {
    try {
      const session = await this.getOrCreateSession(auth);
      const res = await session.transport.request<{ thread?: { id: string }; threadId?: string }>(
        'thread/start',
        {
          cwd: auth.workspacePath,
          ...(params.modelId ? { model: params.modelId } : {}),
        },
      );
      const threadId = res?.thread?.id ?? res?.threadId;
      if (!threadId) throw new Error('Codex app-server did not return a threadId.');
      return { threadId };
    } catch (err) {
      throw normalizeCodexError(err);
    }
  }

  async resumeThread(auth: CodexAuthContext, threadId: string): Promise<{ threadId: string }> {
    try {
      const session = await this.getOrCreateSession(auth);
      await session.transport.request('thread/resume', { threadId });
      return { threadId };
    } catch (err) {
      throw normalizeCodexError(err);
    }
  }

  async runTurn(
    auth: CodexAuthContext,
    params: { threadId: string; prompt: string; modelId: string; turnId?: string },
    onEvent: (event: CodexStreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<{ turnId: string; fullText: string; status: 'completed' | 'interrupted' }> {
    try {
      const session = await this.getOrCreateSession(auth);
      let fullText = '';
      let activeTurnId = params.turnId ?? '';

      return await new Promise((resolve, reject) => {
        const cleanup = () => {
          session.transport.off('notification', onNotification);
          signal?.removeEventListener('abort', onAbort);
        };

        const onAbort = () => {
          if (activeTurnId) {
            void this.interruptTurn(auth, { threadId: params.threadId, turnId: activeTurnId }).catch(() => {});
          }
          cleanup();
          resolve({ turnId: activeTurnId || 'interrupted', fullText, status: 'interrupted' });
        };

        const onNotification = (notif: { method: string; params: Record<string, unknown> }) => {
          if (notif.method === 'item/agentMessage/delta' || notif.method === 'item/delta') {
            const delta = String(notif.params.delta ?? notif.params.text ?? '');
            if (delta) {
              fullText += delta;
              onEvent({ type: 'item.delta', turnId: activeTurnId, delta });
            }
          } else if (notif.method === 'item/completed') {
            onEvent({
              type: 'item.completed',
              turnId: activeTurnId,
              itemId: typeof notif.params.itemId === 'string' ? notif.params.itemId : undefined,
            });
          } else if (notif.method === 'account/rateLimits/updated') {
            onEvent({
              type: 'rate_limit',
              reason: 'Provider rate limit updated.',
              resetAt: typeof notif.params.resetAt === 'string' ? new Date(notif.params.resetAt) : undefined,
            });
          } else if (notif.method === 'turn/completed') {
            const turn = (notif.params.turn as Record<string, unknown>) ?? notif.params;
            const status = turn.status === 'interrupted' ? 'interrupted' : 'completed';
            onEvent({ type: 'turn.completed', turnId: activeTurnId, status });
            cleanup();
            resolve({ turnId: activeTurnId, fullText, status });
          }
        };

        if (signal?.aborted) {
          onAbort();
          return;
        }

        signal?.addEventListener('abort', onAbort, { once: true });
        session.transport.on('notification', onNotification);

        session.transport
          .request<{ turn?: { id: string }; turnId?: string }>('turn/start', {
            threadId: params.threadId,
            model: params.modelId,
            input: [{ type: 'text', text: params.prompt }],
          })
          .then((res) => {
            activeTurnId = res?.turn?.id ?? res?.turnId ?? activeTurnId;
            onEvent({ type: 'turn.started', turnId: activeTurnId });
          })
          .catch((err) => {
            cleanup();
            reject(normalizeCodexError(err));
          });
      });
    } catch (err) {
      throw normalizeCodexError(err);
    }
  }

  async interruptTurn(auth: CodexAuthContext, params: { threadId: string; turnId: string }): Promise<void> {
    try {
      const session = await this.getOrCreateSession(auth);
      await session.transport.request('turn/interrupt', {
        threadId: params.threadId,
        turnId: params.turnId,
      });
    } catch (err) {
      throw normalizeCodexError(err);
    }
  }

  async readUsage(auth: CodexAuthContext): Promise<CodexUsageInfo> {
    try {
      const session = await this.getOrCreateSession(auth);
      const res = await session.transport.request<Record<string, unknown>>('account/usage/read', {});
      return {
        available: true,
        requestsCount: typeof res?.requestsCount === 'number' ? res.requestsCount : undefined,
        inputTokens: typeof res?.inputTokens === 'number' ? res.inputTokens : undefined,
        outputTokens: typeof res?.outputTokens === 'number' ? res.outputTokens : undefined,
        quotaPercentUsed: typeof res?.quotaPercentUsed === 'number' ? res.quotaPercentUsed : undefined,
        note: 'Retrieved from Codex App Server account/usage/read.',
      };
    } catch {
      return {
        available: false,
        note: 'UNAVAILABLE: Provider usage details are not exposed for this token or preview tier.',
      };
    }
  }

  async readRateLimits(auth: CodexAuthContext): Promise<CodexRateLimits> {
    const session = await this.getOrCreateSession(auth);
    const result = await session.transport.request<{ rateLimits?: Record<string, unknown>; rateLimitsByLimitId?: Record<string, Record<string, unknown>> }>('account/rateLimits/read', {});
    const snapshots = result.rateLimitsByLimitId ? Object.entries(result.rateLimitsByLimitId) : [['default', result.rateLimits ?? {}] as const];
    const windows: CodexRateLimits['windows'] = [];
    for (const [limitId, snapshot] of snapshots) {
      for (const name of ['primary', 'secondary']) {
        const window = snapshot[name] as Record<string, unknown> | null;
        if (window && typeof window.usedPercent === 'number') windows.push({
          name: `${limitId}:${name}`, usedPercent: Math.max(0, Math.min(100, window.usedPercent)),
          resetsAt: typeof window.resetsAt === 'number' && Number.isFinite(window.resetsAt) && window.resetsAt > 0 ? new Date(window.resetsAt * 1000).toISOString() : null,
          windowMinutes: typeof window.windowDurationMins === 'number' ? window.windowDurationMins : null,
        });
      }
    }
    const credits = result.rateLimits?.credits as { hasCredits?: boolean } | undefined;
    return { available: windows.length > 0, windows, ...(typeof credits?.hasCredits === 'boolean' ? { hasCredits: credits.hasCredits } : {}), note: windows.length ? 'Reported by Codex App Server.' : 'Provider did not expose quota windows.' };
  }

  async shutdown(accountId?: string): Promise<void> {
    if (accountId) {
      const session = this.sessions.get(accountId);
      if (session) {
        await session.transport.close();
        this.sessions.delete(accountId);
      }
      return;
    }
    await Promise.all([...this.sessions.values()].map((s) => s.transport.close()));
    this.sessions.clear();
  }
}
