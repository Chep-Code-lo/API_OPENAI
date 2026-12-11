import { resolveCodexBinary } from '../../packages/config/src/codex-binary.js';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { prisma } from '../../packages/database/dist/index.js';
import { hashPassword } from '../../packages/security/dist/index.js';
import { loadConfig } from '../../packages/config/src/index.js';
import { buildServer } from '../../apps/api/src/server.js';
import { createMockDevAccount } from '../../apps/api/src/services/account-service.js';
const { WebSocket, WebSocketServer } = createRequire(new URL('../../apps/api/package.json', import.meta.url))('ws');

describe.runIf(process.env.RUN_GATEWAY_DB_TESTS === 'true')('Native Compatibility Test Suite (controlled upstream, not live OpenAI)', () => {
  let app: Awaited<ReturnType<typeof buildServer>>['app'];
  let upstream: ReturnType<typeof createServer>;
  let wsServer: any;
  let address: string, direct: string, cookie: string, otherCookie: string, ownerId: string;
  let accountId: string, secondAccountId: string, providerId: string, key: string, secondKey: string;
  let legacyAccountId: string;
  const upstreamKey = 'sk-native-test-' + randomUUID();
  const users: string[] = [];
  const seen: Array<{ path: string; body: any; raw?: string; authorization: string | undefined; session: string | undefined }> = [];
  let mode = 'normal', cancelled = false;
  const baseResponseValue = (body: any) => ({ id: 'resp_native_fixture', object: 'response', status: 'completed', model: body.model, output: [
    { type: 'reasoning', id: 'rs_native', summary: [{ type: 'summary_text', text: 'Public summary' }], encrypted_content: 'opaque-provider-value' },
    { type: 'message', id: 'msg_native', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'NATIVE_FIXTURE_OK', annotations: [{ type: 'url_citation', url: 'https://example.test/source', title: 'Citation', start_index: 0, end_index: 6 }] }] },
  ], usage: { input_tokens: 11, output_tokens: 7, total_tokens: 18 }, future_response_field: { retained: true } });
  const responseValue = (body: any) => {
    if (JSON.stringify(body.input).includes('NATIVE_TOOL_WORKFLOW') && !body.input?.some((item: any) => item.type === 'function_call_output')) {
      const tools=(body.tools??[]).flatMap((tool:any)=>tool.type==='namespace' ? tool.tools.map((nested:any)=>({...nested,namespace:tool.name})): [tool]);
      const tool=tools.find((tool:any)=>['exec_command','shell_command','shell'].includes(tool.name));
      if (!tool) throw Error('CLI native tool test did not expose a supported read-only command tool.');
      const args=tool.name==='exec_command'?{cmd:"Write-Output 'native-cli-tool-ok'"}:tool.name==='shell'?{command:['powershell','-NoProfile','-Command',"Write-Output 'native-cli-tool-ok'"]}:{command:"Write-Output 'native-cli-tool-ok'"};
      return {...baseResponseValue(body),output:[{type:'function_call',id:'fc_native',call_id:'call_native',name:tool.name,...(tool.namespace?{namespace:tool.namespace}:{}),arguments:JSON.stringify(args),status:'completed'}]};
    }
    return baseResponseValue(body);
  };
  const streamValue = (body: any) => [
    ['response.created', { response: { ...responseValue(body), status: 'in_progress', output: [] } }],
    ['response.future_event', { future_metadata: { retained: true } }],
    ...(responseValue(body).output.some((item: any)=>item.type==='message') ? [['response.output_text.delta', { item_id: 'msg_native', output_index: 1, content_index: 0, delta: 'NATIVE_FIXTURE_OK' }]] : []),
    ['response.output_item.done', { output_index: 0, item: responseValue(body).output[0] }],
    ['response.output_item.done', { output_index: 1, item: responseValue(body).output[1] }],
    ['response.completed', { response: responseValue(body) }],
  ].filter(([type,data])=>type!=='response.output_item.done'||(data as any).item).map(([type, data]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data as object })}\n\n`).join('');
  beforeAll(async () => {
    upstream = createServer(async (request, reply) => {
      let raw = ''; for await (const chunk of request) raw += chunk.toString();
      const body = raw ? JSON.parse(raw) : {};
      if (request.url?.startsWith('/v1/catalog')) { reply.setHeader('content-type', 'application/json'); reply.end('{"models":[{"slug":"fixture-only","future_native_catalog_field":true}],"future_catalog_metadata":7}'); return; }
      seen.push({ path: request.url!, body, raw, authorization: request.headers.authorization, session: request.headers['session-id'] as string | undefined });
      if (mode === '429') { reply.writeHead(429, { 'content-type': 'application/json', 'retry-after': '2', 'x-ratelimit-remaining-tokens': '0' }); reply.end(JSON.stringify({ error: { type: 'rate_limit_error', code: 'insufficient_quota', message: 'Fixture quota exhausted', unknown_error_field: 1 } })); return; }
      if (mode === '401') { reply.writeHead(401, { 'content-type': 'application/json' }); reply.end('{"error":{"code":"invalid_api_key"}}'); return; }
      if (mode === 'redirect') { reply.writeHead(307, { location: 'http://127.0.0.1:1/steal' }); reply.end(); return; }
      if (request.url?.startsWith('/v1/models')) { reply.setHeader('content-type', 'application/json'); reply.setHeader('etag', 'native-fixture'); reply.end(JSON.stringify({ object: 'list', data: [{ id: 'codex-mini-latest', object: 'model' }], future_catalog_field: [1,2] })); return; }
      if (request.url === '/v1/responses/compact') { reply.setHeader('content-type', 'application/json'); reply.end(JSON.stringify({ object: 'response.compaction', output: [{ type: 'compaction', encrypted_content: 'opaque-compaction-fixture' }], future_compact_field: true })); return; }
      if (mode === 'cancel') {
        reply.writeHead(200, { 'content-type': 'text/event-stream' }); reply.write('event: response.created\ndata: {"type":"response.created","response":{"id":"resp_cancel","object":"response"}}\n\n');
        request.socket.once('close', () => { cancelled = true; }); return;
      }
      if (mode === 'network') { reply.writeHead(200, { 'content-type': 'text/event-stream' }); reply.write('event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"partial"}\n\n'); setTimeout(() => reply.destroy(), 30); return; }
      if (body.stream) { reply.writeHead(200, { 'content-type': 'text/event-stream', 'x-ratelimit-remaining-requests': '9' }); const bytes = Buffer.from(streamValue(body)); reply.write(bytes.subarray(0, 53)); setTimeout(() => reply.end(bytes.subarray(53)), 5); }
      else { reply.setHeader('content-type', 'application/json'); reply.end(JSON.stringify(responseValue(body))); }
    });
    upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
    direct = `http://127.0.0.1:${(upstream.address() as any).port}`;
    wsServer = new WebSocketServer({ server: upstream });
    wsServer.on('connection', (socket: any, request: any) => {
      seen.push({ path: 'WS', body: {}, authorization: request.headers.authorization, session: request.headers['session-id'] });
      socket.on('message', (data: Buffer) => {
        const message = JSON.parse(data.toString());
        seen.push({ path: 'WS-message', body: message, authorization: undefined, session: undefined });
        socket.send(JSON.stringify({ type: 'response.created', response: { id: 'resp_ws_fixture', object: 'response' } }));
        socket.send(JSON.stringify({ type: 'response.future_event', echo: message, future_metadata: true }));
        socket.send(JSON.stringify({ type: 'response.completed', response: responseValue(message) }));
      });
    });
    const config = loadConfig({ ...process.env, NODE_ENV: 'test', CODEX_MODE: 'mock', LOG_LEVEL: 'error', NATIVE_ALLOWED_ORIGINS: direct });
    app = (await buildServer({ config })).app;
    const createUser = async () => {
      const password = randomUUID();
      const user = await prisma.user.create({ data: { email: `native-${randomUUID()}@example.test`, name: 'Native test', role: 'MEMBER', passwordHash: await hashPassword(password) } }); users.push(user.id);
      const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: user.email, password } });
      return { user, cookie: String(login.headers['set-cookie']).split(';')[0]! };
    };
    const first = await createUser(); const other = await createUser(); cookie = first.cookie; otherCookie = other.cookie; ownerId = first.user.id;
    legacyAccountId=(await createMockDevAccount(first.user,'Legacy mixed-grant regression',config)).id;
    const createProvider = async (name: string) => {
      const created = await app.inject({ method: 'POST', url: '/api/v1/providers', headers: { cookie }, payload: { name, baseUrl: direct + '/v1', apiKey: upstreamKey, modelCatalogPath: 'catalog' } });
      expect(created.statusCode).toBe(201); return created.json().provider;
    };
    const provider = await createProvider('Native 1'); providerId = provider.id; accountId = provider.accountId;
    secondAccountId = (await createProvider('Native 2')).accountId;
    const createKey = async () => {
      const created = await app.inject({ method: 'POST', url: '/api/v1/api-keys', headers: { cookie }, payload: { name: 'Native inference', accountId, accountIds: [accountId, secondAccountId], routingMode: 'auto' } });
      expect(created.statusCode).toBe(201); return created.json().key;
    };
    key = await createKey(); secondKey = await createKey(); address = await app.listen({ host: '127.0.0.1', port: 0 });
  });
  afterAll(async () => {
    await app?.close();
    wsServer?.close(); upstream?.closeAllConnections(); await new Promise<void>(resolve => upstream.close(() => resolve()));
    await prisma.auditLog.deleteMany({ where: { actorId: { in: users } } }); await prisma.user.deleteMany({ where: { id: { in: users } } }); await prisma.$disconnect();
  });
  const post = (payload: any, extra: Record<string,string> = {}, path = '/responses') => app.inject({ method: 'POST', url: '/v1' + path, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', ...extra }, payload });
  const directPost = (body: any, path = '/responses') => fetch(direct + '/v1' + path, { method: 'POST', headers: { authorization: `Bearer ${upstreamKey}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });

  it('preserves text, unknown request/response fields, usage and JSON metadata against direct upstream', async () => {
    const body = { model: 'codex-mini-latest', input: [{role:'user',content:'compaction'}], conversation: null, unknown_future_option: { nested: ['keep', 42] }, parallel_tool_calls: true };
    const expected = await (await directPost(body)).text();
    const actual = await post(body);
    expect(actual.statusCode).toBe(200); expect(actual.body).toBe(expected);
    expect(seen.at(-1)?.body).toEqual(body); expect(seen.at(-1)?.authorization).toBe(`Bearer ${upstreamKey}`);
    expect(actual.headers['x-nexus-transport']).toBe('native'); expect(actual.body).not.toContain(upstreamKey);
  });
  it('forwards multimodal image/file input and image tool outputs without converting to text', async () => {
    const body = { model: 'codex-mini-latest', input: [
      { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: 'data:image/png;base64,fixture', detail: 'original' }, { type: 'input_file', file_id: 'file_fixture', future_file_option: true }] },
      { type: 'function_call_output', call_id: 'call_image', output: [{ type: 'input_image', image_url: 'https://example.test/image.png' }] },
    ] };
    const actual = await post(body); expect(actual.statusCode).toBe(200); expect(seen.at(-1)?.body).toEqual(body);
  });
  it('preserves original JSON bytes including future numeric values beyond JavaScript precision', async () => {
    const raw = '{ "model":"codex-mini-latest", "input":"Exact JSON", "future_integer":9007199254740993, "future_decimal":0.123456789012345678901 }';
    const result = await post(raw); expect(result.statusCode).toBe(200); expect(seen.at(-1)?.raw).toBe(raw);
  });
  it('preserves web search configuration, citations, parallel tools and multi-turn tool output', async () => {
    const body = { model: 'codex-mini-latest', tools: [{ type: 'web_search', search_context_size: 'high' }, { type: 'function', name: 'lookup', parameters: { type: 'object' } }], parallel_tool_calls: true,
      input: [{ type: 'function_call', name: 'lookup', call_id: 'c1', arguments: '{}' }, { type: 'function_call', name: 'lookup', call_id: 'c2', arguments: '{}' }, { type: 'function_call_output', call_id: 'c1', output: 'first' }, { type: 'function_call_output', call_id: 'c2', output: 'second' }] };
    const actual = await post(body); expect(seen.at(-1)?.body).toEqual(body);
    expect(actual.json().output[1].content[0].annotations[0].type).toBe('url_citation');
  });
  it('retains reasoning settings and encrypted opaque items on the explicitly selected account', async () => {
    const body = { model: 'codex-mini-latest', reasoning: { effort: 'high', summary: 'auto', future_setting: true }, input: [{ type: 'reasoning', encrypted_content: 'opaque-input' }] };
    expect((await post(body)).statusCode).toBe(409);
    const actual = await post(body, { 'x-nexus-account-id': accountId }); expect(actual.statusCode).toBe(200);
    expect(seen.at(-1)?.body).toEqual(body); expect(actual.json().output[0].encrypted_content).toBe('opaque-provider-value');
  });
  it('preserves exact SSE bytes, event ordering and unknown events against direct upstream', async () => {
    const body = { model: 'codex-mini-latest', input: 'Stream', stream: true };
    const expected = await (await directPost(body)).text(); const actual = await post(body);
    expect(actual.body).toBe(expected); expect(actual.headers['content-type']).toBe('text/event-stream');
    expect(actual.headers['x-ratelimit-remaining-requests']).toBe('9');
    expect(actual.body.indexOf('response.future_event')).toBeLessThan(actual.body.indexOf('response.completed'));
  });
  it('passes compacted encrypted windows unchanged and sends automatic compaction settings upstream', async () => {
    const compact = { model: 'codex-mini-latest', input: [{ role: 'user', content: 'long '.repeat(12000) }], future_compact_option: true };
    const expected = await (await directPost(compact, '/responses/compact')).text();
    const actual = await post(compact, {}, '/responses/compact'); expect(actual.body).toBe(expected);
    const body = { model: 'codex-mini-latest', input: actual.json().output, context_management: [{ type: 'compaction', compact_threshold: 10000 }] };
    expect((await post(body, { 'x-nexus-account-id': accountId })).statusCode).toBe(200); expect(seen.at(-1)?.body).toEqual(body);
  });
  it('preserves upstream model/catalog bytes and query extensions without fabricating a Codex catalog', async () => {
    const result = await app.inject({ url: '/v1/models?client_version=native-fixture', headers: { authorization: `Bearer ${key}` } });
    expect(result.json()).toEqual(await (await fetch(direct + '/v1/models')).json()); expect(result.headers.etag).toBe('native-fixture');
    expect(seen.some(item => item.path === '/v1/models?client_version=native-fixture')).toBe(true);
  });
  it('persists affinity across session-manager instances and refuses cross-account/key continuation', async () => {
    await post({ model: 'codex-mini-latest', input: 'Start' }, { 'session-id': 'native-session-fixture' });
    const continued = { model: 'codex-mini-latest', previous_response_id: 'resp_native_fixture', input: 'Next' };
    expect((await post(continued)).statusCode).toBe(200);
    const { NativeSessionManager } = await import('../../apps/api/src/services/native/session-manager.js');
    const stored = await prisma.apiKey.findFirstOrThrow({ where: { ownerId }, orderBy: { createdAt: 'asc' } });
    expect((await new NativeSessionManager().require(stored.id, 'response', 'resp_native_fixture')).accountId).toBe(accountId);
    expect((await post(continued, { 'x-nexus-account-id': secondAccountId })).statusCode).toBe(409);
    expect((await app.inject({ method: 'POST', url: '/v1/responses', headers: { authorization: `Bearer ${secondKey}` }, payload: continued })).statusCode).toBe(404);
    const sessions = await prisma.nativeSession.findMany({ where: { accountId } }); expect(JSON.stringify(sessions)).not.toContain('resp_native_fixture');
    const changed=await app.inject({method:'PATCH',url:`/api/v1/api-keys/${stored.id}/accounts`,headers:{cookie},payload:{accountId:legacyAccountId,accountIds:[accountId,secondAccountId,legacyAccountId],routingMode:'manual'}});
    expect(changed.statusCode).toBe(200);
    const resumed=await post({model:'codex-mini-latest',input:'Original session after default change'},{'session-id':'native-session-fixture'});
    expect(resumed.statusCode).toBe(200); expect(resumed.headers['x-nexus-account-id']).toBe(accountId); expect(resumed.headers['x-nexus-transport']).toBe('native');
    expect((await post(continued)).statusCode).toBe(200);
    const restore=await app.inject({method:'PATCH',url:`/api/v1/api-keys/${stored.id}/accounts`,headers:{cookie},payload:{accountId,accountIds:[accountId,secondAccountId],routingMode:'auto'}}); expect(restore.statusCode).toBe(200);
  });
  it('forwards an explicitly configured native catalog without synthesizing missing model capabilities', async () => {
    const result=await app.inject({url:'/v1/codex/models?client_version=fixture',headers:{authorization:`Bearer ${key}`}});
    expect(result.statusCode).toBe(200); expect(result.body).toBe(await (await fetch(direct+'/v1/catalog?client_version=fixture')).text());
    await prisma.nativeProvider.update({where:{id:providerId},data:{modelCatalogPath:null}});
    expect((await app.inject({url:'/v1/codex/models',headers:{authorization:`Bearer ${key}`}})).statusCode).toBe(501);
    await prisma.nativeProvider.update({where:{id:providerId},data:{modelCatalogPath:'catalog'}});
  });
  it('propagates provider 429 and Retry-After without retrying another account', async () => {
    const before = seen.length; mode = '429';
    const result = await post({ model: 'codex-mini-latest', input: 'Quota' }); mode = 'normal';
    expect(result.statusCode).toBe(429); expect(result.headers['retry-after']).toBe('2'); expect(result.json().error.unknown_error_field).toBe(1); expect(seen.length-before).toBe(1);
    const account = await prisma.codexAccount.findUniqueOrThrow({ where: { id: accountId } }); expect(account.status).toBe('RATE_LIMITED');
    await prisma.codexAccount.update({ where: { id: accountId }, data: { status: 'CONNECTED', rateLimitResetAt: null } });
  });
  it('handles expired credentials and explicit credential rotation without exposing keys', async () => {
    mode = '401'; expect((await post({ model: 'codex-mini-latest', input: 'Auth' })).statusCode).toBe(401); mode = 'normal';
    expect((await prisma.codexAccount.findUniqueOrThrow({ where: { id: accountId } })).status).toBe('REAUTH_REQUIRED');
    const updated = await app.inject({ method: 'PATCH', url: `/api/v1/providers/${providerId}`, headers: { cookie }, payload: { apiKey: upstreamKey } }); expect(updated.statusCode).toBe(200); expect(updated.body).not.toContain(upstreamKey);
    expect((await post({ model: 'codex-mini-latest', input: 'Renewed' })).statusCode).toBe(200);
  });
  it('keeps mixed-grant automatic keys on the selected adapter family instead of treating API credentials as OAuth', async () => {
    await prisma.codexAccount.update({where:{id:legacyAccountId},data:{lastSuccessAt:new Date()}});
    const created=await app.inject({method:'POST',url:'/api/v1/api-keys',headers:{cookie},payload:{name:'Mixed compatibility',accountId:legacyAccountId,accountIds:[accountId,legacyAccountId],routingMode:'auto'}});
    const result=await app.inject({method:'POST',url:'/v1/responses',headers:{authorization:`Bearer ${created.json().key}`},payload:{model:'codex-mini-latest',input:'Legacy regression'}});
    expect(result.statusCode).toBe(200);expect(result.headers['x-nexus-account-id']).toBe(legacyAccountId);expect(result.headers['x-nexus-transport']).toBeUndefined();
    expect((await prisma.codexAccount.findUniqueOrThrow({where:{id:accountId}})).status).toBe('CONNECTED');
  });
  it('refuses credential redirects and arbitrary provider origins, and isolates provider ownership', async () => {
    expect((await app.inject({ method: 'POST', url: '/api/v1/providers', headers: { cookie }, payload: { name: 'SSRF', baseUrl: 'http://169.254.169.254/latest', apiKey: upstreamKey } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'PATCH', url: `/api/v1/providers/${providerId}`, headers: { cookie: otherCookie }, payload: { disabled: true } })).statusCode).toBe(404);
    mode = 'redirect'; const result = await post({ model: 'codex-mini-latest', input: 'Redirect' }); mode = 'normal'; expect(result.statusCode).toBe(502);
    const list = await app.inject({ url: '/api/v1/providers', headers: { cookie } }); expect(list.body).not.toMatch(/encryptedApiKey|sk-native-test/);
  });
  it('closes upstream HTTP inference when the downstream client cancels', async () => {
    mode = 'cancel'; cancelled = false; const controller = new AbortController();
    const result = await fetch(address+'/v1/responses', { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'codex-mini-latest', input: 'Cancel', stream: true }), signal: controller.signal });
    await result.body!.getReader().read(); controller.abort();
    await new Promise(resolve => setTimeout(resolve, 100)); mode = 'normal'; expect(cancelled).toBe(true);
  });
  it('preserves partial output and terminates on network failure without synthetic success or retry', async () => {
    mode = 'network'; const before = seen.length;
    const result = await fetch(address+'/v1/responses', { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'codex-mini-latest', input: 'Disconnect', stream: true }) });
    const reader = result.body!.getReader(); let output = ''; let interrupted = false;
    try { for (;;) { const next = await reader.read(); if (next.done) break; output += new TextDecoder().decode(next.value); } } catch { interrupted = true; }
    mode = 'normal'; expect(output).toContain('partial'); expect(output).not.toContain('response.completed'); expect(interrupted).toBe(true); expect(seen.length-before).toBe(1);
  });
  it('passes WebSocket frames and future events through with native credentials and no JSON rewriting', async () => {
    const connect = async (url: string, secret: string) => { const socket = new WebSocket(url.replace('http','ws')+'/v1/responses', { headers: { authorization: `Bearer ${secret}`, 'session-id': 'ws-native-session' } }); await once(socket,'open'); return socket; };
    const message = { type: 'response.create', model: 'codex-mini-latest', input: [{ type: 'message', role: 'user', content: [{ type: 'input_image', image_url: 'data:image/png;base64,test' }] }], future_ws_option: 7 };
    const exchange = async (socket: any) => { const values: string[]=[]; const completed = new Promise<void>(resolve => socket.on('message',(data: Buffer)=> { values.push(data.toString()); if (JSON.parse(data.toString()).type==='response.completed') resolve(); })); socket.send(JSON.stringify(message)); await completed; socket.close(); await once(socket,'close'); return values; };
    const expected = await exchange(await connect(direct,upstreamKey)); const actual = await exchange(await connect(address,key)); expect(actual).toEqual(expected);
    expect(seen.filter(item=>item.path==='WS').at(-1)?.authorization).toBe(`Bearer ${upstreamKey}`); expect(seen.filter(item=>item.path==='WS-message').at(-1)?.body).toEqual(message);
  });
  it('exposes requested management diagnostics through the official MCP SDK with no provider secret', async () => {
    const token = await app.inject({ method: 'POST', url: '/api/v1/mcp/tokens', headers: { cookie }, payload: { name:'Native diagnostics',scopes:['read','keys:write'] } });
    const client = new Client({ name:'native-compatibility-test',version:'1' });
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(address+'/mcp'), { requestInit: { headers: { authorization:`Bearer ${token.json().secret}` } } }));
      const names = (await client.listTools()).tools.map(tool=>tool.name);
      for (const name of ['gateway_status','provider_list','provider_health','provider_capabilities','account_list','account_status','account_select','quota_status','session_status','compatibility_report','diagnostics']) expect(names).toContain(name);
      for (const name of ['provider_list','session_status','compatibility_report','diagnostics']) { const result=await client.callTool({name,arguments:{}}); expect(result.isError).not.toBe(true); expect(JSON.stringify(result)).not.toMatch(/encryptedApiKey|sk-native-test|opaque-provider-value/); }
      const report=await client.callTool({name:'compatibility_report',arguments:{}}); expect(JSON.stringify(report)).toContain('NOT_VERIFIED');
    } finally { await client.close(); }
  });
  it('discovers models through the native account adapter without invoking App Server', async () => {
    const result = await app.inject({ method: 'POST', url: `/api/v1/accounts/${accountId}/test`, headers: { cookie } });
    expect(result.statusCode).toBe(200);
    const models = await app.inject({ url: `/api/v1/models?accountId=${accountId}`, headers: { cookie } });
    expect(models.json().models[0].modelId).toBe('codex-mini-latest');
    expect(models.json().models[0].capabilities.verification).toBe('NOT_VERIFIED');
  });
  it('stops new WebSocket inference when a Gateway key is revoked', async () => {
    const socket = new WebSocket(address.replace('http','ws')+'/v1/responses', { headers: { authorization: `Bearer ${secondKey}` } });
    const messages: any[] = []; socket.on('message', (data: Buffer) => messages.push(JSON.parse(data.toString())));
    await once(socket, 'open'); socket.send(JSON.stringify({ type:'response.create', model:'codex-mini-latest', input:'First' }));
    for (let attempt=0; attempt<100 && !messages.some(message=>message.type==='response.completed'); attempt++) await new Promise(resolve=>setTimeout(resolve,10));
    expect(messages.some(message=>message.type==='response.completed')).toBe(true);
    const { hashApiKey } = await import('../../apps/api/src/routes/api-keys.js');
    await prisma.apiKey.update({ where:{ keyHash:hashApiKey(secondKey) }, data:{revokedAt:new Date()} });
    const before=seen.filter(item=>item.path==='WS-message').length;
    const closed=once(socket,'close'); socket.send(JSON.stringify({type:'response.create', model:'codex-mini-latest', input:'After revocation'})); const [closeCode] = await closed;
    expect(closeCode).toBe(1008);
    expect(messages.some(message=>message.type==='error' && message.error.message.includes('unavailable'))).toBe(true);
    expect(seen.filter(item=>item.path==='WS-message').length).toBe(before);
  });
  it('compares the unmodified installed Codex CLI directly and through Gateway using a read-only sandbox', async () => {
    const execute = async (url: string, secret: string, prompt = 'Reply NATIVE_FIXTURE_OK.') => {
      const home=await mkdtemp(join(tmpdir(),'nexus-native-cli-'));
      await writeFile(join(home,'config.toml'),`model_provider = "native_fixture"\nmodel = "codex-mini-latest"\nweb_search = "disabled"\n[model_providers.native_fixture]\nname = "Native fixture"\nbase_url = "${url}/v1"\nwire_api = "responses"\nenv_key = "NEXUS_NATIVE_TEST_KEY"\nrequires_openai_auth = false\nsupports_websockets = false\n`);
      try { return await new Promise<{code:number|null;output:string}>((resolve,reject)=>{
        const child=spawn(resolveCodexBinary(process.env.CODEX_BIN_PATH ?? 'codex'),['exec','--skip-git-repo-check','--ephemeral','--sandbox','read-only','--json','-C',home,prompt],{env:{...process.env,CODEX_HOME:home,NEXUS_NATIVE_TEST_KEY:secret},stdio:['ignore','pipe','pipe']});
        let output='';child.stdout.on('data',chunk=>{output+=chunk.toString();});child.stderr.resume();const timer=setTimeout(()=>{child.kill();reject(Error('Native Codex CLI timed out'));},25000);child.on('error',error=>{clearTimeout(timer);reject(error);});child.on('exit',code=>{clearTimeout(timer);resolve({code,output});});
      }); }finally{await rm(home,{recursive:true,force:true,maxRetries:10,retryDelay:200});}
    };
    const directResult=await execute(direct,upstreamKey); const gatewayResult=await execute(address,key);
    expect(directResult.code).toBe(0); expect(gatewayResult.code).toBe(0); expect(directResult.output).toContain('NATIVE_FIXTURE_OK'); expect(gatewayResult.output).toContain('NATIVE_FIXTURE_OK');
    const toolOutcomes: string[]=[];
    for (const [url, secret] of [[direct,upstreamKey],[address,key]]) {
      const result=await execute(url!,secret!,'NATIVE_TOOL_WORKFLOW: use the command tool, then reply NATIVE_FIXTURE_OK.');
      const returned=seen.at(-1)?.body.input?.filter((item:any)=>item.type==='function_call_output')??[];
      expect(result.code).toBe(0); expect(returned.length).toBeGreaterThan(0); expect(result.output).toContain('NATIVE_FIXTURE_OK');
      const blocked=JSON.stringify(returned).includes('blocked by policy');
      if (!blocked) expect(result.output).toContain('native-cli-tool-ok');
      toolOutcomes.push(blocked?'PARTIAL: shell execution blocked by Codex policy; structured error/tool continuation preserved':'PASS: local command executed and output returned');
    }
    expect(toolOutcomes[1]).toBe(toolOutcomes[0]);
    await writeFile('native-cli-policy-result.json',JSON.stringify({direct:toolOutcomes[0],gateway:toolOutcomes[1],sandbox:'read-only',policyChanged:false},null,2));
    expect(seen.filter(item=>Array.isArray(item.body.input)&&item.body.input.some((entry:any)=>entry.type==='function_call_output'&&JSON.stringify(entry).includes('native-cli-tool-ok'))).length).toBeGreaterThanOrEqual(2);
  },60000);
});
