import { checkpointEvent, nativeDiagnostics } from '../recovery-checkpoint.js';
import { readTokenUsage, recordTokenUsage } from '../token-usage.js';
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createHash } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from "fastify";
import type { AppConfig } from "@nexus/config";
import { prisma } from "@nexus/database";
import { ErrorCode, GatewayError, isPersistedReplayRejection, responseReplayUnavailable } from "@nexus/shared";
import type { RequestQueueService } from "../queue-service.js";
import { approvedBaseUrl, upstreamHeaders } from "./authentication-manager.js";
import {
  NativeProviderManager,
  type NativeCredential,
} from "./provider-manager.js";
import { NativeSessionManager } from "./session-manager.js";
import { nativeRequestBodies, nativeRequestAccounts } from "./protocol.js";
import { providerResetAt } from "./monitoring.js";
import { RetainedResponses, inspectReplayError } from './retained-responses.js';
import { ProtocolHistory } from './protocol-history.js';
import { affinityError, conversationId, itemBindings } from './affinity.js';

export class NativeResponsesProxy {
  readonly sessions = new NativeSessionManager();
  readonly providers = new NativeProviderManager(this.sessions);
  readonly retained = new RetainedResponses();
  readonly history: ProtocolHistory;
  constructor(
    readonly config: AppConfig,
    readonly queue: RequestQueueService,
  ) { this.history = new ProtocolHistory(config.ENCRYPTION_MASTER_KEY); }

  async observe(key: NativeCredential, accountId: string, value: unknown) {
    if (!value || typeof value !== "object") return;
    const object = value as Record<string, unknown>;
    const response =
      object.response && typeof object.response === "object"
        ? (object.response as Record<string, unknown>)
        : object;
    if (
      typeof response.id === "string" &&
      (response.object === "response" ||
        String(object.type).startsWith("response."))
    )
      await this.sessions.bind(key.id, accountId, "response", response.id);
    const conversation = conversationId(response.conversation);
    const bindings = itemBindings(Array.isArray(response.output) ? response.output : object.type === 'response.output_item.done' ? [object.item] : [], true);
    if (conversation) bindings.push({ kind: 'conversation', value: conversation });
    if (bindings.length) await this.sessions.bindSession(key.id, accountId, bindings);
    const usage = readTokenUsage(response.usage);
    if (typeof response.id === 'string' && usage) recordTokenUsage(this.queue, accountId, response.id, typeof response.model === 'string' ? response.model : undefined, 'native', usage);

  }

  async handle(
    request: FastifyRequest,
    reply: FastifyReply,
    key: NativeCredential,
    path: string,
  ): Promise<boolean> {
    const body =
      request.body && typeof request.body === "object"
        ? (request.body as Record<string, unknown>)
        : {};
    const stateful = request.method === 'POST' && ['responses', 'responses/compact'].includes(path);
    const resolved = await this.providers.resolve(key, body, stateful ? request.headers : {});
    if ([...resolved.kinds].some(kind => kind.startsWith('bridge-'))) return false;
    const defaultNative = await prisma.nativeProvider.findUnique({
      where: { accountId: resolved.accountId ?? key.accountId },
      select: { id: true },
    });
    if (!defaultNative && !resolved.accountId) return false;
    if (!defaultNative) throw affinityError('The original native provider is no longer configured.');
    const provider = await this.providers.select(key, body, stateful ? request.headers : {}, resolved, stateful);
    if (!provider)
      throw new GatewayError({
        code: ErrorCode.INVALID_REQUEST,
        message:
          "Native session cannot be continued on the App Server adapter.",
        statusCode: 409,
      });
    nativeRequestAccounts.set(request, provider.accountId);
    nativeDiagnostics(request,{provider:provider.id,affinity:resolved.accountId?'pinned':'new'});
    const base = approvedBaseUrl(provider.baseUrl, this.config);
    const recoverableRoute = request.method === 'POST' && path === 'responses';
    const retain = recoverableRoute && body.store !== false && (this.config.NATIVE_REPLAY_RECOVERY_ORIGINS ?? '').split(',').map(value => value.trim()).includes(base.origin);
    // A changed upstream credential/URL invalidates retained provenance.
    const scope = createHash('sha256').update(JSON.stringify([key.id, provider.id, provider.accountId, provider.baseUrl, provider.encryptedApiKey, request.headers['session-id'], request.headers['thread-id']])).digest('hex');
    if (retain && typeof body.previous_response_id === 'string' && !this.retained.has(scope, body.previous_response_id)) {
      try {
        const snapshot = await this.history.load(key.id, scope, body.previous_response_id);
        if (snapshot) this.retained.restore(scope, body.previous_response_id, snapshot);
      } catch { request.log.warn({ transport: 'native' }, 'protocol_history_read_unavailable'); }
    }
    const started = performance.now();
    let firstTextDelta = true;
    if (path === "codex/models") {
      if (!provider.modelCatalogPath)
        throw new GatewayError({
          code: ErrorCode.INVALID_REQUEST,
          message:
            "This provider has no configured Codex-native model catalog. Standard /models is not converted into a fabricated catalog.",
          statusCode: 501,
        });
      path = provider.modelCatalogPath;
    }
    const url = new URL(
      path +
        (request.url.includes("?")
          ? "?" + request.url.split("?").slice(1).join("?")
          : ""),
      base,
    );
    this.queue.acquireUserSlot(key.ownerId);
    const controller = new AbortController();
    const untrack = this.queue.track(controller);
    let idle = setTimeout(
      () => controller.abort(),
      this.config.UPSTREAM_FIRST_BYTE_TIMEOUT_MS,
    );
    const touch = () => {
      clearTimeout(idle);
      idle = setTimeout(
        () => controller.abort(),
        this.config.UPSTREAM_IDLE_TIMEOUT_MS,
      );
      idle.unref();
    };
    const timeout = setTimeout(
      () => controller.abort(),
      this.config.NATIVE_REQUEST_TIMEOUT_MS,
    );
    const disconnect = () => {
      if (!reply.raw.writableEnded) controller.abort();
    };
    reply.raw.once("close", disconnect);
    try {
      const sendUpstream = (payload: Buffer | string | undefined) => fetch(url, {
        method: request.method,
        headers: upstreamHeaders(
          request.headers,
          provider.encryptedApiKey,
          this.config,
        ),
        body: payload,
        signal: controller.signal,
        redirect: "manual",
      });
      let response = await sendUpstream(request.method === 'GET' ? undefined : (nativeRequestBodies.get(request) ?? JSON.stringify(request.body)));
      touch();
      if (recoverableRoute) {
        let inspected = await inspectReplayError(response);
        response = inspected.response;
        if (inspected.message && isPersistedReplayRejection(inspected.message)) {
          let recovered = retain ? this.retained.recover(scope, body) : undefined;
          if (recovered && Buffer.byteLength(JSON.stringify(recovered)) > this.config.NATIVE_BODY_LIMIT_BYTES) recovered = undefined;
          nativeDiagnostics(request,{history:recovered?'complete':'unavailable',upstreamCode:'persisted_replay_rejected'});
          request.log.warn({ transport: 'native', recovery: recovered ? 'full_retained_input' : 'unavailable', attempt: recovered ? 1 : 0 }, 'upstream_replay_rejected');
          await response.body?.cancel();
          if (!recovered || controller.signal.aborted) throw responseReplayUnavailable('native');
          // Explicit HTTP 400 replay rejection: no model output was accepted.
          // Keep the same selected provider/auth/session and never re-run tools here.
          checkpointEvent(request,this.config.ENCRYPTION_MASTER_KEY,'retry','native');
          response = await sendUpstream(JSON.stringify(recovered));
          touch();
          inspected = await inspectReplayError(response);
          response = inspected.response;
          if (inspected.message && isPersistedReplayRejection(inspected.message)) {
            await response.body?.cancel();
            throw responseReplayUnavailable('native');
          }
          reply.header('X-Nexus-Replay-Recovery', 'full-retained-input');
        }
      }
      touch();
      if (
        response.status >= 300 &&
        response.status < 400 &&
        response.status !== 304
      ) {
        await response.body?.cancel();
        throw new GatewayError({
          code: ErrorCode.CODEX_UNAVAILABLE,
          message:
            "Upstream redirect refused; configure the final approved API base URL.",
          statusCode: 502,
        });
      }
      const rateLimits = Object.fromEntries(
        [...response.headers].filter(
          ([name, value]) =>
            /^x-ratelimit-(limit|remaining|reset)-/.test(name) &&
            value.length <= 100 &&
            /^(?:[\d.]+(?:ms|s|m|h|d)?\s*)+$/.test(value),
        ),
      );
      this.queue.defer(
        "provider-health:" + provider.id,
        () =>
          prisma.nativeProvider.update({
            where: { id: provider.id },
            data: {
              health: {
                checkedAt: new Date().toISOString(),
                status: response.status,
                rateLimits,
                quotaAvailable: Object.keys(rateLimits).length > 0,
              },
            },
          }),
        1000,
      );
      if (response.status === 429) {
        const reset = providerResetAt(response.headers);
        await prisma.codexAccount.update({
          where: { id: provider.accountId },
          data: {
            status: "RATE_LIMITED",
            rateLimitResetAt:
              reset && Number.isFinite(reset.getTime()) ? reset : null,
            lastErrorCode: "RATE_LIMITED",
          },
        });
      } else if (response.status === 401) {
        await prisma.codexAccount.update({
          where: { id: provider.accountId },
          data: { status: "REAUTH_REQUIRED", lastErrorCode: "UNAUTHORIZED" },
        });
      }
      reply
        .code(response.status)
        .header("X-Nexus-Account-Id", provider.accountId)
        .header("X-Nexus-Transport", "native");
      for (const [name, value] of response.headers)
        if (
          !name.startsWith("x-nexus-") &&
          ![
            "set-cookie",
            "connection",
            "transfer-encoding",
            "content-encoding",
            "content-length",
            "www-authenticate",
            "location",
          ].includes(name)
        )
          reply.header(name, value);
      reply
        .header("Cache-Control", "no-store")
        .header("X-Accel-Buffering", "no");
      if (!response.body) {
        reply.send();
        return true;
      }
      const sse = response.headers
        .get("content-type")
        ?.includes("text/event-stream");
      const json =
        response.ok && response.headers.get("content-type")?.includes("json");
      let pending = "";
      nativeDiagnostics(request,{transport:sse?'sse':'http'});
      let retainedJson = '';
      let retainedJsonBytes = 0;
      let retainedJsonOverflow = false;
      const decoder = new TextDecoder();
      const inspect = async (value: unknown) => {
        const event = value as Record<string, unknown> | null;
        const observed = (event?.response ?? event) as Record<string,unknown> | null;
        if (observed && ['completed','incomplete','failed'].includes(String(observed.status))) {
          checkpointEvent(request,this.config.ENCRYPTION_MASTER_KEY,String(observed.status),'native',observed.output,observed.id);
        }
        if (retain && value && typeof value === 'object') {
          const object = value as Record<string, unknown>;
          const completed = object.response && typeof object.response === 'object' ? object.response : object;
          const terminal = completed as Record<string, unknown>;
          const snapshot = this.retained.remember(scope, body, terminal);
          if (snapshot) {
            const deltaCount = (Array.isArray(body.input) ? body.input.length : 1) + (terminal.output as unknown[]).length;
            try { await this.history.publish(key.id, scope, String(terminal.id), snapshot, typeof body.previous_response_id === 'string' ? body.previous_response_id : undefined, deltaCount); }
            catch { request.log.warn({ transport: 'native' }, 'protocol_history_write_unavailable'); }
          }
        }
        return this.observe(key, provider.accountId, value);
      };
      let observations = Promise.resolve();
      const enqueue = (value: unknown) => { observations = observations.then(() => inspect(value)); };
      const identifiers = new ResponseIdentifierObserver(enqueue);
      const observer = new Transform({
        transform: (chunk, _encoding, callback) => {
          touch();
          // Preserve original bytes and record continuation IDs before exposing them.
          if (sse) {
            pending += decoder.decode(chunk, { stream: true });
            const events = pending.split(/\r?\n\r?\n/);
            pending = events.pop() ?? "";
            if (pending.length > this.config.NATIVE_BODY_LIMIT_BYTES) {
              callback(
                new Error("Upstream SSE event exceeds configured limit."),
              );
              return;
            }
            for (const event of events) {
              if (firstTextDelta && event.includes('response.output_text.delta')) {
                const data=event.split(/\r?\n/).filter(line=>line.startsWith('data:')).map(line=>line.slice(5)).join('\n');
                try {
                  const delta=JSON.parse(data);
                  if(delta.type==='response.output_text.delta' && typeof delta.delta==='string' && delta.delta.length) {
                    firstTextDelta=false;
                    nativeDiagnostics(request,{firstTextDeltaMs:Math.round(performance.now()-started)});
                  }
                } catch { /* Unknown events pass through unchanged. */ }
              }
              if (
                !event.includes("response.created") &&
                !event.includes("response.completed") &&
                !event.includes("response.incomplete") &&
                !event.includes("response.failed") &&
                !event.includes("response.output_item.done")
              )
                continue;
              const data = event
                .split(/\r?\n/)
                .filter((line) => line.startsWith("data:"))
                .map((line) => line.slice(5).trimStart())
                .join("\n");
              try {
                enqueue(JSON.parse(data));
              } catch {
                /* Unknown events remain byte-for-byte intact. */
              }
            }
          } else if (json) {
            const decoded = decoder.decode(chunk, { stream: true });
            if (stateful && !retainedJsonOverflow) {
              retainedJsonBytes += chunk.length;
              if (retainedJsonBytes > 2 * 1024 * 1024) { retainedJson = ''; retainedJsonOverflow = true; }
              else retainedJson += decoded;
            }
            identifiers.feed(decoded);
          }
          observations.then(() => callback(null, chunk), callback);
        },
        flush: callback => {
          if (stateful && json && !retainedJsonOverflow) {
            retainedJson += decoder.decode();
            try { enqueue(JSON.parse(retainedJson)); } catch { /* Incomplete body cannot be retained. */ }
          }
          observations.then(() => callback(), callback);
        },
      });
      for (const [name, value] of Object.entries(reply.getHeaders()))
        if (value !== undefined) reply.raw.setHeader(name, value);
      reply.hijack();
      reply.raw.statusCode = response.status;
      await pipeline(
        Readable.fromWeb(response.body as never),
        observer,
        reply.raw,
        { signal: controller.signal },
      );
      if (response.ok)
        this.queue.defer(
          "account-success:" + provider.accountId,
          () =>
            prisma.codexAccount.update({
              where: { id: provider.accountId },
              data: { lastSuccessAt: new Date() },
            }),
          10000,
        );
      return true;
    } catch (error) {
      this.queue.defer("provider-health:" + provider.id, () =>
        prisma.nativeProvider.update({
          where: { id: provider.id },
          data: {
            health: {
              checkedAt: new Date().toISOString(),
              phase: error instanceof GatewayError && error.details?.source === 'upstream_replay' ? 'replay_rejected' : 'transport_interrupted',
              aborted: controller.signal.aborted,
            },
          },
        }),
      );
      if (reply.raw.headersSent || reply.raw.destroyed) {
        reply.raw.destroy();
        return true;
      }
      if (error instanceof GatewayError) throw error;
      throw new GatewayError({
        code: ErrorCode.CODEX_UNAVAILABLE,
        message: controller.signal.aborted
          ? "Native upstream request cancelled or timed out."
          : "Native upstream connection failed. No retry or account switch was performed.",
        statusCode: controller.signal.aborted ? 504 : 502,
      });
    } finally {
      controller.abort();
      untrack();
      clearTimeout(idle);
      clearTimeout(timeout);
      reply.raw.off("close", disconnect);
      this.queue.releaseUserSlot(key.ownerId);
    }
  }
}

// Retain only bounded top-level JSON string tokens, never the response body.
class ResponseIdentifierObserver {
  private depth = 0;
  private quoted = false;
  private escaped = false;
  private token = "";
  private key = "";
  private expectKey = false;
  private isKey = false;
  private id?: string;
  private object?: string;
  private bound = false;
  private usageText = '';
  private collectingUsage = false;
  private usage?: unknown;
  private model?: string;
  constructor(private readonly observed: (value: unknown) => void) {}
  feed(chunk: string) {

    for (const char of chunk) {
      if (!this.quoted && this.depth === 1 && this.key === 'usage' && char === '{') { this.collectingUsage = true; this.usageText = ''; }
      if (this.collectingUsage) {
        this.usageText += char;
        if (this.usageText.length > 16384) { this.collectingUsage = false; this.usageText = ''; }
      }
      if (this.quoted) {
        if (this.escaped) {
          this.escaped = false;
          if (this.token.length <= 2048) this.token += char;
          continue;
        }
        if (char === "\\") {
          this.escaped = true;
          if (this.token.length <= 2048) this.token += char;
          continue;
        }
        if (char !== '"') {
          if (this.token.length <= 2048) this.token += char;
          continue;
        }
        this.quoted = false;
        if (this.depth === 1 && this.token.length <= 2048) {
          let value: string;
          try {
            value = JSON.parse('"' + this.token + '"');
          } catch {
            continue;
          }
          if (this.isKey) {
            this.key = value;
            this.expectKey = false;
          } else if (this.key === "id") this.id = value;
          else if (this.key === "object") this.object = value;
          else if (this.key === "model") this.model = value;
          if (this.id && this.object === "response" && !this.bound) {
            this.bound = true;
            this.observed({ id: this.id, object: this.object, model: this.model, usage: this.usage });
          }
        }
      } else if (char === '"') {
        this.quoted = true;
        this.token = "";
        this.isKey = this.depth === 1 && this.expectKey;
      } else if (char === "{" || char === "[") {
        this.depth++;
        if (this.depth === 1 && char === "{") this.expectKey = true;
      } else if (char === "}" || char === "]") {
        this.depth--;
        if (this.collectingUsage && this.depth === 1) {
          this.collectingUsage = false;
          try { this.usage = JSON.parse(this.usageText); } catch {}
          this.usageText = '';
          if (this.id) this.observed({ id: this.id, object: this.object, model: this.model, usage: this.usage });
        }
      }
      else if (char === "," && this.depth === 1) {
        this.expectKey = true;
        this.key = "";
      }
    }
  }
}
