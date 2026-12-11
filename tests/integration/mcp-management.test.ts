import { resolveCodexBinary } from '../../packages/config/src/codex-binary.js';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { prisma } from '../../packages/database/dist/index.js';
import { hashPassword } from '../../packages/security/dist/index.js';
import { loadConfig } from '../../packages/config/src/index.js';
import { buildServer } from '../../apps/api/src/server.js';
import { createMockDevAccount } from '../../apps/api/src/services/account-service.js';

describe.runIf(process.env.RUN_GATEWAY_DB_TESTS === 'true')('MCP management security and protocol', () => {
  let app: FastifyInstance;
  let address: string;
  let cookie: string;
  let otherCookie: string;
  let ownerId: string;
  let accountId: string;
  let otherAccountId: string;
  let modelKey: string;
  let rawToken: string;
  let readToken: string;
  let tokenId: string;
  const users: string[] = [];
  const clients: Client[] = [];
  let client: Client;
  let readClient: Client;
  let cliSawManagementResult = false;

  const connect = async (token: string) => {
    const next = new Client({ name: 'nexus-management-test', version: '1.0.0' });
    await next.connect(new StreamableHTTPClientTransport(new URL(`${address}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    clients.push(next);
    return next;
  };
  const resultData = (result: Awaited<ReturnType<Client['callTool']>>) => result.structuredContent as Record<string, any>;
  beforeAll(async () => {
    const config = loadConfig({ ...process.env, NODE_ENV: 'test', CODEX_MODE: 'mock', LOG_LEVEL: 'error' });
    app = (await buildServer({ config, responseRunner: async (_auth, input, onText) => {
      if (input.input.some(item => item.type === 'function_call_output')) {
        cliSawManagementResult = JSON.stringify(input.input).includes(accountId);
        onText('MCP_PROVIDER_TOGETHER_OK');
        return { text: 'MCP_PROVIDER_TOGETHER_OK', calls: [] };
      }
      const tools = input.tools.flatMap(tool => tool.type === 'namespace' ? (tool.tools as Record<string, unknown>[]).map(nested => ({ ...nested, namespace: tool.name })) : [tool]);
      const tool = tools.find(tool => String(tool.name).includes('nexus_accounts_list'));
      if (!tool) throw new Error('CLI did not discover the management MCP tool');
      return { text: '', calls: [{ id: 'fc_mcp', type: 'function_call', call_id: 'call_mcp', name: tool.name, ...(tool.namespace ? { namespace: tool.namespace } : {}), arguments: '{}', status: 'completed' }] };
    } })).app;
    const createUser = async () => {
      const password = randomUUID() + '-test';
      const user = await prisma.user.create({ data: { email: `mcp-${randomUUID()}@example.test`, name: 'MCP integration', role: 'MEMBER', passwordHash: await hashPassword(password) } });
      users.push(user.id);
      const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: user.email, password } });
      const account = await createMockDevAccount(user, 'Owned account', config);
      return { user, account, cookie: String(login.headers['set-cookie']).split(';')[0]! };
    };
    const first = await createUser(); const second = await createUser();
    cookie = first.cookie; otherCookie = second.cookie; ownerId = first.user.id; accountId = first.account.id; otherAccountId = second.account.id;
    const created = await app.inject({ method: 'POST', url: '/api/v1/mcp/tokens', headers: { cookie }, payload: { name: 'Management', scopes: ['read', 'accounts:write', 'keys:write'], expiresInDays: 1 } });
    expect(created.statusCode).toBe(201);
    rawToken = created.json().secret; tokenId = created.json().token.id;
    const read = await app.inject({ method: 'POST', url: '/api/v1/mcp/tokens', headers: { cookie }, payload: { name: 'Read-only', scopes: ['read'] } });
    readToken = read.json().secret;
    const key = await app.inject({ method: 'POST', url: '/api/v1/api-keys', headers: { cookie }, payload: { name: 'Model', accountId } });
    modelKey = key.json().key;
    address = await app.listen({ port: 0, host: '127.0.0.1' });
    client = await connect(rawToken);
    readClient = await connect(readToken);
  });
  afterAll(async () => {
    for (const client of clients) await client.close().catch(() => {});
    await app?.close();
    await prisma.auditLog.deleteMany({ where: { actorId: { in: users } } });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await prisma.$disconnect();
  });

  it('uses the official SDK to initialize and discover only permitted tools', async () => {
    const writeTools = (await client.listTools()).tools.map(tool => tool.name);
    const readTools = (await readClient.listTools()).tools.map(tool => tool.name);
    expect(writeTools).toContain('nexus_api_key_create');
    expect(readTools).toContain('nexus_accounts_list');
    expect(readTools).not.toContain('nexus_api_key_create');
    expect(readTools).not.toContain('nexus_account_update');
    const forbidden = await readClient.callTool({ name: 'nexus_api_key_create', arguments: { name: 'No', accountIds: [accountId] } });
    expect(forbidden.isError).toBe(true);
  });

  it('lists only owned accounts, quotas and keys, with no raw credentials in MCP output', async () => {
    const accounts = await client.callTool({ name: 'nexus_accounts_list', arguments: {} });
    const text = JSON.stringify(accounts);
    expect(resultData(accounts).accounts.map((account: any) => account.id)).toEqual([accountId]);
    expect(text).not.toMatch(/encryptedAccessToken|encryptedRefreshToken|oauthConnection|tokenHash|accessToken|passwordHash/);
    const keys = await client.callTool({ name: 'nexus_api_keys_list', arguments: {} });
    expect(JSON.stringify(keys)).not.toContain(modelKey);
    expect(JSON.stringify(keys)).not.toContain(rawToken);
    const foreign = await client.callTool({ name: 'nexus_account_status', arguments: { accountId: otherAccountId } });
    expect(foreign.isError).toBe(true);
    const quota = await client.callTool({ name: 'nexus_account_quota_refresh', arguments: { accountId } });
    expect(resultData(quota).quota).toMatchObject({ available: false, windows: [] });
  });

  it('creates model keys without revealing secrets in MCP, then permits one-time owner-only console collection', async () => {
    const created = await client.callTool({ name: 'nexus_api_key_create', arguments: { name: 'MCP-created', accountIds: [accountId], routingMode: 'auto' } });
    expect(created.isError).not.toBe(true);
    const data = resultData(created);
    expect(data.apiKey.routingMode).toBe('auto');
    expect(data.revealUrl).toContain(`/api-keys?reveal=${data.apiKey.id}`);
    expect(JSON.stringify(created)).not.toMatch(/sk-nexus-[a-f0-9]{64}/);
    const pending = await prisma.apiKeySecret.findUniqueOrThrow({ where: { apiKeyId: data.apiKey.id } });
    expect(pending.encryptedValue).not.toMatch(/^sk-nexus-/);
    const path = `/api/v1/api-keys/${data.apiKey.id}/reveal`;
    const wrongOwner = await app.inject({ method: 'POST', url: path, headers: { cookie: otherCookie } });
    expect(wrongOwner.statusCode).toBe(404);
    const mcpCannotReveal = await app.inject({ method: 'POST', url: path, headers: { authorization: `Bearer ${rawToken}` } });
    expect(mcpCannotReveal.statusCode).toBe(401);
    const revealed = await app.inject({ method: 'POST', url: path, headers: { cookie } });
    expect(revealed.statusCode).toBe(200);
    expect(revealed.json().key).toMatch(/^sk-nexus-[a-f0-9]{64}$/);
    expect((await app.inject({ method: 'POST', url: path, headers: { cookie } })).statusCode).toBe(404);
  });

  it('keeps inference keys, console sessions, and MCP tokens separate', async () => {
    for (const headers of [{ authorization: `Bearer ${modelKey}` }, { cookie }, {}]) {
      const response = await fetch(`${address}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) });
      expect(response.status).toBe(401);
    }
    expect((await app.inject({ method: 'GET', url: '/v1/models', headers: { authorization: `Bearer ${rawToken}` } })).statusCode).toBe(401);
    const list = await app.inject({ method: 'GET', url: '/api/v1/mcp/tokens', headers: { cookie } });
    expect(list.body).not.toContain(rawToken);
    expect(list.body).not.toContain('tokenHash');
  });

  it('disconnects only an owned account and removes it from future use', async () => {
    const foreign = await client.callTool({ name: 'nexus_account_disconnect', arguments: { accountId: otherAccountId } });
    expect(foreign.isError).toBe(true);
    expect((await prisma.codexAccount.findUniqueOrThrow({ where: { id: otherAccountId } })).status).toBe('CONNECTED');
    const disposable = await prisma.codexAccount.create({ data: { ownerId, label: 'Disconnect test', displayName: 'Test', maskedEmail: 't***@example.test', status: 'CONNECTED' } });
    const disconnected = await client.callTool({ name: 'nexus_account_disconnect', arguments: { accountId: disposable.id } });
    expect(disconnected.isError).not.toBe(true);
    expect((await prisma.codexAccount.findUniqueOrThrow({ where: { id: disposable.id } })).status).toBe('DISCONNECTED');
  });

  it('rejects untrusted origins/hosts and reflects live role changes on every request', async () => {
    const origin = await fetch(`${address}/mcp`, { method: 'POST', headers: { Authorization: `Bearer ${rawToken}`, Origin: 'https://untrusted.example', 'Content-Type': 'application/json' }, body: '{}' });
    expect(origin.status).toBe(403);
    const host = await app.inject({ method: 'POST', url: '/mcp', headers: { host: 'untrusted.example', authorization: `Bearer ${rawToken}` }, payload: {} });
    expect(host.statusCode).toBe(403);
    await prisma.user.update({ where: { id: ownerId }, data: { role: 'VIEWER' } });
    expect((await client.listTools()).tools.map(tool => tool.name)).not.toContain('nexus_api_key_create');
    await prisma.user.update({ where: { id: ownerId }, data: { role: 'MEMBER' } });
  });

  it.runIf(Boolean(process.env.CODEX_BIN_PATH))('keeps Gateway as the main Codex provider while Codex calls the remote management MCP', async () => {
    const home = await mkdtemp(join(tmpdir(), 'nexus-mcp-cli-test-'));
    await writeFile(join(home, 'config.toml'), [
      'model_provider = "nexus"', 'model = "codex-mini-latest"', 'web_search = "disabled"',
      '[model_providers.nexus]', 'name = "Nexus test"', `base_url = "${address}/v1"`, 'wire_api = "responses"', 'env_key = "NEXUS_API_KEY"', 'requires_openai_auth = false', 'supports_websockets = false',
      '[mcp_servers.nexus_management]', `url = "${address}/mcp"`, 'bearer_token_env_var = "NEXUS_MCP_TOKEN"',
    ].join('\n'));
    try {
      const result = await new Promise<{ code: number | null; output: string }>((resolve, reject) => {
        const child = spawn(resolveCodexBinary(process.env.CODEX_BIN_PATH ?? 'codex'), ['exec', '--skip-git-repo-check', '--ephemeral', '--sandbox', 'read-only', '--json', '-C', home, 'List my Nexus accounts through MCP and reply MCP_PROVIDER_TOGETHER_OK.'], { env: { ...process.env, CODEX_HOME: home, NEXUS_API_KEY: modelKey, NEXUS_MCP_TOKEN: readToken }, stdio: ['ignore', 'pipe', 'pipe'] });
        let output = ''; child.stdout.on('data', chunk => { output += chunk.toString(); }); child.stderr.resume();
        const timer = setTimeout(() => { child.kill(); reject(new Error('Combined MCP/provider CLI test timed out')); }, 45_000);
        child.on('error', error => { clearTimeout(timer); reject(error); });
        child.on('exit', code => { clearTimeout(timer); resolve({ code, output }); });
      });
      expect(result.code).toBe(0);
      expect(result.output).toContain('MCP_PROVIDER_TOGETHER_OK');
      expect(cliSawManagementResult).toBe(true);
    } finally { await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
  }, 55_000);

  it('revokes or expires management access without relying on a cached MCP session', async () => {
    await prisma.mcpToken.update({ where: { id: tokenId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await expect(client.listTools()).rejects.toThrow();
    await prisma.mcpToken.update({ where: { id: tokenId }, data: { expiresAt: new Date(Date.now() + 60_000) } });
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/mcp/tokens/${tokenId}`, headers: { cookie } })).statusCode).toBe(200);
    await expect(client.listTools()).rejects.toThrow();
  });
});
