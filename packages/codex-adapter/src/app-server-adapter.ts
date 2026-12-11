import type { AppConfig } from "@nexus/config";
import { GatewayError, ErrorCode } from "@nexus/shared";
import { normalizeCodexError } from "./error-normalizer.js";
import { StdioJsonRpcTransport } from "./transport.js";
import type {
  CodexAdapter,
  CodexAuthContext,
  CodexModelInfo,
  CodexStreamEvent,
  CodexUsageInfo,
  CodexRateLimits,
} from "./types.js";
interface ActiveSession {
  transport: StdioJsonRpcTransport;
  planType?: string;
  usedAt: number;
  threads: Set<string>;
}
type PoolConfig = Pick<
  AppConfig,
  | "CODEX_MAX_PROCESSES"
  | "CODEX_MAX_CONCURRENT_PER_ACCOUNT"
  | "CODEX_PROCESS_IDLE_MS"
  | "CODEX_MODEL_CACHE_MS"
  | "CODEX_TURN_TIMEOUT_MS"
  | "UPSTREAM_FIRST_BYTE_TIMEOUT_MS"
  | "UPSTREAM_IDLE_TIMEOUT_MS"
>;
export class AppServerCodexAdapter implements CodexAdapter {
  readonly mode = "app-server" as const;
  private sessions = new Map<string, ActiveSession>();
  private starting = new Map<string, Promise<ActiveSession>>();
  private active = new Map<string, number>();
  private metadataActive = new Map<string, number>();
  private models = new Map<
    string,
    { expires: number; value: CodexModelInfo[] }
  >();
  private modelLoads = new Map<string, Promise<CodexModelInfo[]>>();
  private closing = false;
  private timer: ReturnType<typeof setInterval>;
  private options: PoolConfig;
  constructor(
    private readonly binPath: string,
    private readonly requestTimeoutMs = 30000,
    options: Partial<PoolConfig> = {},
  ) {
    this.options = {
      CODEX_MAX_PROCESSES: 4,
      CODEX_MAX_CONCURRENT_PER_ACCOUNT: 2,
      CODEX_PROCESS_IDLE_MS: 300000,
      CODEX_MODEL_CACHE_MS: 300000,
      CODEX_TURN_TIMEOUT_MS: 3600000,
      UPSTREAM_FIRST_BYTE_TIMEOUT_MS: 120000,
      UPSTREAM_IDLE_TIMEOUT_MS: 180000,
      ...options,
    };
    this.timer = setInterval(() => {
      const now = Date.now();
      for (const [id, session] of this.sessions)
        if (
          !(this.active.get(id) ?? 0) && !(this.metadataActive.get(id) ?? 0) &&
          now - session.usedAt > this.options.CODEX_PROCESS_IDLE_MS
        ) {
          this.sessions.delete(id);
          void session.transport.close();
        }
      for (const [id, cached] of this.models)
        if (cached.expires < now) this.models.delete(id);
    }, 30000);
    this.timer.unref();
  }
  private getOrCreateSession(auth: CodexAuthContext): Promise<ActiveSession> {
    if (this.closing)
      return Promise.reject(new GatewayError({ code: ErrorCode.CODEX_UNAVAILABLE, statusCode: 503, message: "Codex adapter is shutting down." }));
    const existing = this.sessions.get(auth.accountId);
    if (existing) {
      existing.usedAt = Date.now();
      return Promise.resolve(existing);
    }
    const pending = this.starting.get(auth.accountId);
    if (pending) return pending;
    let retired: ActiveSession | undefined;
    if (
      this.sessions.size + this.starting.size >=
      this.options.CODEX_MAX_PROCESSES
    ) {
      const idle = [...this.sessions]
        .filter(([id]) => !(this.active.get(id) ?? 0) && !(this.metadataActive.get(id) ?? 0))
        .sort((a, b) => a[1].usedAt - b[1].usedAt)[0];
      if (!idle)
        return Promise.reject(
          new GatewayError({ code: ErrorCode.CODEX_UNAVAILABLE, statusCode: 503, details: { source: "gateway_capacity" }, message: "Codex process capacity reached. Try again when an active turn completes." }),
        );
      this.sessions.delete(idle[0]);
      retired = idle[1];
    }
    const operation = (async () => {
      if (retired) await retired.transport.close();
      const transport = new StdioJsonRpcTransport(
        this.binPath,
        auth.workspacePath,
        auth.accessToken,
        Math.min(this.requestTimeoutMs, 30000),
        auth.codexHome,
      );
      transport.setServerRequestHandler(async (method) => {
        if (
          method === "account/chatgptAuthTokens/refresh" &&
          auth.onRefreshToken
        )
          return { accessToken: await auth.onRefreshToken() };
        if (method === "item/permissions/requestApproval")
          return { permissions: {}, scope: "turn" };
        if (method.endsWith("/requestApproval")) return { decision: "decline" };
        throw new Error("Unsupported headless server request.");
      });
      const discard = () => {
        if (this.sessions.get(auth.accountId)?.transport === transport)
          this.sessions.delete(auth.accountId);
      };
      transport.on("exit", discard);
      transport.on("error", discard);
      try {
        await transport.start();
        await transport.request("initialize", {
          clientInfo: { name: "nexus-codex-gateway", version: "1.0.0" },
          capabilities: { experimentalApi: true },
        });
        transport.notify("initialized", {});
        const current = auth.codexHome
          ? await transport.request<{
              account?: { type?: string; planType?: string };
            }>("account/read", {})
          : null;
        if (auth.codexHome && current?.account?.type !== "chatgpt")
          throw new Error("ChatGPT session expired. Reconnect this account.");
        const session: ActiveSession = {
          transport,
          usedAt: Date.now(),
          threads: new Set(),
          planType: current?.account?.planType?.toUpperCase(),
        };
        if (this.closing) throw new GatewayError({ code: ErrorCode.CODEX_UNAVAILABLE, statusCode: 503, message: "Codex adapter is shutting down." });
        this.sessions.set(auth.accountId, session);
        return session;
      } catch (error) {
        await transport.close();
        throw normalizeCodexError(error);
      }
    })();
    this.starting.set(auth.accountId, operation);
    void operation
      .finally(() => {
        this.starting.delete(auth.accountId);
      })
      .catch(() => {});
    return operation;
  }
  async acquireTransport(
    auth: CodexAuthContext,
  ): Promise<{ transport: StdioJsonRpcTransport; release: () => void }> {
    const count = this.active.get(auth.accountId) ?? 0;
    if (count >= this.options.CODEX_MAX_CONCURRENT_PER_ACCOUNT)
      throw new GatewayError({ code: ErrorCode.CODEX_UNAVAILABLE, statusCode: 503, details: { source: "gateway_capacity" }, message: "Codex account concurrency capacity reached." });
    this.active.set(auth.accountId, count + 1);
    const release = () => {
      const current = (this.active.get(auth.accountId) ?? 1) - 1;
      if (current > 0) this.active.set(auth.accountId, current);
      else this.active.delete(auth.accountId);
      const session = this.sessions.get(auth.accountId);
      if (session) session.usedAt = Date.now();
    };
    try {
      const session = await this.getOrCreateSession(auth);
      let released = false;
      return {
        transport: session.transport,
        release: () => {
          if (!released) {
            released = true;
            release();
          }
        },
      };
    } catch (error) {
      release();
      throw normalizeCodexError(error);
    }
  }
  private async acquireMetadataTransport(auth: CodexAuthContext) {
    // Read-only account RPCs can share a process with active turns without
    // consuming a turn slot. Retain a separate hold so eviction cannot close it.
    this.metadataActive.set(auth.accountId, (this.metadataActive.get(auth.accountId) ?? 0) + 1);
    const release = () => {
      const count = (this.metadataActive.get(auth.accountId) ?? 1) - 1;
      if (count) this.metadataActive.set(auth.accountId, count); else this.metadataActive.delete(auth.accountId);
      const session = this.sessions.get(auth.accountId); if (session) session.usedAt = Date.now();
    };
    try { return { transport: (await this.getOrCreateSession(auth)).transport, release }; }
    catch (error) { release(); throw normalizeCodexError(error); }
  }
  async initializeSession(
    auth: CodexAuthContext,
  ): Promise<{ connected: boolean; planType?: string }> {
    const lease = await this.acquireTransport(auth);
    try {
      return {
        connected: true,
        planType: this.sessions.get(auth.accountId)?.planType,
      };
    } finally {
      lease.release();
    }
  }
  async listModels(
    auth: CodexAuthContext,
    includeHidden = false,
  ): Promise<CodexModelInfo[]> {
    const key = auth.accountId + ":" + includeHidden,
      cached = this.models.get(key);
    if (cached && cached.expires > Date.now()) return cached.value;
    const existing = this.modelLoads.get(key);
    if (existing) return existing;
    const load = (async () => {
      const lease = await this.acquireTransport(auth);
      try {
        const items: Array<Record<string, unknown>> = [];
        let cursor: string | undefined;
        do {
          const result = await lease.transport.request<{
            data?: Array<Record<string, unknown>>;
            nextCursor?: string | null;
          }>("model/list", { includeHidden, ...(cursor ? { cursor } : {}) });
          items.push(...(result.data ?? []));
          if (result.nextCursor === cursor && cursor)
            throw new Error("Model catalog returned a repeated cursor.");
          cursor = result.nextCursor ?? undefined;
          if (items.length > 10000)
            throw new Error(
              "Provider model catalog exceeds the configured safe discovery size.",
            );
        } while (cursor);
        const value = items.map((model) => ({
          id: String(model.id ?? model.model ?? ""),
          displayName: String(model.displayName ?? model.id ?? "Unknown Model"),
          isHidden: Boolean(model.hidden ?? false),
          capabilities: {
            ...((model.capabilities as Record<string, unknown>) ?? {}),
            reasoningEfforts: model.supportedReasoningEfforts ?? [],
            defaultReasoningEffort: model.defaultReasoningEffort ?? null,
          },
        }));
        this.models.set(key, {
          expires: Date.now() + this.options.CODEX_MODEL_CACHE_MS,
          value,
        });
        return value;
      } finally {
        lease.release();
      }
    })();
    this.modelLoads.set(key, load);
    void load.finally(() => this.modelLoads.delete(key)).catch(() => {});
    return load;
  }
  private rememberThread(accountId: string, threadId: string): void {
    const session = this.sessions.get(accountId);
    if (!session) return;
    session.threads.delete(threadId);
    session.threads.add(threadId);
    if (session.threads.size > 32) {
      const oldest = [...session.threads].find(
        (id) => id !== threadId && !session.transport.hasActiveThread(id),
      );
      if (oldest) {
        session.threads.delete(oldest);
        void session.transport
          .request("thread/unsubscribe", { threadId: oldest }, 5000)
          .catch(() => {});
      }
    }
  }
  async startThread(
    auth: CodexAuthContext,
    params: { title?: string; modelId?: string },
  ): Promise<{ threadId: string }> {
    const lease = await this.acquireTransport(auth);
    try {
      const result = await lease.transport.request<{
        thread?: { id: string };
        threadId?: string;
      }>("thread/start", {
        cwd: auth.workspacePath,
        ...(params.modelId ? { model: params.modelId } : {}),
      });
      const threadId = result.thread?.id ?? result.threadId;
      if (!threadId) throw new Error("Codex did not return a thread id.");
      this.rememberThread(auth.accountId, threadId);
      return { threadId };
    } finally {
      lease.release();
    }
  }
  async resumeThread(
    auth: CodexAuthContext,
    threadId: string,
  ): Promise<{ threadId: string }> {
    const lease = await this.acquireTransport(auth);
    try {
      await lease.transport.request("thread/resume", { threadId });
      this.rememberThread(auth.accountId, threadId);
      return { threadId };
    } finally {
      lease.release();
    }
  }
  async runTurn(
    auth: CodexAuthContext,
    params: {
      threadId: string;
      prompt: string;
      modelId: string;
      turnId?: string;
    },
    onEvent: (event: CodexStreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<{
    turnId: string;
    fullText: string;
    status: "completed" | "interrupted";
  }> {
    const lease = await this.acquireTransport(auth);
    let detach = () => {};
    let startRequest: Promise<void> | undefined;
    let interruption: Promise<unknown> | undefined;
    let stopping = false;
    let ownsThread = false;
    try {
      if (!this.sessions.get(auth.accountId)?.threads.has(params.threadId)) {
        await lease.transport.request("thread/resume", {
          threadId: params.threadId,
        });
        this.rememberThread(auth.accountId, params.threadId);
      }
      return await new Promise((resolve, reject) => {
        let text = "",
          turnId = "",
          settled = false;
        const total = setTimeout(
          () => fail(new Error("Codex turn maximum lifetime reached.")),
          this.options.CODEX_TURN_TIMEOUT_MS,
        );
        total.unref();
        let idle = setTimeout(
          () => fail(new Error("Codex first response timed out.")),
          this.options.UPSTREAM_FIRST_BYTE_TIMEOUT_MS,
        );
        idle.unref();
        const cleanup = () => {
          clearTimeout(total);
          clearTimeout(idle);
          signal?.removeEventListener("abort", abort);
        };
        const interrupt = () => {
          if (turnId && !interruption)
            interruption = lease.transport
              .request(
                "turn/interrupt",
                { threadId: params.threadId, turnId },
                5000,
              )
              .catch(() => {});
        };
        const fail = (error: Error) => {
          if (settled) return;
          settled = true;
          stopping = true;
          interrupt();
          cleanup();
          reject(normalizeCodexError(error));
        };
        const abort = () => {
          if (settled) return;
          settled = true;
          stopping = true;
          interrupt();
          cleanup();
          resolve({
            turnId: turnId || "interrupted",
            fullText: text,
            status: "interrupted",
          });
        };
        try {
          detach = lease.transport.subscribeThread(params.threadId, (event) => {
            if (settled) return;
            clearTimeout(idle);
            idle = setTimeout(
              () => fail(new Error("Codex stream idle timeout.")),
              this.options.UPSTREAM_IDLE_TIMEOUT_MS,
            );
            idle.unref();
            if (event.method === "transport/closed") {
              fail(new Error("Codex app-server disconnected."));
              return;
            }
            if (
              event.method === "item/agentMessage/delta" ||
              event.method === "item/delta"
            ) {
              const delta = String(
                event.params.delta ?? event.params.text ?? "",
              );
              text += delta;
              onEvent({ type: "item.delta", turnId, delta });
            } else if (event.method === "item/completed")
              onEvent({ type: "item.completed", turnId });
            else if (event.method === "turn/completed") {
              const turn =
                (event.params.turn as Record<string, unknown>) ?? event.params;
              if (turn.status === "failed") {
                fail(
                  new Error(
                    String(
                      (turn.error as Record<string, unknown>)?.message ??
                        "Codex turn failed.",
                    ),
                  ),
                );
                return;
              }
              if (settled) return;
              const status =
                turn.status === "interrupted" ? "interrupted" : "completed";
              onEvent({ type: "turn.completed", turnId, status });
              settled = true;
              cleanup();
              resolve({ turnId, fullText: text, status });
            }
          });
          ownsThread = true;
        } catch (error) {
          fail(error instanceof Error ? error : new Error("Thread is busy."));
          return;
        }
        if (signal?.aborted) {
          abort();
          return;
        }
        signal?.addEventListener("abort", abort, { once: true });
        startRequest = lease.transport
          .request<{
            turn?: { id: string };
            turnId?: string;
          }>("turn/start", {
            threadId: params.threadId,
            model: params.modelId,
            input: [{ type: "text", text: params.prompt }],
          })
          .then((result) => {
            turnId = result.turn?.id ?? result.turnId ?? "";
            if (settled) {
              interrupt();
              return;
            }
            onEvent({ type: "turn.started", turnId });
          }, fail);
      });
    } finally {
      // Retain the thread lease until a cancelled start/interrupt has settled.
      // A later turn cannot consume notifications from unfinished cancelled work.
      if (stopping && ownsThread) {
        await startRequest?.catch(() => {});
        await interruption;
        await lease.transport
          .request("thread/unsubscribe", { threadId: params.threadId }, 5000)
          .catch(() => {});
        this.sessions.get(auth.accountId)?.threads.delete(params.threadId);
      }
      detach();
      lease.release();
    }
  }
  async interruptTurn(
    auth: CodexAuthContext,
    params: { threadId: string; turnId: string },
  ): Promise<void> {
    const session = this.sessions.get(auth.accountId);
    if (session)
      await session.transport.request("turn/interrupt", params, 5000);
  }
  async readUsage(auth: CodexAuthContext): Promise<CodexUsageInfo> {
    const lease = await this.acquireMetadataTransport(auth);
    try {
      const value = await lease.transport.request<Record<string, unknown>>(
        "account/usage/read",
        {},
      );
      return {
        available: true,
        requestsCount:
          typeof value.requestsCount === "number"
            ? value.requestsCount
            : undefined,
        inputTokens:
          typeof value.inputTokens === "number" ? value.inputTokens : undefined,
        outputTokens:
          typeof value.outputTokens === "number"
            ? value.outputTokens
            : undefined,
        quotaPercentUsed:
          typeof value.quotaPercentUsed === "number"
            ? value.quotaPercentUsed
            : undefined,
        note: "Reported by Codex App Server.",
      };
    } catch {
      return { available: false, note: "Provider usage is unavailable." };
    } finally {
      lease.release();
    }
  }
  async readRateLimits(auth: CodexAuthContext): Promise<CodexRateLimits> {
    const lease = await this.acquireMetadataTransport(auth);
    try {
      const result = await lease.transport.request<{
        rateLimitResetCredits?: { availableCount: number; credits: Array<{ id: string; resetType: string; status: string; expiresAt: number | null; title: string | null }> | null } | null;
        rateLimits?: Record<string, unknown>;
        rateLimitsByLimitId?: Record<string, Record<string, unknown>>;
      }>("account/rateLimits/read", {});
      const snapshots = result.rateLimitsByLimitId && Object.keys(result.rateLimitsByLimitId).length
        ? Object.entries(result.rateLimitsByLimitId)
        : [["default", result.rateLimits ?? {}] as const];
      const windows: CodexRateLimits["windows"] = [];
      for (const [limitId, snapshot] of snapshots)
        for (const name of ["primary", "secondary"]) {
          const window = snapshot[name] as Record<string, unknown> | null;
          if (window && typeof window.usedPercent === "number" && Number.isFinite(window.usedPercent))
            windows.push({
              name: `${limitId}:${name}`,
              usedPercent: Math.max(0, Math.min(100, window.usedPercent)),
              resetsAt:
                typeof window.resetsAt === "number" && window.resetsAt > 0
                  ? new Date(window.resetsAt * 1000).toISOString()
                  : null,
              windowMinutes:
                typeof window.windowDurationMins === "number"
                  ? window.windowDurationMins
                  : null,
            });
        }
      return {
        ...(result.rateLimitResetCredits ? { resetCredits: result.rateLimitResetCredits } : {}),
        available: windows.length > 0,
        windows,
        note: windows.length
          ? "Reported by Codex App Server."
          : "Provider did not expose quota windows.",
      };
    } finally {
      lease.release();
    }
  }
  async consumeResetCredit(auth: CodexAuthContext, params: { idempotencyKey: string; creditId?: string }): Promise<{ outcome: string }> {
    const lease = await this.acquireTransport(auth);
    try { return await lease.transport.request('account/rateLimitResetCredit/consume', params); }
    finally { lease.release(); }
  }
  async shutdown(accountId?: string): Promise<void> {
    if (accountId) {
      await this.starting.get(accountId)?.catch(() => {});
      const session = this.sessions.get(accountId);
      this.sessions.delete(accountId);
      this.models.delete(accountId + ":true");
      this.models.delete(accountId + ":false");
      await session?.transport.close();
      return;
    }
    this.closing = true;
    clearInterval(this.timer);
    await Promise.allSettled(this.starting.values());
    await Promise.allSettled(
      [...this.sessions.values()].map((session) => session.transport.close()),
    );
    this.sessions.clear();
    this.models.clear();
  }
}
