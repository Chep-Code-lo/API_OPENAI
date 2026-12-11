import type { StdioJsonRpcTransport } from "./transport.js";
export interface CodexModelInfo {
  id: string;
  displayName: string;
  isHidden: boolean;
  capabilities: Record<string, unknown>;
}

export interface CodexAuthContext {
  accountId: string;
  accessToken: string;
  workspacePath: string;
  codexHome?: string;
  onRefreshToken?: () => Promise<string>;
}

export interface CodexUsageInfo {
  available: boolean;
  requestsCount?: number;
  inputTokens?: number;
  outputTokens?: number;
  quotaPercentUsed?: number;
  resetAt?: Date;
  note: string;
}

export interface CodexRateLimits {
  available: boolean;
  windows: Array<{
    name: string;
    usedPercent: number;
    resetsAt: string | null;
    windowMinutes: number | null;
  }>;
  resetCredits?: { availableCount: number; credits: Array<{ id: string; resetType: string; status: string; expiresAt: number | null; title: string | null }> | null };
  hasCredits?: boolean;
  note: string;
}

export type CodexStreamEvent =
  | { type: "turn.started"; turnId: string }
  | { type: "item.delta"; turnId: string; delta: string; itemType?: string }
  | {
      type: "item.completed";
      turnId: string;
      itemId?: string;
      itemType?: string;
    }
  | {
      type: "turn.completed";
      turnId: string;
      status: "completed" | "interrupted";
    }
  | { type: "rate_limit"; resetAt?: Date; reason: string }
  | { type: "error"; code: string; message: string; retryable: boolean };

export interface CodexAdapter {
  readonly mode: "app-server" | "mock";
  initializeSession(
    auth: CodexAuthContext,
  ): Promise<{ connected: boolean; planType?: string }>;
  listModels(
    auth: CodexAuthContext,
    includeHidden?: boolean,
  ): Promise<CodexModelInfo[]>;
  startThread(
    auth: CodexAuthContext,
    params: { title?: string; modelId?: string },
  ): Promise<{ threadId: string }>;
  resumeThread(
    auth: CodexAuthContext,
    threadId: string,
  ): Promise<{ threadId: string }>;
  runTurn(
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
  }>;
  interruptTurn(
    auth: CodexAuthContext,
    params: { threadId: string; turnId: string },
  ): Promise<void>;
  readUsage(auth: CodexAuthContext): Promise<CodexUsageInfo>;
  consumeResetCredit?(auth: CodexAuthContext, params: { idempotencyKey: string; creditId?: string }): Promise<{ outcome: string }>;
  readRateLimits?(auth: CodexAuthContext): Promise<CodexRateLimits>;
  acquireTransport?(
    auth: CodexAuthContext,
  ): Promise<{ transport: StdioJsonRpcTransport; release: () => void }>;
  shutdown(accountId?: string): Promise<void>;
}
