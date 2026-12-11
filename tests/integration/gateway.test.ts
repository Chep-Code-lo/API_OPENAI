import { resolveCodexBinary } from '../../packages/config/src/codex-binary.js';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { prisma } from '../../packages/database/dist/index.js';
import { hashPassword } from '../../packages/security/dist/index.js';
import { loadConfig } from '../../packages/config/src/index.js';
import { buildServer } from '../../apps/api/src/server.js';
import { createMockDevAccount } from '../../apps/api/src/services/account-service.js';
import type { InferenceInput } from '../../apps/api/src/services/responses-bridge.js';

describe.runIf(process.env.RUN_GATEWAY_DB_TESTS === 'true')('Gateway API keys and Codex Responses (local database)', () => {
  let app: FastifyInstance;
  const ids: string[] = [];
  let session: string;
  let otherSession: string;
  let accountId: string;
  let otherAccountId: string;
  let siblingAccountId: string;
  let lastAuthAccountId: string;
  let key: string;
  let keyId: string;
  let lastInput: InferenceInput;
  let cliToolRequested = false;
  let cliToolResultReceived = false;
  const auth = () => ({ authorization: `Bearer ${key}` });

  beforeAll(async () => {
    const config = loadConfig({ ...process.env, NODE_ENV: 'test', CODEX_MODE: 'mock', LOG_LEVEL: 'error' });
    const built = await buildServer({ config: { ...config, LOG_LEVEL: 'error' }, responseRunner: async (_auth, input, onText) => {
      lastAuthAccountId = _auth.accountId;
      lastInput = input;
      const content = JSON.stringify(input.input);
      if (content.includes('GATEWAY_CLI_SMOKE')) {
        if (input.input.some(item => item.type === 'function_call_output')) {
          cliToolResultReceived = true;
          onText('GATEWAY_CLI_OK');
          return { text: 'GATEWAY_CLI_OK', calls: [] };
        }
        const tools = input.tools.flatMap(tool => tool.type === 'namespace' ? (tool.tools as Record<string, unknown>[]).map(nested => ({ ...nested, namespace: tool.name })) : [tool]);
        const tool = tools.find(tool => ['shell_command', 'exec_command', 'shell'].includes(String(tool.name)));
        if (!tool) throw new Error('CLI did not offer a supported command tool: ' + tools.map(tool => tool.name).join(', '));
        cliToolRequested = true;
        const args = tool.name === 'exec_command' ? { cmd: "Write-Output 'gateway-cli-tool-ok'" } : tool.name === 'shell' ? { command: ['powershell', '-NoProfile', '-Command', "Write-Output 'gateway-cli-tool-ok'"] } : { command: "Write-Output 'gateway-cli-tool-ok'" };
        return { text: '', calls: [{ id: 'fc_cli', type: 'function_call', call_id: 'call_cli', name: tool.name, ...(tool.namespace ? { namespace: tool.namespace } : {}), arguments: JSON.stringify(args), status: 'completed' }] };
      }
      if (content.includes('CALL_CLIENT_TOOL') && !content.includes('function_call_output')) {
        return { text: '', calls: [{ id: 'fc_test', type: 'function_call', call_id: 'call_test', name: 'read_file', arguments: '{"path":"README.md"}', status: 'completed' }] };
      }
      if (content.includes('CALL_CUSTOM_TOOL')) return { text: '', calls: [{ id: 'fc_custom', type: 'custom_tool_call', call_id: 'call_custom', name: 'apply_patch', input: '*** Begin Patch\n*** End Patch', status: 'completed' }] };
      onText('Hello '); onText('from gateway');
      return { text: 'Hello from gateway', calls: [] };
    } });
    app = built.app;
    const create = async () => {
      const password = `Gateway-test-${randomUUID()}`;
      const user = await prisma.user.create({ data: { name: 'Temporary gateway integration', email: `gateway-test-${randomUUID()}@example.test`, role: 'MEMBER', passwordHash: await hashPassword(password) } });
      ids.push(user.id);
      const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: user.email, password } });
      expect(login.statusCode).toBe(200);
      const cookie = String(login.headers['set-cookie']).split(';')[0]!;
      const account = await createMockDevAccount(user, 'Temporary integration account', config);
      return { cookie, accountId: account.id };
    };
    const first = await create(); const other = await create();
    session = first.cookie; otherSession = other.cookie;
    accountId = first.accountId; otherAccountId = other.accountId;
    const firstOwner = await prisma.user.findUniqueOrThrow({ where: { id: ids[0] } });
    siblingAccountId = (await createMockDevAccount(firstOwner, 'Second owned account', config)).id;
  });

  afterAll(async () => {
    await app?.close();
    if (ids.length) {
      await prisma.auditLog.deleteMany({ where: { actorId: { in: ids } } });
      await prisma.user.deleteMany({ where: { id: { in: ids } } });
    }
    await prisma.$disconnect();
  });

  it('creates a scoped key, reveals it once, and stores only its hash', async () => {
    const created = await app.inject({ method: 'POST', url: '/api/v1/api-keys', headers: { cookie: session }, payload: { name: 'Codex test', accountId, expiresInDays: 30 } });
    expect(created.statusCode).toBe(201);
    key = created.json().key; keyId = created.json().apiKey.id;
    expect(key).toMatch(/^sk-nexus-[0-9a-f]{64}$/);
    const saved = await prisma.apiKey.findUniqueOrThrow({ where: { id: keyId } });
    expect(saved.keyHash).toMatch(/^[0-9a-f]{64}$/);
    expect(saved.keyHash).not.toBe(key);
    const listed = await app.inject({ method: 'GET', url: '/api/v1/api-keys', headers: { cookie: session } });
    expect(listed.json().baseUrl).toBe(`${(process.env.API_URL ?? 'http://localhost:4000').replace(/\/$/, '')}/v1`);
    expect(listed.body).not.toContain(key);
    expect(listed.body).not.toContain('keyHash');
  });

  it('blocks cross-owner account binding, listing, and revocation', async () => {
    const create = await app.inject({ method: 'POST', url: '/api/v1/api-keys', headers: { cookie: session }, payload: { name: 'Forbidden', accountId: otherAccountId } });
    expect(create.statusCode).toBe(400);
    const listed = await app.inject({ method: 'GET', url: '/api/v1/api-keys', headers: { cookie: otherSession } });
    expect(listed.json().keys).toHaveLength(0);
    const revoked = await app.inject({ method: 'DELETE', url: `/api/v1/api-keys/${keyId}`, headers: { cookie: otherSession } });
    expect(revoked.statusCode).toBe(404);
  });

  it('requires a gateway bearer key, and limits that key to inference endpoints', async () => {
    const unauthenticated = await app.inject({ method: 'GET', url: '/v1/models' });
    expect(unauthenticated.statusCode).toBe(401);
    expect(unauthenticated.json().error.type).toBe('authentication_error');
    const sessionOnly = await app.inject({ method: 'GET', url: '/v1/models', headers: { cookie: session } });
    expect(sessionOnly.statusCode).toBe(401);
    const consoleAccess = await app.inject({ method: 'GET', url: '/api/v1/accounts', headers: auth() });
    expect(consoleAccess.statusCode).toBe(401);
    const models = await app.inject({ method: 'GET', url: '/v1/models', headers: auth() });
    expect(models.statusCode).toBe(200);
    expect(models.json()).toMatchObject({ object: 'list', data: expect.arrayContaining([expect.objectContaining({ id: 'codex-mini-latest' })]) });
  });

  it('returns JSON and SSE Responses events understood by Codex', async () => {
    const payload = { model: 'codex-mini-latest', input: 'hello', store: false };
    const json = await app.inject({ method: 'POST', url: '/v1/responses', headers: auth(), payload });
    expect(json.statusCode).toBe(200);
    expect(json.json()).toMatchObject({ object: 'response', status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Hello from gateway' }] }] });
    const stream = await app.inject({ method: 'POST', url: '/v1/responses', headers: auth(), payload: { ...payload, stream: true } });
    expect(stream.headers['content-type']).toContain('text/event-stream');
    const events = stream.body.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)));
    expect(events[0].type).toBe('response.created');
    expect(events.filter(event => event.type === 'response.output_text.delta').map(event => event.delta).join('')).toBe('Hello from gateway');
    expect(events.at(-1).type).toBe('response.completed');
    expect(events.map(event => event.sequence_number)).toEqual(events.map((_, index) => index));
  });

  it('returns client tool calls and accepts their results on the next request', async () => {
    const tools = [{ type: 'function', name: 'read_file', parameters: { type: 'object', properties: { path: { type: 'string' } } } }];
    const first = await app.inject({ method: 'POST', url: '/v1/responses', headers: auth(), payload: { model: 'codex-mini-latest', input: 'CALL_CLIENT_TOOL', tools, stream: true } });
    expect(first.body).toContain('response.function_call_arguments.delta');
    expect(first.body).toContain('read_file');
    const next = await app.inject({ method: 'POST', url: '/v1/responses', headers: auth(), payload: { model: 'codex-mini-latest', tools, input: [
      { role: 'user', content: 'CALL_CLIENT_TOOL' },
      { type: 'function_call', call_id: 'call_test', name: 'read_file', arguments: '{"path":"README.md"}' },
      { type: 'function_call_output', call_id: 'call_test', output: 'README contents' },
    ] } });
    expect(next.statusCode).toBe(200);
    expect(lastInput.input.at(-1)).toMatchObject({ type: 'function_call_output', output: 'README contents' });
  });

  it('accepts developer additional_tools declarations from current Codex clients', async () => {
    const declaration = { type: 'namespace', name: 'functions', tools: [{ type: 'custom', name: 'exec', description: 'Client code tool', format: { type: 'text' } }, { type: 'function', name: 'wait', parameters: { type: 'object', properties: {} } }] };
    const response = await app.inject({ method: 'POST', url: '/v1/responses', headers: auth(), payload: { model: 'codex-mini-latest', input: [{ type: 'additional_tools', role: 'developer', tools: [declaration] }, { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Hello' }] }] } });
    expect(response.statusCode).toBe(200);
    expect(lastInput.tools).toEqual([declaration]);
    expect(lastInput.input).toHaveLength(1);
    expect(lastInput.input[0]!.role).toBe('user');
  });

  it('retains additional tool declarations for stored response continuation', async () => {
    const tool = { type: 'function', name: 'lookup', parameters: { type: 'object' } };
    const created = await app.inject({ method: 'POST', url: '/v1/responses', headers: auth(), payload: { model: 'codex-mini-latest', store: true, input: [{ type: 'additional_tools', role: 'developer', tools: [tool] }, { role: 'user', content: 'First turn' }] } });
    expect(created.statusCode).toBe(200);
    const continued = await app.inject({ method: 'POST', url: '/v1/responses', headers: auth(), payload: { model: 'codex-mini-latest', previous_response_id: created.json().id, input: 'Next turn' } });
    expect(continued.statusCode).toBe(200);
    expect(lastInput.tools).toEqual([tool]);
    expect(lastInput.input.some(item => item.type === 'additional_tools')).toBe(false);
  });

  it('rejects malformed tool declarations with an accurate error instead of an image-input error', async () => {
    const response = await app.inject({ method: 'POST', url: '/v1/responses', headers: auth(), payload: { model: 'codex-mini-latest', input: [{ type: 'additional_tools', role: 'user', tools: [] }, { role: 'user', content: 'Hello' }] } });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.message).toContain('additional_tools');
    expect(response.json().error.message).not.toContain('images');
  });

  it('honors tool_choice none even when tools are declared in input history', async () => {
    const response = await app.inject({ method: 'POST', url: '/v1/responses', headers: auth(), payload: { model: 'codex-mini-latest', tool_choice: 'none', input: [{ type: 'additional_tools', role: 'developer', tools: [{ type: 'function', name: 'lookup', parameters: { type: 'object' } }] }, { role: 'user', content: 'Hello' }] } });
    expect(response.statusCode).toBe(200);
    expect(lastInput.tools).toEqual([]);
  });

  it('streams Codex custom tool inputs such as apply_patch', async () => {
    const response = await app.inject({ method: 'POST', url: '/v1/responses', headers: auth(), payload: { model: 'codex-mini-latest', input: 'CALL_CUSTOM_TOOL', stream: true, tools: [{ type: 'custom', name: 'apply_patch', description: 'Patch files' }] } });
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('response.custom_tool_call_input.delta');
    expect(response.body).toContain('*** Begin Patch');
  });

  it('also provides text Chat Completions and rejects unsupported models and tools', async () => {
    const chat = await app.inject({ method: 'POST', url: '/v1/chat/completions', headers: auth(), payload: { model: 'codex-mini-latest', messages: [{ role: 'user', content: 'hello' }] } });
    expect(chat.json().choices[0].message.content).toBe('Hello from gateway');
    const wrongModel = await app.inject({ method: 'POST', url: '/v1/responses', headers: auth(), payload: { model: 'unavailable-model', input: 'hello' } });
    expect(wrongModel.statusCode).toBe(400);
    const wrongTool = await app.inject({ method: 'POST', url: '/v1/responses', headers: auth(), payload: { model: 'codex-mini-latest', input: 'hello', tools: [{ type: 'web_search' }] } });
    expect(wrongTool.statusCode).toBe(400);
    expect(wrongTool.json().error.type).toBe('invalid_request_error');
  });

  it.runIf(Boolean(process.env.CODEX_BIN_PATH))('connects the installed Codex CLI and completes a client tool round trip', async () => {
    const home = await mkdtemp(join(tmpdir(), 'nexus-cli-test-'));
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    await writeFile(join(home, 'config.toml'), [
      'model_provider = "nexus_test"', 'model = "codex-mini-latest"', 'web_search = "disabled"',
      '[model_providers.nexus_test]', 'name = "Gateway integration test"', `base_url = "${address}/v1"`,
      'wire_api = "responses"', 'env_key = "NEXUS_API_KEY"', 'requires_openai_auth = false', 'supports_websockets = false',
    ].join('\n'));
    try {
      const env = { ...process.env, CODEX_HOME: home, NEXUS_API_KEY: key };
      delete env.OPENAI_API_KEY;
      const result = await new Promise<{ code: number | null; output: string }>((resolve, reject) => {
        const child = spawn(resolveCodexBinary(process.env.CODEX_BIN_PATH ?? 'codex'), ['exec', '--skip-git-repo-check', '--ephemeral', '--sandbox', 'read-only', '--json', '-C', home, 'GATEWAY_CLI_SMOKE: use a client command tool, then reply GATEWAY_CLI_OK.'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
        let output = '';
        child.stdout.on('data', data => { output += data.toString(); });
        // Do not surface request headers, credentials, or unrelated diagnostics.
        child.stderr.resume();
        const timer = setTimeout(() => { child.kill(); reject(new Error('Codex CLI smoke test timed out')); }, 45_000);
        child.on('error', error => { clearTimeout(timer); reject(error); });
        child.on('exit', code => { clearTimeout(timer); resolve({ code, output }); });
      });
      expect(result.code).toBe(0);
      expect(result.output).toContain('GATEWAY_CLI_OK');
      expect(cliToolRequested).toBe(true);
      expect(cliToolResultReceived).toBe(true);
    } finally {
      await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  }, 55_000);

  it('creates one key for multiple owned accounts and routes by account header', async () => {
    const blockedSingle = await app.inject({ method: 'GET', url: '/v1/models', headers: { ...auth(), 'x-nexus-account-id': siblingAccountId } });
    expect(blockedSingle.statusCode).toBe(403);
    const created = await app.inject({ method: 'POST', url: '/api/v1/api-keys', headers: { cookie: session }, payload: { name: 'Shared key', accountId, accountIds: [accountId, siblingAccountId] } });
    expect(created.statusCode).toBe(201);
    expect(created.json().apiKey.allowedAccounts).toHaveLength(2);
    const shared = { authorization: `Bearer ${created.json().key}` };
    const request = { method: 'POST' as const, url: '/v1/responses', payload: { model: 'codex-mini-latest', input: 'hello' } };
    const defaultResponse = await app.inject({ ...request, headers: shared });
    expect(defaultResponse.statusCode).toBe(200);
    expect(lastAuthAccountId).toBe(accountId);
    expect(defaultResponse.headers['x-nexus-account-id']).toBe(accountId);
    const alternate = await app.inject({ ...request, headers: { ...shared, 'x-nexus-account-id': siblingAccountId } });
    expect(alternate.statusCode).toBe(200);
    expect(lastAuthAccountId).toBe(siblingAccountId);
    const foreign = await app.inject({ ...request, headers: { ...shared, 'x-nexus-account-id': otherAccountId } });
    expect(foreign.statusCode).toBe(403);
    const crossOwner = await app.inject({ method: 'POST', url: '/api/v1/api-keys', headers: { cookie: session }, payload: { name: 'Forbidden shared', accountIds: [accountId, otherAccountId] } });
    expect(crossOwner.statusCode).toBe(400);
  });

  it('updates existing key grants without changing the secret, and removes access immediately', async () => {
    const keyBefore = await prisma.apiKey.findUniqueOrThrow({ where: { id: keyId } });
    const update = await app.inject({ method: 'PATCH', url: `/api/v1/api-keys/${keyId}/accounts`, headers: { cookie: session }, payload: { accountId: siblingAccountId, accountIds: [accountId, siblingAccountId] } });
    expect(update.statusCode).toBe(200);
    expect(update.body).not.toContain(key);
    expect((await prisma.apiKey.findUniqueOrThrow({ where: { id: keyId } })).keyHash).toBe(keyBefore.keyHash);
    const models = await app.inject({ method: 'GET', url: '/v1/models', headers: auth() });
    expect(models.statusCode).toBe(200);
    expect(models.headers['x-nexus-account-id']).toBe(siblingAccountId);
    const invalidDefault = await app.inject({ method: 'PATCH', url: `/api/v1/api-keys/${keyId}/accounts`, headers: { cookie: session }, payload: { accountId, accountIds: [siblingAccountId] } });
    expect(invalidDefault.statusCode).toBe(400);
    const foreignUpdate = await app.inject({ method: 'PATCH', url: `/api/v1/api-keys/${keyId}/accounts`, headers: { cookie: otherSession }, payload: { accountId: otherAccountId, accountIds: [otherAccountId] } });
    expect(foreignUpdate.statusCode).toBe(404);
    const remove = await app.inject({ method: 'PATCH', url: `/api/v1/api-keys/${keyId}/accounts`, headers: { cookie: session }, payload: { accountId, accountIds: [accountId] } });
    expect(remove.statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/v1/models', headers: { ...auth(), 'x-nexus-account-id': siblingAccountId } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/v1/models', headers: auth() })).statusCode).toBe(200);
  });

  it('keeps stored response chaining on the same account when a key grants multiple accounts', async () => {
    const created = await app.inject({ method: 'POST', url: '/api/v1/api-keys', headers: { cookie: session }, payload: { name: 'Chaining key', accountIds: [accountId, siblingAccountId] } });
    const shared = { authorization: `Bearer ${created.json().key}` };
    const first = await app.inject({ method: 'POST', url: '/v1/responses', headers: shared, payload: { model: 'codex-mini-latest', input: 'hello', store: true } });
    expect(first.statusCode).toBe(200);
    const next = { model: 'codex-mini-latest', input: 'continue', previous_response_id: first.json().id };
    const mixed = await app.inject({ method: 'POST', url: '/v1/responses', headers: { ...shared, 'x-nexus-account-id': siblingAccountId }, payload: next });
    expect(mixed.statusCode).toBe(400);
    const same = await app.inject({ method: 'POST', url: '/v1/responses', headers: shared, payload: next });
    expect(same.statusCode).toBe(200);
  });

  it('rejects expired and revoked keys immediately', async () => {
    await prisma.apiKey.update({ where: { id: keyId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await app.inject({ method: 'GET', url: '/v1/models', headers: auth() })).statusCode).toBe(401);
    await prisma.apiKey.update({ where: { id: keyId }, data: { expiresAt: null } });
    const revoke = await app.inject({ method: 'DELETE', url: `/api/v1/api-keys/${keyId}`, headers: { cookie: session } });
    expect(revoke.statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/v1/models', headers: auth() })).statusCode).toBe(401);
  });
});
