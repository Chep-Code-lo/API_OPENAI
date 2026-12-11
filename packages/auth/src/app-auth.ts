import type { PrismaClient, User } from "@nexus/database";
export interface SafeUser {
  id: string;
  email: string;
  name: string;
  role: User["role"];
  isActive: boolean;
  createdAt: Date;
}

export function toSafeUser(user: User): SafeUser {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    isActive: user.isActive,
    createdAt: user.createdAt,
  };
}

export async function revokeSession(
  prisma: PrismaClient,
  sessionId: string,
  actorId?: string,
): Promise<void> {
  await prisma.applicationSession.updateMany({
    where: { id: sessionId, revokedAt: null },
    data: { revokedAt: new Date() },
  });

  if (actorId) {
    await prisma.auditLog.create({
      data: {
        actorId,
        action: "AUTH_SESSION_REVOKED",
        targetType: "ApplicationSession",
        targetId: sessionId,
      },
    });
  }
}

export async function revokeAllUserSessions(
  prisma: PrismaClient,
  userId: string,
): Promise<void> {
  await prisma.applicationSession.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}
