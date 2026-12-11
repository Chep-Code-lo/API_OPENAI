import { randomUUID } from 'node:crypto';
import { ErrorCode, GatewayError } from '@nexus/shared';
import type {
  CodexAdapter,
  CodexAuthContext,
  CodexModelInfo,
  CodexStreamEvent,
  CodexUsageInfo,
} from './types.js';

export class MockCodexAdapter implements CodexAdapter {
  async readRateLimits() { return { available: false, windows: [], note: 'Quota is unavailable in mock mode.' }; }
  public readonly mode = 'mock' as const;
  private activeTurns = new Map<string, AbortController>();

  constructor() {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('SECURITY VIOLATION: MockCodexAdapter cannot be instantiated in production.');
    }
  }

  async initializeSession(_auth: CodexAuthContext): Promise<{ connected: boolean; planType?: string }> {
    return { connected: true, planType: 'PLUS' };
  }

  async listModels(_auth: CodexAuthContext, includeHidden = false): Promise<CodexModelInfo[]> {
    const models: CodexModelInfo[] = [
      {
        id: 'codex-mini-latest',
        displayName: 'Codex Mini (Mock Dev)',
        isHidden: false,
        capabilities: { streaming: true, tools: true },
      },
      {
        id: 'gpt-5-codex',
        displayName: 'GPT-5 Codex (Mock Dev)',
        isHidden: false,
        capabilities: { streaming: true, tools: true, reasoning: true },
      },
    ];
    if (includeHidden) {
      models.push({
        id: 'codex-internal-preview',
        displayName: 'Codex Preview (Hidden)',
        isHidden: true,
        capabilities: { streaming: true },
      });
    }
    return models;
  }

  async startThread(
    _auth: CodexAuthContext,
    _params: { title?: string; modelId?: string },
  ): Promise<{ threadId: string }> {
    return { threadId: `mock_thread_${randomUUID().slice(0, 8)}` };
  }

  async resumeThread(_auth: CodexAuthContext, threadId: string): Promise<{ threadId: string }> {
    return { threadId };
  }

  async runTurn(
    _auth: CodexAuthContext,
    params: { threadId: string; prompt: string; modelId: string; turnId?: string },
    onEvent: (event: CodexStreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<{ turnId: string; fullText: string; status: 'completed' | 'interrupted' }> {
    if (params.prompt.includes('__SIMULATE_RATE_LIMIT__')) {
      const resetAt = new Date(Date.now() + 60_000);
      onEvent({ type: 'rate_limit', reason: 'Simulated provider rate limit', resetAt });
      throw new GatewayError({
        code: ErrorCode.RATE_LIMITED,
        message: 'Simulated provider rate limit reached for this account.',
        statusCode: 429,
        retryable: true,
        suggestedAction: 'Wait until the simulated rate-limit window resets.',
        details: { resetAt: resetAt.toISOString() },
      });
    }

    const turnId = params.turnId ?? `mock_turn_${randomUUID().slice(0, 8)}`;
    const controller = new AbortController();
    this.activeTurns.set(turnId, controller);

    const onExternalAbort = () => controller.abort();
    signal?.addEventListener('abort', onExternalAbort, { once: true });

    onEvent({ type: 'turn.started', turnId });

    const reply = `[DEV MOCK ADAPTER — ${params.modelId}]\n\nReceived prompt in thread \`${params.threadId}\`:\n> ${params.prompt.slice(0, 120)}\n\n\`\`\`ts\nexport function nexusHealthCheck(): string {\n  return "ok";\n}\n\`\`\`\n`;
    const chunks = reply.match(/.{1,18}/gs) ?? [reply];
    let fullText = '';

    try {
      for (const chunk of chunks) {
        if (controller.signal.aborted) {
          onEvent({ type: 'turn.completed', turnId, status: 'interrupted' });
          return { turnId, fullText, status: 'interrupted' };
        }
        await new Promise((r) => setTimeout(r, 15));
        fullText += chunk;
        onEvent({ type: 'item.delta', turnId, delta: chunk });
      }
      onEvent({ type: 'item.completed', turnId });
      onEvent({ type: 'turn.completed', turnId, status: 'completed' });
      return { turnId, fullText, status: 'completed' };
    } finally {
      this.activeTurns.delete(turnId);
      signal?.removeEventListener('abort', onExternalAbort);
    }
  }

  async interruptTurn(_auth: CodexAuthContext, params: { threadId: string; turnId: string }): Promise<void> {
    const controller = this.activeTurns.get(params.turnId);
    if (controller) {
      controller.abort();
    }
  }

  async readUsage(_auth: CodexAuthContext): Promise<CodexUsageInfo> {
    return {
      available: false,
      note: 'UNAVAILABLE (DEV MOCK): Live provider quota is only reported by an authorized ChatGPT session.',
    };
  }

  async shutdown(): Promise<void> {
    for (const c of this.activeTurns.values()) {
      c.abort();
    }
    this.activeTurns.clear();
  }
}
