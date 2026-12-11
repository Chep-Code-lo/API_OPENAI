import type { FastifyInstance } from 'fastify';
import {
  hasAnyAdmin,
  loginUser,
  registerInitialAdmin,
  revokeSession,
} from '@nexus/auth';
import type { AppConfig } from '@nexus/config';
import { prisma } from '@nexus/database';
import { loginSchema, registerAdminSchema, ErrorCode, GatewayError } from '@nexus/shared';
import { requireAuth, SESSION_COOKIE_NAME } from '../middleware/auth.js';

export function registerAuthRoutes(app: FastifyInstance, config: AppConfig): void {
  const cookieOpts = {
    path: '/',
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: config.COOKIE_SECURE,
    ...(config.COOKIE_DOMAIN ? { domain: config.COOKIE_DOMAIN } : {}),
    maxAge: 7 * 24 * 60 * 60,
  };

  app.get('/api/v1/auth/status', async () => {
    const initialized = await hasAnyAdmin(prisma);
    return { initialized };
  });

  app.post('/api/v1/auth/register-admin', async (request, reply) => {
    const body = registerAdminSchema.parse(request.body);
    const result = await registerInitialAdmin(prisma, body, {
      ipAddress: request.ip,
      userAgent: request.headers['user-agent'],
    });
    reply.setCookie(SESSION_COOKIE_NAME, result.sessionToken, cookieOpts);
    return reply.code(201).send({ user: result.user });
  });

  app.post('/api/v1/auth/login', async (request, reply) => {
    const body = loginSchema.parse(request.body);
    const result = await loginUser(prisma, body, {
      ipAddress: request.ip,
      userAgent: request.headers['user-agent'],
    });
    reply.setCookie(SESSION_COOKIE_NAME, result.sessionToken, cookieOpts);
    return reply.send({ user: result.user });
  });

  app.post('/api/v1/auth/logout', { preHandler: requireAuth }, async (request, reply) => {
    if (request.authSession) {
      await revokeSession(prisma, request.authSession.id, request.authUser?.id);
    }
    reply.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    return reply.send({ ok: true });
  });

  app.get('/api/v1/auth/me', { preHandler: requireAuth }, async (request) => {
    return { user: request.authUser };
  });

  app.get('/api/v1/auth/sessions', { preHandler: requireAuth }, async (request) => {
    const sessions = await prisma.applicationSession.findMany({
      where: { userId: request.authUser!.id, revokedAt: null },
      select: {
        id: true,
        ipAddress: true,
        userAgent: true,
        expiresAt: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
    });
    return { sessions, currentSessionId: request.authSession?.id };
  });

  app.delete('/api/v1/auth/sessions/:id', { preHandler: requireAuth }, async (request) => {
    const { id } = request.params as { id: string };
    const session = await prisma.applicationSession.findUnique({ where: { id } });
    if (!session || session.userId !== request.authUser!.id) {
      throw new GatewayError({
        code: ErrorCode.NOT_FOUND,
        message: 'Session not found.',
        statusCode: 404,
      });
    }
    await revokeSession(prisma, id, request.authUser!.id);
    return { ok: true };
  });
}
