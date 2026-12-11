import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../packages/config/src/index.js';
import type { CodexAdapter } from '../../packages/codex-adapter/src/types.js';

const state = vi.hoisted(() => ({ mode: 'text', transports: [] as any[] }));
vi.mock('../../packages/codex-adapter/dist/index.js', () => ({
  StdioJsonRpcTransport: class extends EventEmitter {
    handler?: (method: string, params: any) => Promise<unknown>;
    close = vi.fn(async () => {});
    start = vi.fn();
    notify = vi.fn();
    setServerRequestHandler(handler: any) { this.handler = handler; }
    request = vi.fn(async (method: string, params: any) => {
      if (method === 'account/read') return { account: state.mode === 'signed-out' ? null : { type: 'chatgpt' } };
      if (method === 'thread/start') return { thread: { id: 'thread-test' } };
      if (method === 'turn/start') {
        queueMicrotask(() => {
          if (state.mode === 'function' || state.mode === 'custom') {
            void this.handler?.('item/tool/call', { threadId: 'thread-test', turnId: 'turn-test', callId: 'client-call', tool: 'nexus_client_0', arguments: state.mode === 'custom' ? { input: '*** Begin Patch' } : { path: 'README.md' } });
          } else if (state.mode === 'error') this.emit('notification', { method: 'turn/completed', params: { threadId: 'thread-test', turn: { status: 'failed', error: { message: 'Upstream error' } } } });
          else {
            if (state.mode === 'reasoning') {
              this.emit('notification', { method: 'item/reasoning/textDelta', params: { threadId: 'thread-test', delta: 'private-internal-reasoning' } });
              this.emit('notification', { method: 'item/reasoning/summaryTextDelta', params: { threadId: 'thread-test', itemId: 'reasoning-test', summaryIndex: 0, delta: 'Visible summary' } });
            }
            this.emit('notification', { method: 'item/agentMessage/delta', params: { threadId: 'other-thread', delta: 'must-ignore' } });
            this.emit('notification', { method: 'item/agentMessage/delta', params: { threadId: 'thread-test', delta: 'Hello' } });
            this.emit('notification', { method: 'turn/completed', params: { threadId: 'thread-test', turn: { status: 'completed' } } });
          }
        });
        return { turn: { id: 'turn-test' } };
      }
      return {};
    });
    constructor(..._args: unknown[]) { super(); state.transports.push(this); }
  },
}));
import { clientTools, createResponseRunner } from '../../apps/api/src/services/responses-bridge.js';

const auth = { accountId: 'account-test', accessToken: '', workspacePath: 'workspaces/test', codexHome: 'workspaces/test-home' };
const config = loadConfig({ CODEX_MODE: 'app-server' });
const run = () => createResponseRunner(config, { mode: 'app-server' } as CodexAdapter);
beforeEach(() => { state.mode = 'text'; state.transports.length = 0; });

describe('Responses to Codex App Server bridge', () => {
  it('streams only the requested thread and uses an ephemeral, restricted gateway thread', async () => {
    const onText = vi.fn();
    const result = await run()(auth, { model: 'model-test', input: [{ role: 'user', content: 'Hello' }], tools: [] }, onText, new AbortController().signal);
    expect(result).toEqual({ text: 'Hello', calls: [] });
    expect(onText).toHaveBeenCalledExactlyOnceWith('Hello');
    expect(state.transports[0].request).toHaveBeenCalledWith('thread/start', expect.objectContaining({ ephemeral: true, sandbox: 'read-only', config: expect.objectContaining({ 'features.shell_tool': false, 'features.code_mode_host': false }) }));
    expect(state.transports[0].close).toHaveBeenCalledOnce();
  });

  it('returns a dynamic function call to the external client and interrupts the backend turn', async () => {
    state.mode = 'function';
    const result = await run()(auth, { model: 'model-test', input: [{ role: 'user', content: 'Read' }], tools: [{ type: 'function', name: 'read_file', parameters: { type: 'object' } }] }, () => {}, new AbortController().signal);
    expect(result.calls).toEqual([expect.objectContaining({ type: 'function_call', name: 'read_file', call_id: 'client-call', arguments: '{"path":"README.md"}' })]);
    expect(state.transports[0].request).toHaveBeenCalledWith('turn/interrupt', { threadId: 'thread-test', turnId: 'turn-test' });
    expect(state.transports[0].close).toHaveBeenCalledOnce();
  });

  it('converts custom tools and replays custom calls and outputs into model history', async () => {
    state.mode = 'custom';
    const result = await run()(auth, { model: 'model-test', tools: [{ type: 'custom', name: 'apply_patch' }], input: [
      { type: 'custom_tool_call', name: 'apply_patch', call_id: 'previous', input: 'prior patch' },
      { type: 'custom_tool_call_output', call_id: 'previous', output: 'patch applied' },
    ] }, () => {}, new AbortController().signal);
    expect(result.calls[0]).toMatchObject({ type: 'custom_tool_call', name: 'apply_patch', input: '*** Begin Patch' });
    expect(state.transports[0].request).toHaveBeenCalledWith('thread/inject_items', { threadId: 'thread-test', items: [
      { type: 'function_call', name: 'nexus_client_0', call_id: 'previous', arguments: '{"input":"prior patch"}' },
      { type: 'function_call_output', call_id: 'previous', output: 'patch applied' },
    ] });
  });

  it('preserves client namespaces without exposing reserved names to the backend', async () => {
    const tools = clientTools([{ type: 'namespace', name: 'functions', tools: [{ type: 'function', name: 'exec_command', parameters: { type: 'object' } }] }]);
    expect(tools[0]).toMatchObject({ alias: 'nexus_client_0', name: 'exec_command', namespace: 'functions' });
  });

  it('rejects signed-out sessions and upstream failures, and always closes the process', async () => {
    state.mode = 'signed-out';
    await expect(run()(auth, { model: 'model-test', input: [{ role: 'user', content: 'Hi' }], tools: [] }, () => {}, new AbortController().signal)).rejects.toMatchObject({ statusCode: 401 });
    expect(state.transports[0].close).toHaveBeenCalledOnce();
    state.mode = 'error';
    await expect(run()(auth, { model: 'model-test', input: [{ role: 'user', content: 'Hi' }], tools: [] }, () => {}, new AbortController().signal)).rejects.toThrow('Upstream error');
    expect(state.transports[1].close).toHaveBeenCalledOnce();
  });

  it('forwards reasoning settings and only exposes provider-visible summaries', async () => {
    state.mode = 'reasoning';
    const onReasoning = vi.fn();
    const result = await run()(auth, { model: 'model-test', input: [{ role: 'user', content: 'Hello' }], tools: [], reasoning: { effort: 'high', summary: 'auto' } }, () => {}, new AbortController().signal, onReasoning);
    expect(onReasoning).toHaveBeenCalledExactlyOnceWith({ itemId: 'reasoning-test', summaryIndex: 0, delta: 'Visible summary' });
    expect(result.reasoning).toEqual([{ id: 'reasoning-test', type: 'reasoning', summary: [{ type: 'summary_text', text: 'Visible summary' }] }]);
    expect(JSON.stringify(result)).not.toContain('private-internal-reasoning');
    expect(state.transports[0].request).toHaveBeenCalledWith('turn/start', expect.objectContaining({ effort: 'high', summary: 'auto' }));
  });
});
