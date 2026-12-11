import { describe, expect, it } from 'vitest';
import {
  MockCodexAdapter,
  normalizeCodexError,
  type CodexStreamEvent,
} from '../../packages/codex-adapter/src/index.js';
import { CircuitBreaker } from '../../apps/api/src/services/circuit-breaker.js';
import { ErrorCode } from '../../packages/shared/src/index.js';

describe('Codex Adapter & Circuit Breaker', () => {
  const auth = {
    accountId: 'acc-1',
    accessToken: 'mock-token',
    workspacePath: './workspaces/test',
  };

  it('lists models and streams turn events in mock mode', async () => {
    const adapter = new MockCodexAdapter();
    const models = await adapter.listModels(auth);
    expect(models.length).toBeGreaterThan(0);

    const { threadId } = await adapter.startThread(auth, { title: 'Unit Test' });
    const events: CodexStreamEvent[] = [];
    const res = await adapter.runTurn(
      auth,
      { threadId, prompt: 'Write healthcheck', modelId: 'codex-mini-latest' },
      (e) => events.push(e),
    );

    expect(res.status).toBe('completed');
    expect(res.fullText).toContain('nexusHealthCheck');
    expect(events.some((e) => e.type === 'turn.started')).toBe(true);
    expect(events.some((e) => e.type === 'item.delta')).toBe(true);
    expect(events.some((e) => e.type === 'turn.completed')).toBe(true);
  });

  it('supports turn cancellation via AbortSignal', async () => {
    const adapter = new MockCodexAdapter();
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 30);

    const res = await adapter.runTurn(
      auth,
      { threadId: 't1', prompt: 'Long running task', modelId: 'codex-mini-latest' },
      () => {},
      controller.signal,
    );
    expect(res.status).toBe('interrupted');
  });

  it('handles simulated rate limit cleanly', async () => {
    const adapter = new MockCodexAdapter();
    await expect(
      adapter.runTurn(
        auth,
        { threadId: 't1', prompt: '__SIMULATE_RATE_LIMIT__', modelId: 'codex-mini-latest' },
        () => {},
      ),
    ).rejects.toMatchObject({ code: ErrorCode.RATE_LIMITED, statusCode: 429 });
  });

  it('normalizes provider errors without leaking secrets', () => {
    const err = normalizeCodexError(new Error('401 Unauthorized Bearer sk-1234567890abcdef123456'));
    expect(err.code).toBe(ErrorCode.EXPIRED_OAUTH_AUTH);
    expect(err.message).not.toContain('sk-1234567890abcdef123456');
  });

  it('opens circuit breaker after threshold failures', () => {
    const cb = new CircuitBreaker(2, 1000);
    expect(cb.canExecute()).toBe(true);
    cb.recordFailure();
    cb.recordFailure();
    expect(cb.getState()).toBe('OPEN');
    expect(cb.canExecute()).toBe(false);
    cb.recordSuccess();
    expect(cb.getState()).toBe('CLOSED');
  });
});
