import type { AppConfig } from '@nexus/config';
import { prisma } from '@nexus/database';

export interface StoredSiwcSettings {
  enabled?: boolean;
  clientId?: string;
  redirectUri?: string;
  scopes?: string;
}

export async function getEffectiveSiwcConfig(baseConfig: AppConfig): Promise<AppConfig> {
  try {
    const row = await prisma.systemSetting.findUnique({ where: { key: 'siwc' } });
    if (!row || typeof row.value !== 'object' || row.value === null) {
      return baseConfig;
    }
    const val = row.value as StoredSiwcSettings;
    return {
      ...baseConfig,
      ENABLE_LIVE_SIWC: val.enabled ?? baseConfig.ENABLE_LIVE_SIWC,
      SIWC_CLIENT_ID: val.clientId !== undefined ? val.clientId : baseConfig.SIWC_CLIENT_ID,
      SIWC_REDIRECT_URI: val.redirectUri ?? baseConfig.SIWC_REDIRECT_URI,
      SIWC_SCOPES: val.scopes ?? baseConfig.SIWC_SCOPES,
    };
  } catch {
    return baseConfig;
  }
}
