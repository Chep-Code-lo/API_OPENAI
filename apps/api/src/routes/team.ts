import type { FastifyInstance } from 'fastify';
import { prisma } from '@nexus/database';
import { generateSessionToken, hashSessionToken } from '@nexus/security';
import { createInvitationSchema, ErrorCode, GatewayError, UserRole } from '@nexus/shared';
import { requireAuth, requireRole } from '../middleware/auth.js';

export function registerTeamRoutes(app: FastifyInstance): void {
  app.get('/api/v1/team', { preHandler: requireAuth }, async () => {
    const team = await prisma.team.findFirst({
      include: {
        members: {
          include: {
            user: { select: { id: true, name: true, email: true, role: true, isActive: true, createdAt: true } },
          },
          orderBy: { createdAt: 'asc' },
        },
        invitations: {
          where: { acceptedAt: null },
          orderBy: { createdAt: 'desc' },
        },
      },
    });
    return { team };
  });

  app.post(
    '/api/v1/team/invitations',
    { preHandler: [requireAuth, requireRole(UserRole.ADMIN)] },
    async (request, reply) => {
      const body = createInvitationSchema.parse(request.body);
      const team = await prisma.team.findFirst();
      if (!team) {
        throw new GatewayError({ code: ErrorCode.NOT_FOUND, message: 'Workspace team not found.', statusCode: 404 });
      }

      const rawToken = generateSessionToken();
      const tokenHash = hashSessionToken(rawToken);
      const invitation = await prisma.invitation.create({
        data: {
          teamId: team.id,
          email: body.email.toLowerCase().trim(),
          role: body.role,
          tokenHash,
          invitedById: request.authUser!.id,
          expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        },
      });

      await prisma.auditLog.create({
        data: {
          actorId: request.authUser!.id,
          action: 'TEAM_INVITATION_CREATED',
          targetType: 'Invitation',
          targetId: invitation.id,
          metadata: { email: invitation.email, role: invitation.role },
        },
      });

      return reply.code(201).send({ invitation, inviteToken: rawToken });
    },
  );

  app.delete(
    '/api/v1/team/invitations/:id',
    { preHandler: [requireAuth, requireRole(UserRole.ADMIN)] },
    async (request) => {
      const { id } = request.params as { id: string };
      await prisma.invitation.delete({ where: { id } });
      return { ok: true };
    },
  );

  app.patch(
    '/api/v1/team/members/:id/role',
    { preHandler: [requireAuth, requireRole(UserRole.OWNER)] },
    async (request) => {
      const { id } = request.params as { id: string };
      const { role } = request.body as { role: 'ADMIN' | 'MEMBER' | 'VIEWER' };
      const member = await prisma.teamMember.update({
        where: { id },
        data: { role },
      });
      await prisma.user.update({
        where: { id: member.userId },
        data: { role },
      });
      return { member };
    },
  );
}
