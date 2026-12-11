import type { FastifyInstance } from 'fastify';
import type { AppConfig } from '@nexus/config';
import { isLiveSiwcEnabled } from '@nexus/auth';
import { prisma } from '@nexus/database';
import { updateSettingsSchema, UserRole } from '@nexus/shared';
import { requireAuth, requireRole } from '../middleware/auth.js';

import { getEffectiveSiwcConfig } from '../services/siwc-config.js';

export function registerSettingsRoutes(app: FastifyInstance, config: AppConfig): void {
  app.get('/api/v1/settings', { preHandler: requireAuth }, async () => {
    const dbSettings = await prisma.systemSetting.findMany();
    const overrides: Record<string, unknown> = {};
    for (const row of dbSettings) {
      overrides[row.key] = row.value;
    }
    const effective = await getEffectiveSiwcConfig(config);

    return {
      settings: {
        environment: config.NODE_ENV,
        codexMode: config.CODEX_MODE,
        liveSiwcEnabled: isLiveSiwcEnabled(effective),
        maxConcurrentPerUser: overrides.maxConcurrentPerUser ?? config.CODEX_MAX_CONCURRENT_PER_USER,
        requestTimeoutMs: overrides.requestTimeoutMs ?? config.CODEX_REQUEST_TIMEOUT_MS,
        logRetentionDays: overrides.logRetentionDays ?? config.LOG_RETENTION_DAYS,
        siwc: {
          enabled: effective.ENABLE_LIVE_SIWC,
          clientId: effective.SIWC_CLIENT_ID.startsWith('replace_with_') ? '' : effective.SIWC_CLIENT_ID,
          redirectUri: effective.SIWC_REDIRECT_URI,
          scopes: effective.SIWC_SCOPES,
          authorizeUrl: effective.SIWC_AUTHORIZE_URL,
          isConfigured: isLiveSiwcEnabled(effective),
        },
      },
    };
  });

  app.patch(
    '/api/v1/settings',
    { preHandler: [requireAuth, requireRole(UserRole.ADMIN)] },
    async (request) => {
      const body = updateSettingsSchema.parse(request.body);
      for (const [key, value] of Object.entries(body)) {
        if (value !== undefined) {
          await prisma.systemSetting.upsert({
            where: { key },
            create: { key, value },
            update: { value },
          });
        }
      }
      await prisma.auditLog.create({
        data: {
          actorId: request.authUser!.id,
          action: 'SETTINGS_UPDATED',
          targetType: 'SystemSetting',
          metadata: body as object,
        },
      });
      return { ok: true, updated: body };
    },
  );
}
