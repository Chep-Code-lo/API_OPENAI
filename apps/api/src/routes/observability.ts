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

    return {
      summary: {
        totalTurns,
        completedTurns,
        failedTurns,
        averageLatencyMs: Math.round(avgLatency._avg.latencyMs ?? 0),
      },
      snapshots,
    };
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
