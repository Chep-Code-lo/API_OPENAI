import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '@nexus/config';
import { prisma } from '@nexus/database';
import { ErrorCode, GatewayError } from '@nexus/shared';
import { encryptSecret, decryptSecret } from '@nexus/security';
import type { SafeUser } from '@nexus/auth';
import { requireAuth } from '../middleware/auth.js';

export const hashApiKey = (key: string) => createHash('sha256').update(key).digest('hex');
export const safeKeySelect = {
  id: true, name: true, prefix: true, accountId: true, createdAt: true,
  expiresAt: true, revokedAt: true, lastUsedAt: true,
  account: { select: { label: true, status: true } },
  allowedAccounts: { select: { accountId: true, account: { select: { label: true, status: true } } } },
  routingMode: true,
} as const;
export const createKeySchema = z.object({
  name: z.string().trim().min(1).max(100),
  accountId: z.string().uuid().optional(),
  accountIds: z.array(z.string().uuid()).min(1).max(50).optional(),
  expiresInDays: z.number().int().min(1).max(365).nullable().optional(),
  routingMode: z.enum(['manual', 'auto']).default('manual'),
}).refine(body => body.accountId || body.accountIds?.length, { message: 'Choose at least one ChatGPT account.' });

export const keyScopeSchema = z.object({
  accountId: z.string().uuid(),
  accountIds: z.array(z.string().uuid()).min(1).max(50),
  routingMode: z.enum(['manual', 'auto']).optional(),
}).refine(body => body.accountIds.includes(body.accountId), { message: 'The default account must be selected.' });

async function validateAccounts(ownerId: string, accountIds: string[]) {
  const accounts = await prisma.codexAccount.findMany({ where: {
    id: { in: accountIds }, ownerId, disabled: false, status: { in: ['CONNECTED', 'AVAILABLE'] },
  }, select: { id: true } });
  if (accounts.length !== accountIds.length) throw new GatewayError({ code: ErrorCode.INVALID_REQUEST, message: 'Choose connected ChatGPT accounts that you own.', statusCode: 400 });
}

export async function createManagedKey(user: SafeUser, input: unknown, config: AppConfig, deferSecret = false) {
  if (user.role === 'VIEWER') throw new GatewayError({ code: ErrorCode.PERMISSION_DENIED, message: 'Viewer accounts cannot create API keys.', statusCode: 403 });
  const body = createKeySchema.parse(input);
  const accountIds = [...new Set(body.accountIds ?? [body.accountId!])];
  const accountId = body.accountId ?? accountIds[0]!;
  if (!accountIds.includes(accountId)) throw new GatewayError({ code: ErrorCode.INVALID_REQUEST, message: 'The default account must be selected.', statusCode: 400 });
  await validateAccounts(user.id, accountIds);
  const key = `sk-nexus-${randomBytes(32).toString('hex')}`;
  const apiKey = await prisma.$transaction(async tx => {
    const saved = await tx.apiKey.create({ data: {
      ownerId: user.id, accountId, name: body.name, routingMode: body.routingMode,
      prefix: key.slice(0, 17), keyHash: hashApiKey(key),
      expiresAt: body.expiresInDays ? new Date(Date.now() + body.expiresInDays * 86_400_000) : null,
      allowedAccounts: { create: accountIds.map(accountId => ({ accountId })) },
    }, select: safeKeySelect });
    if (deferSecret) await tx.apiKeySecret.create({ data: { apiKeyId: saved.id, encryptedValue: encryptSecret(key, config.ENCRYPTION_MASTER_KEY), expiresAt: new Date(Date.now() + 10 * 60_000) } });
    await tx.auditLog.create({ data: { actorId: user.id, action: 'API_KEY_CREATED', targetType: 'ApiKey', targetId: saved.id } });
    return saved;
  });
  // MCP uses deferSecret and never receives the raw key.
  return deferSecret ? { apiKey, revealUrl: `${config.APP_URL}/api-keys?reveal=${apiKey.id}` } : { key, apiKey };
}

export async function updateManagedKey(user: SafeUser, id: string, input: unknown) {
  if (user.role === 'VIEWER') throw new GatewayError({ code: ErrorCode.PERMISSION_DENIED, message: 'Viewer accounts cannot change API key permissions.', statusCode: 403 });
  const body = keyScopeSchema.parse(input);
  const accountIds = [...new Set(body.accountIds)];
  await validateAccounts(user.id, accountIds);
  return prisma.$transaction(async tx => {
    const changed = await tx.apiKey.updateMany({ where: { id, ownerId: user.id, revokedAt: null }, data: { accountId: body.accountId, ...(body.routingMode ? { routingMode: body.routingMode } : {}) } });
    if (!changed.count) throw new GatewayError({ code: ErrorCode.NOT_FOUND, message: 'Active API key not found.', statusCode: 404 });
    await tx.apiKeyAccount.deleteMany({ where: { apiKeyId: id } });
    await tx.apiKeyAccount.createMany({ data: accountIds.map(accountId => ({ apiKeyId: id, accountId })) });
    await tx.auditLog.create({ data: { actorId: user.id, action: 'API_KEY_ACCOUNTS_UPDATED', targetType: 'ApiKey', targetId: id, metadata: { accountIds, defaultAccountId: body.accountId, ...(body.routingMode ? { routingMode: body.routingMode } : {}) } } });
    return tx.apiKey.findUniqueOrThrow({ where: { id }, select: safeKeySelect });
  });
}

export async function revokeManagedKey(user: SafeUser, id: string) {
  if (user.role === 'VIEWER') throw new GatewayError({ code: ErrorCode.PERMISSION_DENIED, message: 'Viewer accounts cannot revoke API keys.', statusCode: 403 });
  const updated = await prisma.apiKey.updateMany({ where: { id, ownerId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
  if (!updated.count) throw new GatewayError({ code: ErrorCode.NOT_FOUND, message: 'Active API key not found.', statusCode: 404 });
  await prisma.apiKeySecret.deleteMany({ where: { apiKeyId: id } });
  await prisma.auditLog.create({ data: { actorId: user.id, action: 'API_KEY_REVOKED', targetType: 'ApiKey', targetId: id } });
  return { ok: true };
}

export function registerApiKeyRoutes(app: FastifyInstance, config: AppConfig): void {
  app.post('/api/v1/api-keys/:id/reveal', { preHandler: requireAuth }, async (request, reply) => {
    if (request.authUser!.role === 'VIEWER') throw new GatewayError({ code: ErrorCode.PERMISSION_DENIED, message: 'Viewers cannot collect newly created credentials.', statusCode: 403 });
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const key = await prisma.$transaction(async tx => {
      const pending = await tx.apiKeySecret.findFirst({ where: { apiKeyId: id, expiresAt: { gt: new Date() }, apiKey: { ownerId: request.authUser!.id, revokedAt: null } } });
      if (!pending) throw new GatewayError({ code: ErrorCode.NOT_FOUND, message: 'This key has expired, was already revealed, or is not yours.', statusCode: 404 });
      const consumed = await tx.apiKeySecret.deleteMany({ where: { apiKeyId: id, encryptedValue: pending.encryptedValue } });
      if (!consumed.count) throw new GatewayError({ code: ErrorCode.NOT_FOUND, message: 'This key was already revealed.', statusCode: 404 });
      return decryptSecret(pending.encryptedValue, config.ENCRYPTION_MASTER_KEY);
    });
    reply.header('Cache-Control', 'no-store');
    return { key };
  });
  app.get('/api/v1/api-keys', { preHandler: requireAuth }, async request => {
    const keys = await prisma.apiKey.findMany({
      where: { ownerId: request.authUser!.id }, select: safeKeySelect, orderBy: { createdAt: 'desc' },
    });
    return { keys, baseUrl: `${config.API_URL.replace(/\/$/, '')}/v1` };
  });

  app.post('/api/v1/api-keys', { preHandler: requireAuth }, async (request, reply) => {
    const created = await createManagedKey(request.authUser!, request.body, config);
    reply.header('Cache-Control', 'no-store');
    return reply.code(201).send(created);
  });

  app.patch('/api/v1/api-keys/:id/accounts', { preHandler: requireAuth }, async request => {
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    return { apiKey: await updateManagedKey(request.authUser!, id, request.body) };
  });

  app.delete('/api/v1/api-keys/:id', { preHandler: requireAuth }, async request => {
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    return revokeManagedKey(request.authUser!, id);
  });
}
