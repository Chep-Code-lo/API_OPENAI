import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { prisma, Prisma } from '../../packages/database/dist/index.js';
import { hashPassword } from '../../packages/security/dist/index.js';
import { loadConfig } from '../../packages/config/src/index.js';
import { MockCodexAdapter } from '../../packages/codex-adapter/dist/index.js';
import { GatewayError, ErrorCode } from '../../packages/shared/dist/index.js';
import { buildServer } from '../../apps/api/src/server.js';
import { createMockDevAccount } from '../../apps/api/src/services/account-service.js';
import type { ResponseRunner, InferenceInput } from '../../apps/api/src/services/responses-bridge.js';

describe.runIf(process.env.RUN_GATEWAY_DB_TESTS === 'true')('Routing, quota, failover and stream continuity', () => {
  let app: FastifyInstance;
  let ownerId: string;
  let first: string;
  let second: string;
  let key: string;
  let keyId: string;
  let cookie: string;
  let behavior = 'normal';
  let quotaExhausted = false;
  let seenInput: InferenceInput;
  let attempts: string[] = [];
  const headers = () => ({ authorization: `Bearer ${key}` });
  const request = (extra: Record<string, unknown> = {}, moreHeaders = {}) => app.inject({ method: 'POST', url: '/v1/responses', headers: { ...headers(), ...moreHeaders }, payload: { model: 'codex-mini-latest', input: 'hello', ...extra } });
  beforeAll(async () => {
    const config = loadConfig({ ...process.env, NODE_ENV: 'test', CODEX_MODE: 'mock', LOG_LEVEL: 'error' });
    const adapter = new MockCodexAdapter();
    adapter.readRateLimits = async (auth?: any) => ({ available: true, windows: [{ name: 'primary', usedPercent: quotaExhausted && auth?.accountId === first ? 100 : 20, resetsAt: new Date(Date.now() + 60_000).toISOString(), windowMinutes: 60 }], note: 'Simulated provider-reported quota' });
    const runner: ResponseRunner = async (auth, input, onText, signal, onReasoning) => {
      attempts.push(auth.accountId); seenInput = input;
      if (behavior === 'temporary' && auth.accountId === first) throw new GatewayError({ code: ErrorCode.CODEX_UNAVAILABLE, message: 'Temporary provider outage', statusCode: 503, retryable: true });
      if (behavior === 'quota') throw new GatewayError({ code: ErrorCode.RATE_LIMITED, message: 'Provider quota reached', statusCode: 429 });
      if (behavior === 'auth') throw new GatewayError({ code: ErrorCode.EXPIRED_OAUTH_AUTH, message: 'Session expired', statusCode: 401 });
      if (behavior === 'reasoning' || behavior === 'reasoning-failure') onReasoning?.({ itemId: 'native-summary', summaryIndex: 0, delta: 'A provider-visible summary.' });
      if (behavior === 'reasoning-failure') throw new GatewayError({ code: ErrorCode.CODEX_UNAVAILABLE, message: 'Lost connection after reasoning', statusCode: 503 });
      onText('partial answer');
      if (behavior === 'partial') throw new GatewayError({ code: ErrorCode.CODEX_UNAVAILABLE, message: 'Lost connection after output', statusCode: 503 });
      if (signal.aborted) throw new GatewayError({ code: ErrorCode.STREAM_INTERRUPTED, message: 'Cancelled', statusCode: 408 });
      return { text: 'partial answer', calls: [] };
    };
    app = (await buildServer({ config, codexAdapter: adapter, responseRunner: runner })).app;
    const password = randomUUID() + '-test';
    const user = await prisma.user.create({ data: { email: `routing-${randomUUID()}@example.test`, name: 'Routing integration', role: 'MEMBER', passwordHash: await hashPassword(password) } });
    ownerId = user.id;
    first = (await createMockDevAccount(user, 'First', config)).id;
    second = (await createMockDevAccount(user, 'Second', config)).id;
    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: user.email, password } });
    cookie = String(login.headers['set-cookie']).split(';')[0]!;
    const created = await app.inject({ method: 'POST', url: '/api/v1/api-keys', headers: { cookie }, payload: { name: 'Auto routing', accountId: first, accountIds: [first, second], routingMode: 'auto' } });
    key = created.json().key; keyId = created.json().apiKey.id;
  });
  beforeEach(async () => {
    behavior = 'normal'; quotaExhausted = false; attempts = [];
    await prisma.codexAccount.updateMany({ where: { ownerId }, data: { status: 'CONNECTED', disabled: false, cooldownUntil: null, rateLimitResetAt: null, lastSuccessAt: null, quotaCheckedAt: null, quotaSnapshot: Prisma.DbNull } });
    await prisma.apiKey.update({ where: { id: keyId }, data: { routingMode: 'auto' } });
  });
  afterAll(async () => { await app?.close(); await prisma.auditLog.deleteMany({ where: { actorId: ownerId } }); await prisma.user.delete({ where: { id: ownerId } }); await prisma.$disconnect(); });

  it('fails over only temporary failures before output and reports the chosen account', async () => {
    behavior = 'temporary';
    const response = await request({ stream: true });
    expect(response.statusCode).toBe(200);
    expect(attempts).toEqual([first, second]);
    expect(response.headers['x-nexus-account-id']).toBe(second);
    expect(response.body.match(/event: response.created/g)).toHaveLength(1);
    expect(response.body).toContain('response.completed');
    expect((await prisma.codexAccount.findUniqueOrThrow({ where: { id: first } })).cooldownUntil!.getTime()).toBeGreaterThan(Date.now());
  });
  it('preserves old manual routing and explicit account headers', async () => {
    behavior = 'temporary';
    await prisma.apiKey.update({ where: { id: keyId }, data: { routingMode: 'manual' } });
    expect((await request()).statusCode).toBe(503);
    expect(attempts).toEqual([first]);
    attempts = [];
    await prisma.apiKey.update({ where: { id: keyId }, data: { routingMode: 'auto' } });
    expect((await request({}, { 'x-nexus-account-id': first })).statusCode).toBe(503);
    expect(attempts).toEqual([first]);
  });
  it('does not fail over a provider 429 to another identity', async () => {
    behavior = 'quota';
    expect((await request({ stream: true })).statusCode).toBe(429);
    expect(attempts).toEqual([first]);
    expect((await prisma.codexAccount.findUniqueOrThrow({ where: { id: first } })).status).toBe('RATE_LIMITED');
  });
  it('does not retry permanent authorization failures', async () => {
    behavior = 'auth';
    expect((await request()).statusCode).toBe(401);
    expect(attempts).toEqual([first]);
    expect((await prisma.codexAccount.findUniqueOrThrow({ where: { id: first } })).status).toBe('REAUTH_REQUIRED');
  });
  it('excludes exhausted accounts during quota preflight before sending model prompts', async () => {
    quotaExhausted = true;
    const response = await request();
    expect(response.statusCode).toBe(200);
    expect(attempts).toEqual([second]);
    const account = await prisma.codexAccount.findUniqueOrThrow({ where: { id: first } });
    expect(account.status).toBe('RATE_LIMITED');
    expect(account.quotaCheckedAt).not.toBeNull();
  });
  it('excludes disabled accounts and respects temporary cooldowns', async () => {
    await prisma.codexAccount.update({ where: { id: first }, data: { disabled: true } });
    expect((await request()).statusCode).toBe(200);
    expect(attempts).toEqual([second]);
    attempts = [];
    await prisma.codexAccount.update({ where: { id: first }, data: { disabled: false, cooldownUntil: new Date(Date.now() + 60_000) } });
    expect((await request()).statusCode).toBe(200);
    expect(attempts).toEqual([second]);
  });
  it('returns a single failed stream after partial output without mixing accounts', async () => {
    behavior = 'partial';
    const response = await request({ stream: true });
    expect(attempts).toEqual([first]);
    expect(response.body).toContain('partial answer');
    expect(response.body).toContain('response.failed');
    expect(response.body).not.toContain('response.completed');
  });
  it('streams provider-visible reasoning summaries and forwards effort without exposing hidden reasoning', async () => {
    behavior = 'reasoning';
    const response = await request({ stream: true, reasoning: { effort: 'high' } });
    expect(response.body).toContain('response.reasoning_summary_text.delta');
    const events = response.body.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)));
    const final = events.at(-1).response;
    expect(final.output[0]).toMatchObject({ type: 'reasoning', summary: [{ type: 'summary_text', text: 'A provider-visible summary.' }] });
    expect(final.output[1].type).toBe('message');
    expect(seenInput.reasoning?.effort).toBe('high');
    expect(response.body).not.toContain('encrypted_content');
  });
  it('does not switch identities after reasoning begins or when opaque reasoning is unpinned', async () => {
    behavior = 'reasoning-failure';
    const response = await request({ stream: true });
    expect(response.body).toContain('response.failed');
    expect(attempts).toEqual([first]);
    attempts = [];
    const opaque = await request({ input: [{ type: 'reasoning', encrypted_content: 'opaque-provider-state', summary: [] }, { role: 'user', content: 'continue' }] });
    expect(opaque.statusCode).toBe(400);
    expect(attempts).toHaveLength(0);
  });
  it('pins stored response continuation to its original account even in auto mode', async () => {
    const initial = await request({ store: true });
    const id = initial.json().id;
    behavior = 'temporary'; attempts = [];
    const next = await request({ previous_response_id: id, input: 'continue' });
    expect(next.statusCode).toBe(503);
    expect(attempts).toEqual([first]);
  });
});
