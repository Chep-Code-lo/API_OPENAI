import type { FastifyInstance } from 'fastify';
import { hasMinimumRole } from '@nexus/auth';
import { prisma } from '@nexus/database';
import { UserRole } from '@nexus/shared';
import { requireAuth } from '../middleware/auth.js';

export function registerModelRoutes(app: FastifyInstance): void {
  app.get('/api/v1/models', { preHandler: requireAuth }, async (request) => {
    const isAdmin = hasMinimumRole(request.authUser!.role as UserRole, UserRole.ADMIN);
    const { accountId, includeHidden } = request.query as {
      accountId?: string;
      includeHidden?: string;
    };

    const models = await prisma.model.findMany({
      where: {
        ...(accountId ? { accountId } : {}),
        ...(includeHidden === 'true' ? {} : { isHidden: false }),
        account: isAdmin ? {} : { ownerId: request.authUser!.id },
      },
      include: {
        account: {
          select: { id: true, label: true, subscriptionPlan: true, status: true },
        },
      },
      orderBy: [{ modelId: 'asc' }],
    });

    return { models };
  });
}
