import { beginCheckpoint, checkpointEvent, saveCheckpoint } from '../services/recovery-checkpoint.js';
import { chatTokenUsage, recordTokenUsage, type TokenUsage } from '../services/token-usage.js';
import { randomUUID, createHash } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z, ZodError } from "zod";
import type { AppConfig } from "@nexus/config";
import { normalizeCodexError, type CodexAdapter } from "@nexus/codex-adapter";
import { prisma } from "@nexus/database";
import { redactSecrets } from "@nexus/security";
import { ErrorCode, GatewayError } from "@nexus/shared";
import { toSafeUser } from "@nexus/auth";
import { hashApiKey } from "./api-keys.js";
import {
  getAuthorizedCodexContext,
  markAccountRateLimited,
} from "../services/account-service.js";
import {
  clientTools,
  createResponseRunner,
  prepareLegacyInput,
  prepareLegacyConfiguration,
  type Item,
  type ResponseRunner,
} from "../services/responses-bridge.js";
import type { RequestQueueService } from "../services/queue-service.js";
import {
  InferenceRouter,
  accountEligible,
} from "../services/inference-router.js";
import { NativeResponsesProxy } from "../services/native/responses-proxy.js";
import { nativeWebSocket } from "../services/native/websocket-proxy.js";
import { nativeRequestBodies, nativeRequestAccounts } from "../services/native/protocol.js";
import { affinityError, handoff, hasContinuation, sessionBindings } from '../services/native/affinity.js';

const record = z.record(z.string(), z.unknown());
const responsesSchema = z
  .object({
    model: z.string().min(1).max(200),
    input: z.union([z.string().min(1), z.array(record).min(1)]),
    instructions: z.string().optional().nullable(),
    tools: z.array(record).max(256).optional().default([]),
    stream: z.boolean().optional().default(false),
    reasoning: z
      .object({
        effort: z.string().optional(),
        summary: z.enum(["auto", "concise", "detailed", "none"]).optional(),
      })
      .optional()
      .nullable(),
    previous_response_id: z.string().optional().nullable(),
    store: z.boolean().optional().default(false),
    tool_choice: z.union([z.string(), record]).optional(),
  })
  .passthrough();
const chatSchema = z
  .object({
    model: z.string().min(1).max(200),
    messages: z
      .array(
        z.object({
          role: z.enum(["system", "developer", "user", "assistant", "tool"]),
          content: z
            .union([z.string(), z.array(record)])
            .nullable()
            .optional(),
          tool_call_id: z.string().optional(),
          tool_calls: z.array(record).optional(),
        }),
      )
      .min(1),
    stream: z.boolean().optional().default(false),
    tools: z
      .array(z.object({ type: z.literal("function"), function: record }))
      .optional()
      .default([]),
    n: z.literal(1).optional(),
  })
  .passthrough();
type Credential = {
  id: string;
  accountId: string;
  ownerId: string;
  accountIds: string[];
  automatic: boolean;
  pinnedAccountId?: string;
};
const credentials = new WeakMap<FastifyRequest, Credential>();

function apiError(error: unknown) {
  const status =
    error instanceof GatewayError
      ? error.statusCode
      : error instanceof ZodError
        ? 400
        : 502;
  const message =
    error instanceof ZodError
      ? `Invalid request: ${error.issues.map((issue) => issue.path.join(".") + ": " + issue.message).join("; ")}`
      : error instanceof Error
        ? redactSecrets(error.message)
        : "Gateway request failed.";
  return {
    status,
    body: {
      error: {
        message,
        type:
          status === 401
            ? "authentication_error"
            : status === 429
              ? "rate_limit_error"
              : status < 500
                ? "invalid_request_error"
                : "server_error",
        param: null,
        code:
          error instanceof GatewayError
            ? (error.code === ErrorCode.RATE_LIMITED && ['insufficient_quota', 'usage_limit_reached'].includes(String(error.details?.upstreamCode)) ? String(error.details!.upstreamCode) : error.code)
            : status === 400
              ? "invalid_request"
              : "gateway_error",
      },
    },
  };
}

export function registerCompatibleRoutes(
  app: FastifyInstance,
  deps: {
    config: AppConfig;
    codexAdapter: CodexAdapter;
    queueService: RequestQueueService;
    responseRunner?: ResponseRunner;
  },
): void {
  const { config, codexAdapter, queueService } = deps;
  const run = deps.responseRunner ?? createResponseRunner(config, codexAdapter);
  const router = new InferenceRouter(config, codexAdapter, run);
  const native = new NativeResponsesProxy(config, queueService);
  // Optional response chaining is scoped to the exact API key and expires after
  // 15 minutes. Codex normally sends its complete history with store=false.
  const history = new Map<
    string,
    { keyId: string; accountId: string; expires: number; items: Item[] }
  >();
  const historyCleanup = setInterval(() => {
    native.retained.expire();
    for (const [id, entry] of history)
      if (entry.expires < Date.now()) history.delete(id);
  }, 30_000);
  historyCleanup.unref();
  app.addHook("onClose", async () => {
    clearInterval(historyCleanup);
    history.clear();
    native.retained.clear();
  });
  app.register(
    async (api) => {
      const parseJson = api.getDefaultJsonParser("error", "error");
      api.removeContentTypeParser("application/json");
      api.addContentTypeParser(
        "application/json",
        { parseAs: "buffer" },
        (request, body, done) => {
          if (
            request.headers["content-encoding"] &&
            request.headers["content-encoding"] !== "identity"
          ) {
            done(
              new GatewayError({
                code: ErrorCode.INVALID_REQUEST,
                message:
                  "Compressed request bodies are not supported; send identity JSON encoding.",
                statusCode: 415,
              }),
            );
            return;
          }
          nativeRequestBodies.set(request, body as Buffer);
          parseJson(request, (body as Buffer).toString("utf8"), done);
        },
      );
      api.addHook("onResponse", async (request, reply) => { await saveCheckpoint(request, config.ENCRYPTION_MASTER_KEY, reply.statusCode); });
      api.setErrorHandler(async (error, request, reply) => {
        const converted = apiError(error);
        request.gatewayError = { code: String(converted.body.error.code ?? 'UPSTREAM_ERROR'), message: String(converted.body.error.message).slice(0, 1000) };
        const checkpoint = await saveCheckpoint(request, config.ENCRYPTION_MASTER_KEY, converted.status);
        if (checkpoint) {
          reply.header('X-Nexus-Checkpoint', checkpoint);
          converted.body.error.message += ' Recovery checkpoint ' + checkpoint + ' is available in Dashboard > Sessions.';
        }
        if (error instanceof GatewayError && error.details?.source === 'gateway_capacity') reply.header('Retry-After', '2');
        if (
          error instanceof GatewayError &&
          typeof error.details?.resetAt === "string"
        ) {
          const delay = Math.ceil(
            (new Date(error.details.resetAt).getTime() - Date.now()) / 1000,
          );
          if (Number.isFinite(delay) && delay > 0)
            reply.header("Retry-After", delay);
        }
        reply
          .header("x-request-id", request.id)
          .code(converted.status)
          .send(converted.body);
      });
      api.setNotFoundHandler((_request, reply) =>
        reply.code(404).send({
          error: {
            message: "Unsupported gateway endpoint.",
            type: "invalid_request_error",
            param: null,
            code: "not_found",
          },
        }),
      );
      api.addHook("preHandler", async (request, reply) => {
        const authorization = request.headers.authorization;
        const token =
          typeof authorization === "string" && /^Bearer /i.test(authorization)
            ? authorization.slice(7).trim()
            : "";
        if (!/^sk-nexus-[0-9a-f]{64}$/.test(token))
          throw new GatewayError({
            code: ErrorCode.UNAUTHORIZED,
            message:
              "Provide a gateway API key using Authorization: Bearer <key>.",
            statusCode: 401,
          });
        const key = await prisma.apiKey.findUnique({
          where: { keyHash: hashApiKey(token) },
          include: {
            owner: true,
            account: true,
            allowedAccounts: {
              include: { account: { select: { ownerId: true } } },
            },
          },
        });
        if (
          !key ||
          key.revokedAt ||
          (key.expiresAt && key.expiresAt <= new Date()) ||
          !key.owner.isActive ||
          key.ownerId !== key.account.ownerId ||
          key.allowedAccounts.some(
            (grant) => grant.account.ownerId !== key.ownerId,
          )
        ) {
          throw new GatewayError({
            code: ErrorCode.UNAUTHORIZED,
            message: "Invalid, expired, or revoked gateway API key.",
            statusCode: 401,
          });
        }
        const selected = request.headers["x-nexus-account-id"];
        if (
          selected !== undefined &&
          (typeof selected !== "string" ||
            !key.allowedAccounts.some((grant) => grant.accountId === selected))
        ) {
          throw new GatewayError({
            code: ErrorCode.PERMISSION_DENIED,
            message:
              "This API key is not authorized for the requested ChatGPT account.",
            statusCode: 403,
          });
        }
        const accountId =
          typeof selected === "string" ? selected : key.accountId;
        if (!key.allowedAccounts.some((grant) => grant.accountId === accountId))
          throw new GatewayError({
            code: ErrorCode.PERMISSION_DENIED,
            message:
              "This API key has no grant for its default account. Update its selected accounts in API Keys.",
            statusCode: 403,
          });
        request.authUser = toSafeUser(key.owner);
        credentials.set(request, {
          id: key.id,
          accountId,
          ownerId: key.ownerId,
          accountIds: key.allowedAccounts.map((grant) => grant.accountId),
          automatic: key.routingMode === "auto",
          ...(typeof selected === "string"
            ? { pinnedAccountId: selected }
            : {}),
        });
        await prisma.apiKey.update({
          where: { id: key.id },
          data: { lastUsedAt: new Date() },
        });
      });

      api.get("/models", async (request, reply) => {
        const key = credentials.get(request)!;
        if (await native.handle(request, reply, key, "models")) return reply;
        const automatic = key.automatic && !key.pinnedAccountId;
        const candidates = await prisma.codexAccount.findMany({
          where: {
            ownerId: key.ownerId,
            id: { in: automatic ? key.accountIds : [key.accountId] },
            nativeProvider: { is: null },
          },
        });
        const models = new Map<string, Item>();
        let lastError: unknown;
        for (const account of candidates.filter(
          (account) => !automatic || accountEligible(account),
        )) {
          try {
            const auth = await getAuthorizedCodexContext(
              account.id,
              key.ownerId,
              config,
            );
            for (const model of await codexAdapter.listModels(auth))
              if (!model.isHidden)
                models.set(model.id, {
                  id: model.id,
                  object: "model",
                  created: 0,
                  owned_by: "nexus",
                  capabilities: model.capabilities,
                });
          } catch (error) {
            if (!automatic) throw error;
            lastError = error;
          }
        }
        if (!models.size)
          throw (
            lastError ??
            new GatewayError({
              code: ErrorCode.RATE_LIMITED,
              message: "No eligible account is available.",
              statusCode: 429,
            })
          );
        if (!automatic) reply.header("X-Nexus-Account-Id", key.accountId);
        return { object: "list", data: [...models.values()] };
      });

      api.get('/models/:id', async (request, reply) => {
        const { id } = z.object({ id: z.string().min(1).max(200) }).parse(request.params);
        const key = credentials.get(request)!;
        if (await native.handle(request, reply, key, 'models/' + encodeURIComponent(id))) return reply;
        const accounts = key.automatic && !key.pinnedAccountId ? key.accountIds : [key.accountId];
        for (const accountId of accounts) {
          const auth = await getAuthorizedCodexContext(accountId, key.ownerId, config);
          const model = (await codexAdapter.listModels(auth)).find(model => model.id === id && !model.isHidden);
          if (model) return { id: model.id, object: 'model', created: 0, owned_by: 'nexus', capabilities: model.capabilities };
        }
        throw new GatewayError({ code: ErrorCode.NOT_FOUND, statusCode: 404, message: 'Model not available on the selected authorized accounts.' });
      });

      const execute = async (
        request: FastifyRequest,
        reply: import("fastify").FastifyReply,
        chat: boolean,
      ) => {
        const key = credentials.get(request)!;
        await beginCheckpoint(request, key, config.ENCRYPTION_MASTER_KEY);
        if (!chat && (await native.handle(request, reply, key, "responses")))
          return reply;
        if (
          chat &&
          (await prisma.nativeProvider.count({
            where: { accountId: key.accountId },
          }))
        )
          throw new GatewayError({
            code: ErrorCode.INVALID_REQUEST,
            message:
              "Native providers use Responses; Chat Completions conversion is not enabled.",
            statusCode: 400,
          });
        const parsedChat = chat ? chatSchema.parse(request.body) : null;
        const body = responsesSchema.parse(
          parsedChat
            ? {
                model: parsedChat.model,
                stream: parsedChat.stream,
                tools: parsedChat.tools.map((tool) => ({
                  type: "function",
                  ...tool.function,
                })),
                input: parsedChat.messages.flatMap((message) => {
                  if (message.role === "tool")
                    return [
                      {
                        type: "function_call_output",
                        call_id: message.tool_call_id,
                        output: message.content ?? "",
                      },
                    ];
                  const items: Item[] = [];
                  if (message.content)
                    items.push({
                      type: "message",
                      role: message.role,
                      content: Array.isArray(message.content) ? message.content.map(part => {
                        if (part.type === 'text') return { ...part, type: message.role === 'assistant' ? 'output_text' : 'input_text' };
                        if (part.type === 'image_url') {
                          const image = part.image_url;
                          if (!image || typeof image !== 'object' || Array.isArray(image) || typeof (image as Item).url !== 'string') throw new GatewayError({ code: ErrorCode.INVALID_REQUEST, statusCode: 400, message: 'Chat Completions image_url must contain a url string.' });
                          const reference = image as Item;
                          return { type: 'input_image', image_url: reference.url, ...(reference.detail != null ? { detail: reference.detail } : {}) };
                        }
                        return part;
                      }) : message.content,
                    });
                  for (const call of message.tool_calls ?? [])
                    items.push({
                      type: "function_call",
                      call_id: call.id,
                      ...(call.function as Item),
                    });
                  return items;
                }),
              }
            : request.body,
        );
        if (
          body.tool_choice &&
          body.tool_choice !== "auto" &&
          body.tool_choice !== "none"
        )
          throw new GatewayError({
            code: ErrorCode.INVALID_REQUEST,
            message: "Only auto and none tool_choice are supported.",
            statusCode: 400,
          });
        let items: Item[] =
          typeof body.input === "string"
            ? [{ type: "message", role: "user", content: body.input }]
            : body.input;
        if (body.conversation != null) throw new GatewayError({ code: ErrorCode.INVALID_REQUEST, statusCode: 501, message: 'Upstream conversation IDs require a native Responses provider. The App Server bridge cannot restore that server-side conversation; supply a complete client checkpoint on the original account.' });
        const bridgeScope = (accountId: string) => createHash('sha256').update(JSON.stringify([
          'bridge-v1',key.id,accountId,request.headers['session-id'],request.headers['thread-id']
        ])).digest('hex');
        const protocolBody = request.body as Item;
        if (body.previous_response_id) {
          let previous = history.get(body.previous_response_id);
          if ((!previous || previous.expires < Date.now()) && !chat && body.store) {
            const binding = await native.providers.resolve(key, body, request.headers);
            if (binding.accountId && binding.kinds.has('bridge-response')) {
              const scope = bridgeScope(binding.accountId);
              try {
                const snapshot = await native.history.load(key.id, scope, body.previous_response_id);
                if (snapshot) {
                  native.retained.restore(scope, body.previous_response_id, snapshot);
                  if (native.retained.recover(scope, protocolBody)) {
                    previous = {keyId:key.id,accountId:binding.accountId,expires:Date.now()+60_000,items:snapshot.items};
                  }
                }
              } catch { request.log.warn('bridge_protocol_history_read_unavailable'); }
            }
          }
          if (
            !previous ||
            previous.keyId !== key.id ||
            previous.expires < Date.now()
          )
            throw new GatewayError({
              code: ErrorCode.NOT_FOUND,
              message:
                `Previous response history is unavailable or expired. Send the complete history with its original affinity or use Checkpoint Handoff. ${handoff}`,
              statusCode: 404,
            });
          if (
            !key.accountIds.includes(previous.accountId) ||
            (key.pinnedAccountId &&
              key.pinnedAccountId !== previous.accountId) ||
            (!key.automatic && previous.accountId !== key.accountId)
          )
            throw new GatewayError({
              code: ErrorCode.INVALID_REQUEST,
              message:
                "Continue this response using the same X-Nexus-Account-Id as the previous request.",
              statusCode: 400,
            });
          key.pinnedAccountId = previous.accountId;
          key.accountId = previous.accountId;
          items = [...previous.items, ...items];
        }
        const replayItems = items;
        const prepared = prepareLegacyInput(items, body.tools);
        const configuration = prepareLegacyConfiguration(
          prepared.items,
          body.reasoning,
        );
        items = configuration.items;
        body.reasoning = configuration.reasoning;
        body.tools = body.tool_choice === "none" ? [] : prepared.tools;
        clientTools(body.tools);
        for (const item of items) {
          if (item.type === 'reasoning' && (typeof item.encrypted_content !== 'string' || !item.encrypted_content || typeof item.id !== 'string' || !item.id)) throw new GatewayError({ code: ErrorCode.INVALID_REQUEST, statusCode: 400, message: 'The App Server bridge requires the original upstream reasoning item ID and encrypted_content when rebuilding a conversation. A summary alone is not a complete checkpoint. Restore the original upstream session/account or a complete client checkpoint; no reasoning state was discarded and no tools were repeated.' });
          if ((typeof item.encrypted_content === 'string' && item.type !== 'reasoning') || item.encrypted_function_args != null) throw new GatewayError({ code: ErrorCode.INVALID_REQUEST, statusCode: 501, message: 'Opaque tool/message state requires a native Responses provider. The App Server bridge cannot rename tools or rebuild these items without invalidating their authenticated state.' });
          if (['compaction', 'context_compaction', 'compaction_summary'].includes(String(item.type))) throw new GatewayError({ code: ErrorCode.INVALID_REQUEST, statusCode: 501, message: 'Compaction state requires its original native Responses provider/account. The App Server bridge cannot losslessly expand this checkpoint; no compaction or reasoning data was removed.' });
          if ((!item.type && item.role) || item.type === "message") {
            if (
              !["system", "developer", "user", "assistant"].includes(
                String(item.role),
              )
            )
              throw new GatewayError({
                code: ErrorCode.INVALID_REQUEST,
                message: "Unsupported message role.",
                statusCode: 400,
              });
            if (
              typeof item.content !== "string" &&
              (!Array.isArray(item.content) ||
                item.content.some(
                  (part) =>
                    !part ||
                    !["input_text", "output_text", "text", "input_image"].includes(
                      String((part as Item).type),
                    ),
                ))
            ) {
              throw new GatewayError({
                code: ErrorCode.INVALID_REQUEST,
                message:
                  "The App Server bridge supports text and input_image content; files and audio require a native provider.",
                statusCode: 400,
              });
            }
          } else if (
            ![
              "function_call",
              "function_call_output",
              "custom_tool_call",
              "custom_tool_call_output",
              "reasoning",
            ].includes(String(item.type))
          ) {
            throw new GatewayError({
              code: ErrorCode.INVALID_REQUEST,
              message: `Unsupported input item: ${String(item.type)}.`,
              statusCode: 400,
            });
          }
        }
        for (const item of items) {
          if (!Array.isArray(item.content)) continue;
          for (const part of item.content as Item[]) {
            if (part.type !== 'input_image') continue;
            const url = part.image_url;
            if (typeof url !== 'string' || !url || part.file_id != null) {
              throw new GatewayError({ code: ErrorCode.INVALID_REQUEST, statusCode: 400, message: 'App Server image input requires image_url with an inline data:image/...;base64 URL or HTTPS URL. Provider file_id references require a native Responses provider.' });
            }
            if (!/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\r\n]+$/i.test(url)) {
              let valid = false;
              try { const parsed = new URL(url); valid = parsed.protocol === 'https:' && !parsed.username && !parsed.password; } catch {}
              if (!valid) throw new GatewayError({ code: ErrorCode.INVALID_REQUEST, statusCode: 400, message: 'Image reference must be an inline image data URL or HTTPS URL, not a local filesystem path.' });
            }
            if (part.detail != null && !['auto', 'low', 'high', 'original'].includes(String(part.detail))) throw new GatewayError({ code: ErrorCode.INVALID_REQUEST, statusCode: 400, message: 'Unsupported image detail.' });
          }
        }
        const routingBody = { ...body, input: items };
        const original = await native.providers.resolve(key, routingBody, request.headers);
        if (original.accountId) {
          key.pinnedAccountId = original.accountId;
          key.accountId = original.accountId;
        }
        if (key.automatic && hasContinuation(routingBody) && !original.accountId && !body.previous_response_id) {
          throw affinityError('The original account for this conversation or tool result could not be verified.');
        }
        const handles = sessionBindings(request.headers);
        const bridgeBindings = [...handles, ...handles.map(binding => ({ ...binding, kind: 'bridge-' + binding.kind }))];
        queueService.acquireUserSlot(key.ownerId);
        const controller = new AbortController();
        const disconnect = () => {
          if (!reply.raw.writableEnded) controller.abort();
        };
        reply.raw.on("close", disconnect);
        const untrack = queueService.track(controller);
        const timeout = setTimeout(
          () => controller.abort(),
          config.CODEX_TURN_TIMEOUT_MS,
        );
        const id = `${chat ? "chatcmpl" : "resp"}_${randomUUID().replaceAll("-", "")}`;
        const messageId = `msg_${randomUUID().replaceAll("-", "")}`;
        const created = Math.floor(Date.now() / 1000);
        let sequence = 0;
        let textStarted = false;
        let messageIndex = -1;
        let streamStarted = false;
        let text = "";
        const output: Item[] = [];
        const reasoningParts = new Map<
          string,
          { id: string; index: number; parts: Map<number, string> }
        >();
        let usage: TokenUsage | undefined;
        const response = (status: string, result: Item[] = output) => ({
          id,
          object: "response",
          created_at: created,
          status,
          model: body.model,
          output: result,
          error: null,
          incomplete_details: null,
          usage: usage ?? null,
          parallel_tool_calls: false,
          tool_choice: body.tool_choice ?? "auto",
        });
        const chunk = (delta: Item, finishReason: string | null = null) => ({
          id,
          object: "chat.completion.chunk",
          created,
          model: body.model,
          choices: [{ index: 0, delta, finish_reason: finishReason }],
        });
        const send = (type: string, data: Item) => {
          if (!body.stream || reply.raw.writableEnded || reply.raw.destroyed)
            return;
          if (reply.raw.writableLength > config.STREAM_BUFFER_LIMIT_BYTES) {
            controller.abort();
            reply.raw.destroy();
            return;
          }
          const payload = chat
            ? data
            : { type, sequence_number: sequence++, ...data };
          reply.raw.write(
            `${chat ? "" : `event: ${type}\n`}data: ${JSON.stringify(payload)}\n\n`,
          );
        };
        let heartbeat: ReturnType<typeof setInterval> | undefined;
        const beginStream = (accountId: string) => {
          key.accountId = accountId;
          reply.header("X-Nexus-Account-Id", accountId);
          if (body.stream && !streamStarted) {
            streamStarted = true;
            reply.hijack();
            for (const [name, value] of Object.entries(reply.getHeaders())) {
              if (value !== undefined) reply.raw.setHeader(name, value);
            }
            reply.raw.writeHead(200, {
              "Content-Type": "text/event-stream; charset=utf-8",
              "Cache-Control": "no-cache",
              Connection: "keep-alive",
              "X-Accel-Buffering": "no",
              "x-request-id": request.id,
            });
            heartbeat = setInterval(() => {
              if (!reply.raw.destroyed && !reply.raw.writableEnded)
                reply.raw.write(": keepalive\n\n");
            }, 15_000);
            if (chat) send("", chunk({ role: "assistant", content: "" }));
            else {
              send("response.created", {
                response: response("in_progress", []),
              });
              send("response.in_progress", {
                response: response("in_progress", []),
              });
            }
          }
        };
        const writeText = (delta: string, accountId: string) => {
          beginStream(accountId);
          if (!textStarted) {
            textStarted = true;
            messageIndex = output.length;
            output.push({
              id: messageId,
              type: "message",
              role: "assistant",
              status: "in_progress",
              content: [],
            });
            if (!chat) {
              send("response.output_item.added", {
                output_index: messageIndex,
                item: output[messageIndex],
              });
              send("response.content_part.added", {
                item_id: messageId,
                output_index: messageIndex,
                content_index: 0,
                part: { type: "output_text", text: "", annotations: [] },
              });
            }
          }
          text += delta;
          if (chat) send("", chunk({ content: delta }));
          else
            send("response.output_text.delta", {
              item_id: messageId,
              output_index: messageIndex,
              content_index: 0,
              delta,
            });
        };
        try {
          const routed = await router.run({
            onAccountSelected: async accountId => {
              nativeRequestAccounts.set(request, accountId);
              reply.header('X-Nexus-Transport', 'app-server');
              await native.sessions.bindSession(key.id, accountId, bridgeBindings);
            },
            ownerId: key.ownerId,
            defaultAccountId: key.accountId,
            accountIds: key.accountIds,
            automatic: key.automatic,
            pinnedAccountId: key.pinnedAccountId,
            input: {
              model: body.model,
              instructions: body.instructions ?? undefined,
              input: items,
              tools: body.tools,
              reasoning: body.reasoning ?? undefined,
            },
            signal: controller.signal,
            onText: writeText,
            onReasoning: (event, accountId) => {
              beginStream(accountId);
              if (chat) return;
              let entry = reasoningParts.get(event.itemId);
              if (!entry) {
                entry = {
                  id: event.itemId,
                  index: output.length,
                  parts: new Map(),
                };
                reasoningParts.set(event.itemId, entry);
                output.push({ id: entry.id, type: "reasoning", summary: [] });
                send("response.output_item.added", {
                  output_index: entry.index,
                  item: output[entry.index],
                });
              }
              if (!entry.parts.has(event.summaryIndex))
                send("response.reasoning_summary_part.added", {
                  item_id: entry.id,
                  output_index: entry.index,
                  summary_index: event.summaryIndex,
                  part: { type: "summary_text", text: "" },
                });
              entry.parts.set(
                event.summaryIndex,
                (entry.parts.get(event.summaryIndex) ?? "") + event.delta,
              );
              send("response.reasoning_summary_text.delta", {
                item_id: entry.id,
                output_index: entry.index,
                summary_index: event.summaryIndex,
                delta: event.delta,
              });
            },
          });
          const result = routed.result;
          request.log.info({ requestId: request.id, accountId: routed.accountId, ...(result.protocol ?? {}) }, 'bridge_protocol_summary');
          for (const call of result.calls) if (typeof call.call_id === 'string') await native.sessions.bind(key.id, routed.accountId, 'bridge-tool-call', createHash('sha256').update(call.call_id).digest('hex'));

          usage = result.usage;
          recordTokenUsage(queueService, routed.accountId, id, body.model, 'app-server', usage);
          beginStream(routed.accountId);
          if (controller.signal.aborted)
            throw new GatewayError({
              code: ErrorCode.STREAM_INTERRUPTED,
              message: "Request cancelled or timed out.",
              statusCode: 408,
            });
          if (!text && result.text) writeText(result.text, routed.accountId);
          for (const [upstreamId, entry] of reasoningParts) {
            const summary = [...entry.parts]
              .sort((a, b) => a[0] - b[0])
              .map(([summaryIndex, summaryText]) => {
                const part = { type: "summary_text", text: summaryText };
                send("response.reasoning_summary_text.done", {
                  item_id: entry.id,
                  output_index: entry.index,
                  summary_index: summaryIndex,
                  text: summaryText,
                });
                send("response.reasoning_summary_part.done", {
                  item_id: entry.id,
                  output_index: entry.index,
                  summary_index: summaryIndex,
                  part,
                });
                return part;
              });
            const raw = result.reasoning?.find(item => item.id === upstreamId);
            output[entry.index] = { ...raw, id: entry.id, type: "reasoning", summary };
            send("response.output_item.done", {
              output_index: entry.index,
              item: output[entry.index],
            });
          }
          for (const raw of chat ? [] : (result.reasoning ?? [])) {
            if (reasoningParts.has(String(raw.id)) || typeof raw.encrypted_content !== 'string') continue;
            const item = { ...raw, type: 'reasoning', summary: Array.isArray(raw.summary) ? raw.summary : [], encrypted_content: raw.encrypted_content };
            const index = output.length; output.push(item);
            send('response.output_item.added', { output_index: index, item });
            send('response.output_item.done', { output_index: index, item });
          }
          for (const item of output) if (item.type === 'reasoning' && typeof item.encrypted_content === 'string') {
            await native.sessions.bind(key.id, routed.accountId, 'bridge-reasoning', createHash('sha256').update(item.encrypted_content).digest('hex'));
          }
          if (text) {
            const part = { type: "output_text", text, annotations: [] };
            const message = {
              id: messageId,
              type: "message",
              role: "assistant",
              status: "completed",
              content: [part],
            };
            output[messageIndex] = message;
            if (!chat) {
              send("response.output_text.done", {
                item_id: messageId,
                output_index: messageIndex,
                content_index: 0,
                text,
              });
              send("response.content_part.done", {
                item_id: messageId,
                output_index: messageIndex,
                content_index: 0,
                part,
              });
              send("response.output_item.done", {
                output_index: messageIndex,
                item: message,
              });
            }
          }
          for (const call of result.calls) {
            const index = output.length;
            output.push(call);
            if (chat)
              send(
                "",
                chunk({
                  tool_calls: [
                    {
                      index: index - (text ? 1 : 0),
                      id: call.call_id,
                      type: "function",
                      function: {
                        name: call.name,
                        arguments:
                          call.arguments ??
                          JSON.stringify({ input: call.input }),
                      },
                    },
                  ],
                }),
              );
            else {
              send("response.output_item.added", {
                output_index: index,
                item: {
                  ...call,
                  status: "in_progress",
                  ...(call.type === "custom_tool_call"
                    ? { input: "" }
                    : { arguments: "" }),
                },
              });
              const field =
                call.type === "custom_tool_call"
                  ? "custom_tool_call_input"
                  : "function_call_arguments";
              send(`response.${field}.delta`, {
                item_id: call.id,
                output_index: index,
                delta: call.input ?? call.arguments,
              });
              send(`response.${field}.done`, {
                item_id: call.id,
                output_index: index,
                ...(call.type === "custom_tool_call"
                  ? { input: call.input }
                  : { arguments: call.arguments }),
              });
              send("response.output_item.done", {
                output_index: index,
                item: call,
              });
            }
          }
          queueService.defer(
            "account-success:" + key.accountId,
            () =>
              prisma.codexAccount.update({
                where: { id: key.accountId },
                data: { lastSuccessAt: new Date() },
              }),
            10000,
          );
          checkpointEvent(request, config.ENCRYPTION_MASTER_KEY, "completed", "app-server", output, id);
          if (body.store) {
            for (const [savedId, entry] of history)
              if (entry.expires < Date.now()) history.delete(savedId);
            if (history.size >= 64)
              history.delete(history.keys().next().value!);
            await native.sessions.bind(key.id, routed.accountId, 'bridge-response', id);
            if (!chat) {
              const scope = bridgeScope(routed.accountId);
              const snapshot = native.retained.remember(scope, protocolBody, response('completed'));
              // Bridge has no upstream credential-revision evidence for encrypted items.
              if (snapshot && snapshot.items.every(item => item.type !== 'reasoning' && item.encrypted_content == null && item.encrypted_function_args == null)) {
                const deltaCount = (Array.isArray(protocolBody.input) ? protocolBody.input.length : 1) + output.length;
                try { await native.history.publish(key.id, scope, id, snapshot, body.previous_response_id ?? undefined, deltaCount); }
                catch { request.log.warn('bridge_protocol_history_write_unavailable'); }
              }
            }
            history.set(id, {
              keyId: key.id,
              accountId: key.accountId,
              expires: Date.now() + 15 * 60_000,
              items: [...replayItems, ...output],
            });
          }
          if (body.stream) {
            if (chat) {
              send("", chunk({}, result.calls.length ? "tool_calls" : "stop"));
              if (parsedChat?.stream_options && (parsedChat.stream_options as Item).include_usage === true) send('', { id, object: 'chat.completion.chunk', created, model: body.model, choices: [], usage: chatTokenUsage(usage) });
              reply.raw.write("data: [DONE]\n\n");
            } else
              send("response.completed", { response: response("completed") });
            reply.raw.end();
            return reply;
          }
          if (chat)
            return {
              id,
              object: "chat.completion",
              usage: chatTokenUsage(usage),
              created,
              model: body.model,
              choices: [
                {
                  index: 0,
                  message: {
                    role: "assistant",
                    content: text || null,
                    ...(result.calls.length
                      ? {
                          tool_calls: result.calls.map((call) => ({
                            id: call.call_id,
                            type: "function",
                            function: {
                              name: call.name,
                              arguments: call.arguments,
                            },
                          })),
                        }
                      : {}),
                  },
                  finish_reason: result.calls.length ? "tool_calls" : "stop",
                },
              ],
            };
          return response("completed");
        } catch (error) {
          const failure =
            error instanceof GatewayError || error instanceof ZodError
              ? error
              : normalizeCodexError(error);
          const converted = apiError(failure);
          request.gatewayError = { code: String(converted.body.error.code), message: converted.body.error.message.slice(0, 1000) };
          if (body.stream && streamStarted) {
            const checkpoint = await saveCheckpoint(request, config.ENCRYPTION_MASTER_KEY, converted.status);
            if (checkpoint) converted.body.error.message += " Recovery checkpoint " + checkpoint + " is available in Dashboard > Sessions.";
            if (chat) send("", converted.body);
            else
              send("response.failed", {
                response: {
                  ...response("failed"),
                  error: converted.body.error,
                },
              });
            reply.raw.end();
            return reply;
          }
          throw failure;
        } finally {
          untrack();
          clearTimeout(timeout);
          if (heartbeat) clearInterval(heartbeat);
          reply.raw.off("close", disconnect);
          queueService.releaseUserSlot(key.ownerId);
        }
      };
      api.post(
        "/responses",
        { bodyLimit: config.NATIVE_BODY_LIMIT_BYTES },
        (request, reply) => execute(request, reply, false),
      );
      api.post(
        "/responses/compact",
        { bodyLimit: config.NATIVE_BODY_LIMIT_BYTES },
        async (request, reply) => {
          if (
            await native.handle(
              request,
              reply,
              credentials.get(request)!,
              "responses/compact",
            )
          )
            return reply;
          throw new GatewayError({
            code: ErrorCode.INVALID_REQUEST,
            message:
              "Compaction requires a native Responses provider; App Server bridge cannot compact opaque client state.",
            statusCode: 501,
          });
        },
      );
      api.post('/responses/input_tokens', { bodyLimit: config.NATIVE_BODY_LIMIT_BYTES }, async (request, reply) => {
        if (await native.handle(request, reply, credentials.get(request)!, 'responses/input_tokens')) return reply;
        throw new GatewayError({ code: ErrorCode.INVALID_REQUEST, statusCode: 501, message: 'Exact preflight token counting requires a native provider supporting responses/input_tokens. App Server token usage is reported after inference; no estimate is fabricated.' });
      });
      api.get("/responses", { websocket: true }, (socket, request) =>
        nativeWebSocket(socket, request, credentials.get(request)!, native),
      );
      api.get("/codex/models", async (request, reply) => {
        if (
          await native.handle(
            request,
            reply,
            credentials.get(request)!,
            "codex/models",
          )
        )
          return reply;
        throw new GatewayError({
          code: ErrorCode.INVALID_REQUEST,
          message:
            "Codex-native model catalog is not configured for this adapter.",
          statusCode: 501,
        });
      });
      const byResponseId = async (
        request: FastifyRequest,
        reply: import("fastify").FastifyReply,
        action: "" | "/cancel" | "/input_items" = "",
      ) => {
        const { id } = z
          .object({ id: z.string().regex(/^[a-zA-Z0-9_-]{1,256}$/) })
          .parse(request.params);
        const key = credentials.get(request)!;
        const session = await native.sessions.require(key.id, "response", id);
        if (
          !key.accountIds.includes(session.accountId) ||
          (key.pinnedAccountId && key.pinnedAccountId !== session.accountId)
        )
          throw new GatewayError({
            code: ErrorCode.PERMISSION_DENIED,
            message: "Select the original account to access this response.",
            statusCode: 403,
          });
        if (
          await native.handle(
            request,
            reply,
            {
              ...key,
              accountId: session.accountId,
              pinnedAccountId: session.accountId,
            },
            `responses/${encodeURIComponent(id)}${action}`,
          )
        )
          return reply;
        throw new GatewayError({
          code: ErrorCode.NOT_FOUND,
          message: "Native response provider no longer available.",
          statusCode: 404,
        });
      };
      api.get("/responses/:id", (request, reply) =>
        byResponseId(request, reply),
      );
      api.get("/responses/:id/input_items", (request, reply) => byResponseId(request, reply, "/input_items"));
      api.delete("/responses/:id", (request, reply) =>
        byResponseId(request, reply),
      );
      api.post("/responses/:id/cancel", (request, reply) =>
        byResponseId(request, reply, "/cancel"),
      );
      api.post("/chat/completions", { bodyLimit: config.NATIVE_BODY_LIMIT_BYTES }, (request, reply) =>
        execute(request, reply, true),
      );
    },
    { prefix: "/v1" },
  );
}
