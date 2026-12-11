import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { hasMinimumRole } from '@nexus/auth';
import { prisma } from '@nexus/database';
import { UserRole } from '@nexus/shared';
import { requireAuth } from '../middleware/auth.js';

export function registerObservabilityRoutes(app: FastifyInstance): void {
  app.get('/api/v1/usage', { preHandler: requireAuth }, async (request) => {
    const isAdmin = hasMinimumRole(request.authUser!.role as UserRole, UserRole.ADMIN);
    const snapshots = await prisma.usageSnapshot.findMany({
      where: { account: isAdmin ? {} : { ownerId: request.authUser!.id } },
      include: {
        account: { select: { id: true, label: true, subscriptionPlan: true, status: true } },
      },
      orderBy: { capturedAt: 'desc' },
      take: 50,
    });

    const totalTurns = await prisma.codexTurn.count({
      where: { thread: isAdmin ? {} : { ownerId: request.authUser!.id } },
    });
    const completedTurns = await prisma.codexTurn.count({
      where: { status: 'COMPLETED', thread: isAdmin ? {} : { ownerId: request.authUser!.id } },
    });
    const failedTurns = await prisma.codexTurn.count({
      where: { status: 'FAILED', thread: isAdmin ? {} : { ownerId: request.authUser!.id } },
    });
    const avgLatency = await prisma.codexTurn.aggregate({
      where: { latencyMs: { not: null }, thread: isAdmin ? {} : { ownerId: request.authUser!.id } },
      _avg: { latencyMs: true },
    });

    const tokenWhere = { periodLabel: 'inference', account: isAdmin ? {} : { ownerId: request.authUser!.id } };
    const totals = await prisma.usageSnapshot.aggregate({ where: tokenWhere, _sum: { inputTokens: true, outputTokens: true, totalTokens: true, cachedInputTokens: true, reasoningTokens: true }, _count: true });
    return {
      tokens: { ...totals._sum, measuredRequests: totals._count, source: 'provider-reported', note: 'Only observed inference usage. Missing usage is not estimated; background writes may be lost on crash or overload. Cached input is part of input; reasoning is part of output.' },
      summary: {
        totalTurns,
        completedTurns,
        failedTurns,
        averageLatencyMs: Math.round(avgLatency._avg.latencyMs ?? 0),
      },
      snapshots,
    };
  });

  app.get('/api/v1/usage/tokens', { preHandler: requireAuth }, async request => {
    const query = z.object({ days: z.coerce.number().int().min(1).max(366).default(30), accountId: z.string().uuid().optional() }).parse(request.query);
    const where = { periodLabel: 'inference', capturedAt: { gte: new Date(Date.now() - query.days * 86400000) }, ...(query.accountId ? { accountId: query.accountId } : {}), account: { ownerId: request.authUser!.id } };
    const totals = await prisma.usageSnapshot.aggregate({ where, _sum: { inputTokens: true, outputTokens: true, totalTokens: true, cachedInputTokens: true, reasoningTokens: true }, _count: true });
    const recent = await prisma.usageSnapshot.findMany({ where, select: { id: true, accountId: true, modelId: true, transport: true, inputTokens: true, outputTokens: true, totalTokens: true, cachedInputTokens: true, reasoningTokens: true, capturedAt: true }, orderBy: { capturedAt: 'desc' }, take: 100 });
    return { days: query.days, measuredRequests: totals._count, totals: totals._sum, recent, source: 'provider-reported', estimated: false };
  });

  app.get('/api/v1/requests', { preHandler: requireAuth }, async (request) => {
    const isAdmin = hasMinimumRole(request.authUser!.role as UserRole, UserRole.ADMIN);
    const logs = await prisma.requestLog.findMany({
      where: isAdmin ? {} : { userId: request.authUser!.id },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return { requests: logs };
  });

  app.get('/api/v1/jobs', { preHandler: requireAuth }, async (request) => {
    const isAdmin = hasMinimumRole(request.authUser!.role as UserRole, UserRole.ADMIN);
    const jobs = await prisma.job.findMany({
      where: isAdmin ? {} : { userId: request.authUser!.id },
      include: {
        account: { select: { id: true, label: true, status: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return { jobs };
  });

  app.get('/api/v1/logs', { preHandler: requireAuth }, async (request) => {
    const isAdmin = hasMinimumRole(request.authUser!.role as UserRole, UserRole.ADMIN);
    const auditLogs = await prisma.auditLog.findMany({
      where: isAdmin ? {} : { actorId: request.authUser!.id },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return { logs: auditLogs };
  });

  app.get('/api/v1/notifications', { preHandler: requireAuth }, async (request) => {
    const notifications = await prisma.notification.findMany({
      where: { userId: request.authUser!.id },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return { notifications };
  });

  app.post('/api/v1/notifications/:id/read', { preHandler: requireAuth }, async (request) => {
    const { id } = request.params as { id: string };
    await prisma.notification.updateMany({
      where: { id, userId: request.authUser!.id },
      data: { readAt: new Date() },
    });
    return { ok: true };
  });
}
