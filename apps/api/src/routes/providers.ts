import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '@nexus/config';
import { prisma } from '@nexus/database';
import { encryptSecret } from '@nexus/security';
import { ErrorCode, GatewayError } from '@nexus/shared';
import { requireAuth } from '../middleware/auth.js';
import { approvedBaseUrl, upstreamHeaders } from '../services/native/authentication-manager.js';
import { compatibilityReport } from '../services/native/capability-registry.js';
import { nativeProviderSelect } from '../services/native/provider-manager.js';

export function registerProviderRoutes(app: FastifyInstance, config: AppConfig) {
  const writable = (role: string) => { if (role === 'VIEWER') throw new GatewayError({ code: ErrorCode.PERMISSION_DENIED, message: 'Viewer cannot manage providers.', statusCode: 403 }); };
  app.get('/api/v1/providers', { preHandler: requireAuth }, async request => ({
    providers: await prisma.nativeProvider.findMany({ where: { account: { ownerId: request.authUser!.id } }, select: nativeProviderSelect }),
    compatibility: compatibilityReport(),
  }));
  app.post('/api/v1/providers', { preHandler: requireAuth }, async (request, reply) => {
    writable(request.authUser!.role);
    const body = z.object({ name: z.string().trim().min(1).max(100), baseUrl: z.string().url().default('https://api.openai.com/v1'), apiKey: z.string().trim().min(16).max(4096), modelCatalogPath: z.string().regex(/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/).max(200).optional() }).parse(request.body);
    const baseUrl = approvedBaseUrl(body.baseUrl, config).href.replace(/\/$/, '');
    const provider = await prisma.$transaction(async tx => {
      const account = await tx.codexAccount.create({ data: { ownerId: request.authUser!.id, label: body.name, displayName: body.name, maskedEmail: 'API key credential', status: 'CONNECTED' } });
      const provider = await tx.nativeProvider.create({ data: { accountId: account.id, name: body.name, baseUrl, modelCatalogPath: body.modelCatalogPath, encryptedApiKey: encryptSecret(body.apiKey, config.ENCRYPTION_MASTER_KEY) }, select: nativeProviderSelect });
      await tx.auditLog.create({ data: { actorId: request.authUser!.id, action: 'NATIVE_PROVIDER_CREATED', targetType: 'NativeProvider', targetId: provider.id } });
      return provider;
    });
    reply.header('Cache-Control', 'no-store').code(201);
    return { provider };
  });
  app.patch('/api/v1/providers/:id', { preHandler: requireAuth }, async request => {
    writable(request.authUser!.role);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const body = z.object({ apiKey: z.string().trim().min(16).max(4096).optional(), disabled: z.boolean().optional() }).parse(request.body);
    return prisma.$transaction(async tx => {
      const existing = await tx.nativeProvider.findFirst({ where: { id, account: { ownerId: request.authUser!.id } } });
      if (!existing) throw new GatewayError({ code: ErrorCode.NOT_FOUND, message: 'Provider not found.', statusCode: 404 });
      const provider = await tx.nativeProvider.update({ where: { id }, data: { ...(body.apiKey ? { encryptedApiKey: encryptSecret(body.apiKey, config.ENCRYPTION_MASTER_KEY) } : {}), ...(body.disabled !== undefined ? { disabled: body.disabled } : {}) }, select: nativeProviderSelect });
      if (body.apiKey) await tx.codexAccount.update({ where: { id: existing.accountId }, data: { status: 'CONNECTED', rateLimitResetAt: null, lastErrorCode: null } });
      await tx.auditLog.create({ data: { actorId: request.authUser!.id, action: 'NATIVE_PROVIDER_UPDATED', targetType: 'NativeProvider', targetId: id } });
      return { provider };
    });
  });
  app.post('/api/v1/providers/:id/health', { preHandler: requireAuth }, async request => {
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const provider = await prisma.nativeProvider.findFirst({ where: { id, account: { ownerId: request.authUser!.id } } });
    if (!provider) throw new GatewayError({ code: ErrorCode.NOT_FOUND, message: 'Provider not found.', statusCode: 404 });
    const started = Date.now();
    let status: number | null = null;
    try {
      const response = await fetch(new URL('models', approvedBaseUrl(provider.baseUrl, config)), { headers: upstreamHeaders({}, provider.encryptedApiKey, config), redirect: 'manual', signal: AbortSignal.timeout(15000) });
      status = response.status; await response.body?.cancel();
    } catch {}
    const health = { checkedAt: new Date().toISOString(), status, latencyMs: Date.now() - started, scope: 'models endpoint connectivity only; no inference capability or quota verification' };
    await prisma.nativeProvider.update({ where: { id }, data: { health } });
    return { health };
  });
  app.get('/api/v1/compatibility', { preHandler: requireAuth }, async () => compatibilityReport());
}
