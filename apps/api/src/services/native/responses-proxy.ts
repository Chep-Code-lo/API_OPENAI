import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AppConfig } from '@nexus/config';
import { prisma } from '@nexus/database';
import { ErrorCode, GatewayError } from '@nexus/shared';
import type { RequestQueueService } from '../queue-service.js';
import { approvedBaseUrl, upstreamHeaders } from './authentication-manager.js';
import { NativeProviderManager, type NativeCredential } from './provider-manager.js';
import { NativeSessionManager } from './session-manager.js';
import { nativeRequestBodies, nativeRequestAccounts } from './protocol.js';
import { providerResetAt } from './monitoring.js';

export class NativeResponsesProxy {
  readonly sessions = new NativeSessionManager();
  readonly providers = new NativeProviderManager(this.sessions);
  constructor(readonly config: AppConfig, readonly queue: RequestQueueService) {}

  async observe(key: NativeCredential, accountId: string, value: unknown) {
    if (!value || typeof value !== 'object') return;
    const object = value as Record<string, unknown>;
    const response = object.response && typeof object.response === 'object' ? object.response as Record<string, unknown> : object;
    if (typeof response.id === 'string' && (response.object === 'response' || String(object.type).startsWith('response.'))) await this.sessions.bind(key.id, accountId, 'response', response.id);
  }

  async handle(request: FastifyRequest, reply: FastifyReply, key: NativeCredential, path: string): Promise<boolean> {
    const body = request.body && typeof request.body === 'object' ? request.body as Record<string, unknown> : {};
    const defaultNative = await prisma.nativeProvider.findUnique({ where: { accountId: key.accountId }, select: { id: true } });
    const previousNative = typeof body.previous_response_id === 'string' ? await this.sessions.lookup(key.id, 'response', body.previous_response_id) : null;
    let hasNativeSession = false;
    for (const name of ['session-id', 'thread-id']) if (typeof request.headers[name] === 'string' && await this.sessions.lookup(key.id, name, request.headers[name] as string)) hasNativeSession = true;
    if (!defaultNative && !previousNative && !hasNativeSession) return false;
    const provider = await this.providers.select(key, body, request.headers);
    if (!provider) throw new GatewayError({ code: ErrorCode.INVALID_REQUEST, message: 'Native session cannot be continued on the App Server adapter.', statusCode: 409 });
    nativeRequestAccounts.set(request, provider.accountId);
    const base = approvedBaseUrl(provider.baseUrl, this.config);
    if (path === 'codex/models') {
      if (!provider.modelCatalogPath) throw new GatewayError({ code: ErrorCode.INVALID_REQUEST, message: 'This provider has no configured Codex-native model catalog. Standard /models is not converted into a fabricated catalog.', statusCode: 501 });
      path = provider.modelCatalogPath;
    }
    const url = new URL(path + (request.url.includes('?') ? '?' + request.url.split('?').slice(1).join('?') : ''), base);
    this.queue.acquireUserSlot(key.ownerId);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.config.NATIVE_REQUEST_TIMEOUT_MS);
    const disconnect = () => { if (!reply.raw.writableEnded) controller.abort(); };
    reply.raw.once('close', disconnect);
    try {
      const response = await fetch(url, {
        method: request.method, headers: upstreamHeaders(request.headers, provider.encryptedApiKey, this.config),
        body: request.method === 'GET' ? undefined : nativeRequestBodies.get(request) ?? JSON.stringify(request.body),
        signal: controller.signal, redirect: 'manual',
      });
      if (response.status >= 300 && response.status < 400 && response.status !== 304) {
        await response.body?.cancel();
        throw new GatewayError({ code: ErrorCode.CODEX_UNAVAILABLE, message: 'Upstream redirect refused; configure the final approved API base URL.', statusCode: 502 });
      }
      const rateLimits = Object.fromEntries([...response.headers].filter(([name, value]) => /^x-ratelimit-(limit|remaining|reset)-/.test(name) && value.length <= 100 && /^(?:[\d.]+(?:ms|s|m|h|d)?\s*)+$/.test(value)));
      await prisma.nativeProvider.update({ where: { id: provider.id }, data: { health: { checkedAt: new Date().toISOString(), status: response.status, rateLimits, quotaAvailable: Object.keys(rateLimits).length > 0 } } });
      if (response.status === 429) {
        const reset = providerResetAt(response.headers);
        await prisma.codexAccount.update({ where: { id: provider.accountId }, data: { status: 'RATE_LIMITED', rateLimitResetAt: reset && Number.isFinite(reset.getTime()) ? reset : null, lastErrorCode: 'RATE_LIMITED' } });
      } else if (response.status === 401) {
        await prisma.codexAccount.update({ where: { id: provider.accountId }, data: { status: 'REAUTH_REQUIRED', lastErrorCode: 'UNAUTHORIZED' } });
      }
      reply.code(response.status).header('X-Nexus-Account-Id', provider.accountId).header('X-Nexus-Transport', 'native');
      for (const [name, value] of response.headers) if (!name.startsWith('x-nexus-') && !['set-cookie', 'connection', 'transfer-encoding', 'content-encoding', 'content-length', 'www-authenticate', 'location'].includes(name)) reply.header(name, value);
      reply.header('Cache-Control', 'no-store').header('X-Accel-Buffering', 'no');
      if (!response.body) { reply.send(); return true; }
      const sse = response.headers.get('content-type')?.includes('text/event-stream');
      if (!sse) {
        // Bounded inspection, original bytes returned. No unknown JSON fields are discarded.
        const chunks: Uint8Array[] = []; let size = 0;
        for await (const chunk of Readable.fromWeb(response.body as never)) {
          size += chunk.length;
          if (size > this.config.NATIVE_BODY_LIMIT_BYTES) { controller.abort(); throw new GatewayError({ code: ErrorCode.CODEX_UNAVAILABLE, message: 'Upstream non-streaming response exceeds the configured body limit.', statusCode: 502 }); }
          chunks.push(chunk);
        }
        const buffer = Buffer.concat(chunks);
        if (response.ok && response.headers.get('content-type')?.includes('json')) { let parsed; try { parsed = JSON.parse(buffer.toString()); } catch {} if (parsed) await this.observe(key, provider.accountId, parsed); }
        reply.send(buffer);
      } else {
        let pending = '';
        const decoder = new TextDecoder();
        const observer = new Transform({ transform: (chunk, _encoding, callback) => {
          pending += decoder.decode(chunk, { stream: true });
          const events = pending.split(/\r?\n\r?\n/); pending = events.pop() ?? '';
          if (pending.length > this.config.NATIVE_BODY_LIMIT_BYTES) { callback(new Error('Upstream SSE event exceeds configured limit.')); return; }
          const inspect = async () => {
            for (const event of events) {
              const data = event.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
              let parsed; try { parsed = JSON.parse(data); } catch { continue; }
              await this.observe(key, provider.accountId, parsed);
            }
          };
          void inspect().then(() => callback(null, chunk), error => callback(error));
        } });
        for (const [name, value] of Object.entries(reply.getHeaders())) if (value !== undefined) reply.raw.setHeader(name, value);
        reply.hijack(); reply.raw.statusCode = response.status;
        await pipeline(Readable.fromWeb(response.body as never), observer, reply.raw, { signal: controller.signal });
      }
      if (response.ok) await prisma.codexAccount.update({ where: { id: provider.accountId }, data: { lastSuccessAt: new Date() } });
      return true;
    } catch (error) {
      await prisma.nativeProvider.update({ where: { id: provider.id }, data: { health: { checkedAt: new Date().toISOString(), phase: 'transport_interrupted', aborted: controller.signal.aborted } } }).catch(() => {});
      if (reply.raw.headersSent || reply.raw.destroyed) { reply.raw.destroy(); return true; }
      if (error instanceof GatewayError) throw error;
      throw new GatewayError({ code: ErrorCode.CODEX_UNAVAILABLE, message: controller.signal.aborted ? 'Native upstream request cancelled or timed out.' : 'Native upstream connection failed. No retry or account switch was performed.', statusCode: controller.signal.aborted ? 504 : 502 });
    } finally { clearTimeout(timeout); reply.raw.off('close', disconnect); this.queue.releaseUserSlot(key.ownerId); }
  }
}
