import type { PrismaClient, User, ApplicationSession } from '@nexus/database';
import {
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  verifyPassword,
} from '@nexus/security';
import { ErrorCode, GatewayError } from '@nexus/shared';

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface SafeUser {
  id: string;
  email: string;
  name: string;
  role: User['role'];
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

export async function hasAnyAdmin(prisma: PrismaClient): Promise<boolean> {
  const count = await prisma.user.count({
    where: { role: { in: ['OWNER', 'ADMIN'] } },
  });
  return count > 0;
}

export async function registerInitialAdmin(
  prisma: PrismaClient,
  input: { email: string; name: string; password: string; teamName?: string },
  meta: { ipAddress?: string; userAgent?: string } = {},
): Promise<{ user: SafeUser; sessionToken: string; session: ApplicationSession }> {
  const existing = await hasAnyAdmin(prisma);
  if (existing) {
    throw new GatewayError({
      code: ErrorCode.CONFLICT,
      message: 'Initial administrator has already been registered.',
      statusCode: 409,
      retryable: false,
      suggestedAction: 'Sign in with your existing administrator credentials.',
    });
  }

  const passwordHash = await hashPassword(input.password);
  const rawToken = generateSessionToken();
  const tokenHash = hashSessionToken(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  const result = await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        email: input.email.toLowerCase().trim(),
        name: input.name.trim(),
        passwordHash,
        role: 'OWNER',
      },
    });

    const team = await tx.team.create({
      data: {
        name: input.teamName?.trim() || 'Default Workspace',
        slug: `workspace-${user.id.slice(0, 8)}`,
      },
    });

    await tx.teamMember.create({
      data: {
        teamId: team.id,
        userId: user.id,
        role: 'OWNER',
      },
    });

    const session = await tx.applicationSession.create({
      data: {
        userId: user.id,
        tokenHash,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        expiresAt,
      },
    });

    await tx.auditLog.create({
      data: {
        actorId: user.id,
        action: 'AUTH_INITIAL_ADMIN_REGISTERED',
        targetType: 'User',
        targetId: user.id,
        ipAddress: meta.ipAddress,
        metadata: { email: user.email },
      },
    });

    return { user, session };
  });

  return {
    user: toSafeUser(result.user),
    sessionToken: rawToken,
    session: result.session,
  };
}

export async function loginUser(
  prisma: PrismaClient,
  input: { email: string; password: string },
  meta: { ipAddress?: string; userAgent?: string } = {},
): Promise<{ user: SafeUser; sessionToken: string; session: ApplicationSession }> {
  const user = await prisma.user.findUnique({
    where: { email: input.email.toLowerCase().trim() },
  });

  if (!user || !user.isActive) {
    throw new GatewayError({
      code: ErrorCode.UNAUTHORIZED,
      message: 'Invalid email or password.',
      statusCode: 401,
      retryable: false,
      suggestedAction: 'Verify your email and password and try again.',
    });
  }

  const valid = await verifyPassword(input.password, user.passwordHash);
  if (!valid) {
    throw new GatewayError({
      code: ErrorCode.UNAUTHORIZED,
      message: 'Invalid email or password.',
      statusCode: 401,
      retryable: false,
      suggestedAction: 'Verify your email and password and try again.',
    });
  }

  const rawToken = generateSessionToken();
  const tokenHash = hashSessionToken(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  const session = await prisma.applicationSession.create({
    data: {
      userId: user.id,
      tokenHash,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      expiresAt,
    },
  });

  await prisma.auditLog.create({
    data: {
      actorId: user.id,
      action: 'AUTH_LOGIN',
      targetType: 'ApplicationSession',
      targetId: session.id,
      ipAddress: meta.ipAddress,
    },
  });

  return {
    user: toSafeUser(user),
    sessionToken: rawToken,
    session,
  };
}

export async function validateSession(
  prisma: PrismaClient,
  rawToken: string,
): Promise<{ user: SafeUser; session: ApplicationSession } | null> {
  if (!rawToken) return null;
  const tokenHash = hashSessionToken(rawToken);
  const session = await prisma.applicationSession.findUnique({
    where: { tokenHash },
    include: { user: true },
  });

  if (!session || session.revokedAt || session.expiresAt <= new Date() || !session.user.isActive) {
    return null;
  }

  return {
    user: toSafeUser(session.user),
    session,
  };
}

export async function revokeSession(prisma: PrismaClient, sessionId: string, actorId?: string): Promise<void> {
  await prisma.applicationSession.updateMany({
    where: { id: sessionId, revokedAt: null },
    data: { revokedAt: new Date() },
  });

  if (actorId) {
    await prisma.auditLog.create({
      data: {
        actorId,
        action: 'AUTH_SESSION_REVOKED',
        targetType: 'ApplicationSession',
        targetId: sessionId,
      },
    });
  }
}

export async function revokeAllUserSessions(prisma: PrismaClient, userId: string): Promise<void> {
  await prisma.applicationSession.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}
