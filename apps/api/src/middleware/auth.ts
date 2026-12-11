import type { FastifyReply, FastifyRequest } from 'fastify';
import { assertMinimumRole, validateSession, type SafeUser } from '@nexus/auth';
import { prisma, type ApplicationSession } from '@nexus/database';
import { ErrorCode, GatewayError, type UserRole } from '@nexus/shared';

export const SESSION_COOKIE_NAME = 'nexus_session';

declare module 'fastify' {
  interface FastifyRequest {
    authUser?: SafeUser;
    authSession?: ApplicationSession;
  }
}

export function extractSessionToken(request: FastifyRequest): string | null {
  const cookieToken = request.cookies?.[SESSION_COOKIE_NAME];
  if (cookieToken) return cookieToken;

  const authHeader = request.headers.authorization;
  if (authHeader?.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  return null;
}

export async function requireAuth(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
  const token = extractSessionToken(request);
  if (!token) {
    throw new GatewayError({
      code: ErrorCode.UNAUTHORIZED,
      message: 'Authentication required.',
      statusCode: 401,
      retryable: false,
      suggestedAction: 'Sign in to Nexus Codex Gateway.',
    });
  }

  const result = await validateSession(prisma, token);
  if (!result) {
    throw new GatewayError({
      code: ErrorCode.UNAUTHORIZED,
      message: 'Session is invalid, expired, or revoked.',
      statusCode: 401,
      retryable: false,
      suggestedAction: 'Sign in again to obtain a fresh session.',
    });
  }

  request.authUser = result.user;
  request.authSession = result.session;
}

export function requireRole(role: UserRole) {
  return async (request: FastifyRequest, _reply: FastifyReply): Promise<void> => {
    if (!request.authUser) {
      throw new GatewayError({
        code: ErrorCode.UNAUTHORIZED,
        message: 'Authentication required.',
        statusCode: 401,
        retryable: false,
      });
    }
    assertMinimumRole(request.authUser.role as UserRole, role);
  };
}
