import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../packages/config/src/index.js';
import type { SafeUser } from '@nexus/auth';

const state = vi.hoisted(() => ({ failStart: false, transports: [] as any[], createConnection: vi.fn(), createAccount: vi.fn(), audit: vi.fn(), remove: vi.fn() }));
vi.mock('node:fs/promises', () => ({ rm: state.remove }));
vi.mock('../../packages/database/dist/index.js', () => ({ prisma: {
  $transaction: async (fn: any) => fn({
    oAuthConnection: { create: state.createConnection },
    codexAccount: { create: state.createAccount },
    auditLog: { create: state.audit },
  }),
} }));
vi.mock('../../packages/codex-adapter/dist/index.js', () => ({ StdioJsonRpcTransport: class extends EventEmitter {
  args: any[];
  close = vi.fn(async () => {});
  start = vi.fn(() => { if (state.failStart) throw new Error('Binary unavailable'); });
  notify = vi.fn();
  request = vi.fn(async (method: string, params: any) => {
    if (method === 'account/login/start') return params.type === 'chatgpt'
      ? { loginId: 'provider-id', authUrl: 'https://auth.openai.com/authorize' }
      : { loginId: 'provider-id', verificationUrl: 'https://auth.openai.com/codex/device', userCode: 'TEST-CODE' };
    if (method === 'account/read') return { account: { type: 'chatgpt', email: 'test@example.com', planType: 'plus' } };
    return {};
  });
  constructor(...args: any[]) { super(); this.args = args; state.transports.push(this); }
} }));

import { CodexLoginService } from '../../apps/api/src/services/codex-login.js';

const user: SafeUser = { id: 'owner-1', name: 'Test', email: 'owner@example.com', role: 'OWNER', isActive: true, createdAt: new Date() };
let service: CodexLoginService;

beforeEach(() => {
  vi.clearAllMocks();
  state.transports.length = 0;
  state.failStart = false;
  state.createConnection.mockResolvedValue({ id: 'connection-1' });
  state.createAccount.mockResolvedValue({ id: 'account-1' });
  service = new CodexLoginService(loadConfig({ CODEX_MODE: 'app-server', CODEX_WORKSPACE_ROOT: './workspaces/test-login' }));
});
afterEach(async () => { await service.close(); });

describe('Managed ChatGPT login', () => {
  it('keeps each login isolated and prevents another user from polling or cancelling it', async () => {
    const first = await service.start(user, 'Personal', 'browser');
    const second = await service.start({ ...user, id: 'owner-2' }, 'Other', 'browser');
    expect(first.authorizeUrl).toMatch(/^https:\/\/auth.openai.com/);
    expect(first.loginId).not.toBe(second.loginId);
    expect(state.transports[0].args[4]).not.toBe(state.transports[1].args[4]);
    expect(() => service.status(first.loginId, 'owner-2')).toThrow('Login expired or not found');
    await expect(service.cancel(first.loginId, 'owner-2')).rejects.toMatchObject({ statusCode: 404 });
    expect(state.createAccount).not.toHaveBeenCalled();
  });

  it('saves an account only after successful OpenAI completion and retains its credential directory', async () => {
    const login = await service.start(user, 'Personal', 'browser');
    state.transports[0].emit('notification', { method: 'account/login/completed', params: { loginId: 'provider-id', success: true } });
    await vi.waitFor(() => expect(service.status(login.loginId, user.id).status).toBe('completed'));
    expect(state.createAccount).toHaveBeenCalledWith({ data: expect.objectContaining({ ownerId: user.id, label: 'Personal', subscriptionPlan: 'PLUS', status: 'CONNECTED' }) });
    expect(state.createConnection).toHaveBeenCalledWith({ data: expect.objectContaining({ provider: 'codex_managed', subject: login.loginId }) });
    expect(JSON.stringify(service.status(login.loginId, user.id))).not.toContain('encryptedAccessToken');
    await service.close();
    expect(state.remove).not.toHaveBeenCalled();
  });

  it('ignores late success after cancellation and removes the temporary credentials', async () => {
    const login = await service.start(user, 'Personal', 'browser');
    await service.cancel(login.loginId, user.id);
    state.transports[0].emit('notification', { method: 'account/login/completed', params: { loginId: 'provider-id', success: true } });
    expect(service.status(login.loginId, user.id).status).toBe('cancelled');
    expect(state.createAccount).not.toHaveBeenCalled();
    expect(state.remove).toHaveBeenCalled();
  });

  it('returns device code instructions and rejects overlapping logins by the same owner', async () => {
    const login = await service.start(user, 'Personal', 'device');
    expect(login.userCode).toBe('TEST-CODE');
    await expect(service.start(user, 'Duplicate', 'browser')).rejects.toMatchObject({ statusCode: 409 });
  });

  it('does not save denied logins or completion events for another provider login', async () => {
    const login = await service.start(user, 'Personal', 'browser');
    state.transports[0].emit('notification', { method: 'account/login/completed', params: { loginId: 'other-id', success: true } });
    expect(service.status(login.loginId, user.id).status).toBe('pending');
    state.transports[0].emit('notification', { method: 'account/login/completed', params: { loginId: 'provider-id', success: false, error: 'denied' } });
    expect(service.status(login.loginId, user.id).status).toBe('failed');
    expect(state.createAccount).not.toHaveBeenCalled();
  });

  it('cleans up failed startup without leaving an unusable pending login', async () => {
    state.failStart = true;
    await expect(service.start(user, 'First', 'browser')).rejects.toMatchObject({ statusCode: 503 });
    expect(state.remove).toHaveBeenCalled();
    expect(state.createAccount).not.toHaveBeenCalled();
    state.failStart = false;
    await expect(service.start(user, 'Retry', 'browser')).resolves.toMatchObject({ status: 'pending' });
  });
});
