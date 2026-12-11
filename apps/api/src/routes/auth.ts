import type { FastifyInstance } from "fastify";
import type { AppConfig } from "@nexus/config";
import { prisma } from "@nexus/database";
import { revokeSession } from "@nexus/auth";
import { ErrorCode, GatewayError } from "@nexus/shared";
import { requireAuth } from "../middleware/auth.js";

export function registerAuthRoutes(
  app: FastifyInstance,
  config: AppConfig,
): void {
  app.get("/api/v1/auth/status", async () => ({
    mode: config.MANAGEMENT_AUTH_MODE,
    externalAuthentication: true,
  }));
  const removed = async () => {
    throw new GatewayError({
      code: ErrorCode.PERMISSION_DENIED,
      statusCode: 410,
      message:
        "Gateway password login and registration are removed. Use Cloudflare Access.",
    });
  };
  app.post("/api/v1/auth/login", removed);
  app.post("/api/v1/auth/register-admin", removed);
  app.get("/api/v1/auth/me", { preHandler: requireAuth }, async (request) => ({
    user: request.authUser,
    mode: config.MANAGEMENT_AUTH_MODE,
  }));
  app.post("/api/v1/auth/logout", { preHandler: requireAuth }, async () => ({
    logoutUrl:
      config.MANAGEMENT_AUTH_MODE === "cloudflare"
        ? "/cdn-cgi/access/logout"
        : null,
  }));
  // Retain safe access to historical sessions without accepting them for management auth.
  app.get(
    "/api/v1/auth/sessions",
    { preHandler: requireAuth },
    async (request) => ({
      sessions: await prisma.applicationSession.findMany({
        where: { userId: request.authUser!.id, revokedAt: null },
        select: {
          id: true,
          ipAddress: true,
          userAgent: true,
          expiresAt: true,
          createdAt: true,
        },
        orderBy: { createdAt: "desc" },
        take: 50,
      }),
    }),
  );
  app.delete(
    "/api/v1/auth/sessions/:id",
    { preHandler: requireAuth },
    async (request) => {
      const { id } = request.params as { id: string };
      const session = await prisma.applicationSession.findFirst({
        where: { id, userId: request.authUser!.id },
        select: { id: true },
      });
      if (!session)
        throw new GatewayError({
          code: ErrorCode.NOT_FOUND,
          message: "Session not found.",
          statusCode: 404,
        });
      await revokeSession(prisma, id, request.authUser!.id);
      return { ok: true };
    },
  );
}
