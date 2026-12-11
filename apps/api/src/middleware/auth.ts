import type { FastifyReply, FastifyRequest } from "fastify";
import { assertMinimumRole, type SafeUser } from "@nexus/auth";
import { ErrorCode, GatewayError, type UserRole } from "@nexus/shared";

declare module "fastify" {
  interface FastifyRequest {
    authUser?: SafeUser;
    gatewayError?: { code: string; message: string };
  }
  interface FastifyInstance {
    authenticateManagement: (request: FastifyRequest) => Promise<SafeUser>;
  }
}

export async function requireAuth(
  request: FastifyRequest,
  _reply: FastifyReply,
): Promise<void> {
  if (request.authUser) return;
  request.authUser = await request.server.authenticateManagement(request);
}

export function requireRole(role: UserRole) {
  return async (
    request: FastifyRequest,
    _reply: FastifyReply,
  ): Promise<void> => {
    if (!request.authUser) {
      throw new GatewayError({
        code: ErrorCode.UNAUTHORIZED,
        message: "Authentication required.",
        statusCode: 401,
        retryable: false,
      });
    }
    assertMinimumRole(request.authUser.role as UserRole, role);
  };
}
