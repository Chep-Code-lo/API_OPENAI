import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { hasMinimumRole } from "@nexus/auth";
import type { CodexAdapter } from "@nexus/codex-adapter";
import type { AppConfig } from "@nexus/config";
import { prisma } from "@nexus/database";
import {
  createThreadSchema,
  createTurnSchema,
  ErrorCode,
  GatewayError,
  UserRole,
} from "@nexus/shared";
import { requireAuth } from "../middleware/auth.js";
import {
  getAuthorizedCodexContext,
  getIsolatedWorkspacePath,
  markAccountRateLimited,
} from "../services/account-service.js";
import { circuitForAccount } from "../services/circuit-breaker.js";
import type { RequestQueueService } from "../services/queue-service.js";

const activeTurnControllers = new Map<
  string,
  {
    controller: AbortController;
    accountId: string;
    threadExternalId: string;
    ownerId: string;
  }
>();

export function registerThreadRoutes(
  app: FastifyInstance,
  deps: {
    config: AppConfig;
    codexAdapter: CodexAdapter;
    queueService: RequestQueueService;
  },
): void {
  const { config, codexAdapter, queueService } = deps;

  app.get("/api/v1/threads", { preHandler: requireAuth }, async (request) => {
    const isAdmin = hasMinimumRole(
      request.authUser!.role as UserRole,
      UserRole.ADMIN,
    );
    const threads = await prisma.codexThread.findMany({
      where: isAdmin ? {} : { ownerId: request.authUser!.id },
      include: {
        account: {
          select: {
            id: true,
            label: true,
            status: true,
            subscriptionPlan: true,
          },
        },
        _count: { select: { turns: true } },
      },
      orderBy: { updatedAt: "desc" },
      take: 50,
    });
    return { threads };
  });

  app.post(
    "/api/v1/threads",
    { preHandler: requireAuth },
    async (request, reply) => {
      const body = createThreadSchema.parse(request.body);
      const authCtx = await getAuthorizedCodexContext(
        body.accountId,
        request.authUser!.id,
        config,
      );
      const workspacePath = getIsolatedWorkspacePath(
        config,
        request.authUser!.id,
        body.accountId,
      );

      const selectedModel =
        body.modelId ?? (await codexAdapter.listModels(authCtx))[0]?.id;
      if (!selectedModel)
        throw new GatewayError({
          code: ErrorCode.UNSUPPORTED_MODEL,
          statusCode: 400,
          message: "Select a model discovered for this account.",
        });
      const started = await codexAdapter.startThread(authCtx, {
        title: body.title,
        modelId: selectedModel,
      });

      const thread = await prisma.codexThread.create({
        data: {
          ownerId: request.authUser!.id,
          accountId: body.accountId,
          externalId: started.threadId,
          title: body.title ?? "New Codex Session",
          workspacePath,
          defaultModelId: selectedModel,
        },
        include: {
          account: {
            select: {
              id: true,
              label: true,
              status: true,
              subscriptionPlan: true,
            },
          },
        },
      });

      return reply.code(201).send({ thread });
    },
  );

  app.get(
    "/api/v1/threads/:id",
    { preHandler: requireAuth },
    async (request) => {
      const { id } = request.params as { id: string };
      const thread = await prisma.codexThread.findUnique({
        where: { id },
        include: {
          account: {
            select: {
              id: true,
              label: true,
              status: true,
              subscriptionPlan: true,
            },
          },
          turns: { orderBy: { createdAt: "desc" }, take: 50 },
        },
      });

      if (!thread) {
        throw new GatewayError({
          code: ErrorCode.NOT_FOUND,
          message: "Thread not found.",
          statusCode: 404,
        });
      }

      const isAdmin = hasMinimumRole(
        request.authUser!.role as UserRole,
        UserRole.ADMIN,
      );
      if (thread.ownerId !== request.authUser!.id && !isAdmin) {
        throw new GatewayError({
          code: ErrorCode.PERMISSION_DENIED,
          message: "Access denied.",
          statusCode: 403,
        });
      }

      return { thread: { ...thread, turns: [...thread.turns].reverse() } };
    },
  );

  app.post(
    "/api/v1/threads/:id/turns",
    { preHandler: requireAuth },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const body = createTurnSchema.parse(request.body);
      const wantsStream =
        request.headers.accept?.includes("text/event-stream") ||
        (request.query as { stream?: string }).stream === "true";

      const thread = await prisma.codexThread.findUnique({ where: { id } });
      if (!thread) {
        throw new GatewayError({
          code: ErrorCode.NOT_FOUND,
          message: "Thread not found.",
          statusCode: 404,
        });
      }
      if (thread.ownerId !== request.authUser!.id) {
        throw new GatewayError({
          code: ErrorCode.PERMISSION_DENIED,
          message: "You may only execute turns in your own threads.",
          statusCode: 403,
        });
      }

      const codexCircuitBreaker = circuitForAccount(thread.accountId);
      if (!codexCircuitBreaker.canExecute()) {
        throw new GatewayError({
          code: ErrorCode.CODEX_UNAVAILABLE,
          message:
            "Codex service circuit breaker is OPEN due to repeated failures.",
          statusCode: 503,
          retryable: true,
          suggestedAction:
            "Wait 30 seconds for circuit recovery and check System Health.",
        });
      }

      const authCtx = await getAuthorizedCodexContext(
        thread.accountId,
        request.authUser!.id,
        config,
      );
      const modelId =
        body.modelId ??
        thread.defaultModelId ??
        (await codexAdapter.listModels(authCtx))[0]?.id;
      if (!modelId)
        throw new GatewayError({
          code: ErrorCode.UNSUPPORTED_MODEL,
          statusCode: 400,
          message: "No model is available for this account.",
        });
      const turnId = randomUUID();
      const jobId = randomUUID();

      queueService.acquireUserSlot(request.authUser!.id);

      let turn;
      try {
        turn = await prisma.$transaction(async (tx) => {
          const created = await tx.codexTurn.create({
            data: {
              id: turnId,
              threadId: thread.id,
              modelId,
              prompt: body.prompt,
              status: "STREAMING",
              startedAt: new Date(),
            },
          });
          await tx.job.create({
            data: {
              id: jobId,
              userId: request.authUser!.id,
              accountId: thread.accountId,
              threadId: thread.id,
              turnId: created.id,
              queueName: "direct",
              status: "ACTIVE",
              startedAt: new Date(),
              idempotencyKey: body.idempotencyKey,
            },
          });
          return created;
        });
      } catch (error) {
        queueService.releaseUserSlot(request.authUser!.id);
        throw error;
      }

      const controller = new AbortController();
      const disconnect = () => {
        if (!reply.raw.writableEnded) controller.abort();
      };
      reply.raw.once("close", disconnect);
      const untrack = queueService.track(controller);
      const externalThreadId = thread.externalId ?? thread.id;
      activeTurnControllers.set(turn.id, {
        controller,
        accountId: thread.accountId,
        threadExternalId: externalThreadId,
        ownerId: request.authUser!.id,
      });

      const startTime = Date.now();

      if (wantsStream) {
        reply.hijack();
        reply.raw.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Request-Id": request.id,
        });

        const sendSse = (event: string, data: unknown) => {
          if (!reply.raw.writableEnded && !reply.raw.destroyed) {
            if (reply.raw.writableLength > config.STREAM_BUFFER_LIMIT_BYTES) {
              controller.abort();
              reply.raw.destroy();
              return;
            }
            reply.raw.write(
              `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
            );
          }
        };

        sendSse("turn.created", {
          turnId: turn.id,
          threadId: thread.id,
          modelId,
        });

        try {
          const result = await codexAdapter.runTurn(
            authCtx,
            {
              threadId: externalThreadId,
              prompt: body.prompt,
              modelId,
              turnId: turn.id,
            },
            (ev) => {
              sendSse(ev.type, ev);
            },
            controller.signal,
          );

          const latencyMs = Date.now() - startTime;
          codexCircuitBreaker.recordSuccess();

          await prisma.$transaction([
            prisma.codexTurn.update({
              where: { id: turn.id },
              data: {
                externalId: result.turnId,
                responseText: result.fullText,
                status:
                  result.status === "interrupted" ? "INTERRUPTED" : "COMPLETED",
                latencyMs,
                completedAt: new Date(),
              },
            }),
            prisma.job.update({
              where: { id: jobId },
              data: {
                status:
                  result.status === "interrupted" ? "CANCELLED" : "COMPLETED",
                completedAt: new Date(),
              },
            }),
            prisma.codexAccount.update({
              where: { id: thread.accountId },
              data: { status: "AVAILABLE", lastSuccessAt: new Date() },
            }),
          ]);

          sendSse("done", {
            turnId: turn.id,
            status: result.status,
            latencyMs,
          });
          reply.raw.end();
        } catch (err) {
          const gwErr =
            err instanceof GatewayError
              ? err
              : new GatewayError({
                  code: ErrorCode.STREAM_INTERRUPTED,
                  message:
                    err instanceof Error ? err.message : "Streaming failed.",
                  statusCode: 500,
                });

          if (gwErr.code === ErrorCode.RATE_LIMITED) {
            const resetAtStr = gwErr.details?.resetAt as string | undefined;
            await markAccountRateLimited(
              thread.accountId,
              gwErr.message,
              resetAtStr ? new Date(resetAtStr) : undefined,
            );
          } else {
            codexCircuitBreaker.recordFailure();
          }

          await prisma.$transaction([
            prisma.codexTurn.update({
              where: { id: turn.id },
              data: {
                status: "FAILED",
                errorCode: gwErr.code,
                errorMessage: gwErr.message,
                latencyMs: Date.now() - startTime,
                completedAt: new Date(),
              },
            }),
            prisma.job.update({
              where: { id: jobId },
              data: {
                status:
                  gwErr.code === ErrorCode.RATE_LIMITED
                    ? "PAUSED_RATE_LIMIT"
                    : "FAILED",
                lastError: gwErr.message,
                completedAt: new Date(),
              },
            }),
          ]);

          sendSse("error", gwErr.toJSON(request.id));
          reply.raw.end();
        } finally {
          activeTurnControllers.delete(turn.id);
          untrack();
          reply.raw.off("close", disconnect);
          queueService.releaseUserSlot(request.authUser!.id);
        }
        return reply;
      }

      // Non-streaming JSON mode
      try {
        const result = await codexAdapter.runTurn(
          authCtx,
          {
            threadId: externalThreadId,
            prompt: body.prompt,
            modelId,
            turnId: turn.id,
          },
          () => {},
          controller.signal,
        );

        const latencyMs = Date.now() - startTime;
        codexCircuitBreaker.recordSuccess();

        const updatedTurn = await prisma.codexTurn.update({
          where: { id: turn.id },
          data: {
            externalId: result.turnId,
            responseText: result.fullText,
            status:
              result.status === "interrupted" ? "INTERRUPTED" : "COMPLETED",
            latencyMs,
            completedAt: new Date(),
          },
        });
        await prisma.job.update({
          where: { id: jobId },
          data: { status: "COMPLETED", completedAt: new Date() },
        });

        return reply.send({ turn: updatedTurn });
      } catch (err) {
        const gwErr =
          err instanceof GatewayError
            ? err
            : new GatewayError({
                code: ErrorCode.INTERNAL_ERROR,
                message:
                  err instanceof Error ? err.message : "Turn execution failed.",
              });
        if (gwErr.code === ErrorCode.RATE_LIMITED) {
          await markAccountRateLimited(thread.accountId, gwErr.message);
        } else {
          codexCircuitBreaker.recordFailure();
        }
        await prisma.codexTurn.update({
          where: { id: turn.id },
          data: {
            status: "FAILED",
            errorCode: gwErr.code,
            errorMessage: gwErr.message,
            latencyMs: Date.now() - startTime,
            completedAt: new Date(),
          },
        });
        throw gwErr;
      } finally {
        activeTurnControllers.delete(turn.id);
        untrack();
        reply.raw.off("close", disconnect);
        queueService.releaseUserSlot(request.authUser!.id);
      }
    },
  );

  app.post(
    "/api/v1/turns/:id/cancel",
    { preHandler: requireAuth },
    async (request) => {
      const { id } = request.params as { id: string };
      const active = activeTurnControllers.get(id);
      if (!active) {
        throw new GatewayError({
          code: ErrorCode.NOT_FOUND,
          message: "Active turn not found or already completed.",
          statusCode: 404,
        });
      }
      if (active.ownerId !== request.authUser!.id) {
        throw new GatewayError({
          code: ErrorCode.PERMISSION_DENIED,
          message: "Access denied.",
          statusCode: 403,
        });
      }

      active.controller.abort();
      return { ok: true, turnId: id, status: "INTERRUPTED" };
    },
  );
}
