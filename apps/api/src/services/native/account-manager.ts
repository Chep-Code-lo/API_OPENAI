import type { AppConfig } from '@nexus/config';
import { prisma } from '@nexus/database';
import { ErrorCode, GatewayError } from '@nexus/shared';
import { approvedBaseUrl, upstreamHeaders } from './authentication-manager.js';

export async function syncNativeModels(accountId: string, ownerId: string, config: AppConfig) {
  const provider = await prisma.nativeProvider.findFirst({ where: { accountId, account: { ownerId } } });
  if (!provider) return false;
  if (provider.disabled) throw new GatewayError({ code: ErrorCode.PERMISSION_DENIED, message: 'Native provider is disabled.', statusCode: 403 });
  let response: Response;
  try { response = await fetch(new URL('models', approvedBaseUrl(provider.baseUrl, config)), { headers: upstreamHeaders({}, provider.encryptedApiKey, config), redirect: 'manual', signal: AbortSignal.timeout(15000) }); }
  catch { throw new GatewayError({ code: ErrorCode.CODEX_UNAVAILABLE, message: 'Native model discovery connection failed.', statusCode: 502 }); }
  if (!response.ok) { await response.body?.cancel(); throw new GatewayError({ code: ErrorCode.CODEX_UNAVAILABLE, message: `Native model discovery returned HTTP ${response.status}.`, statusCode: response.status === 401 ? 401 : 502 }); }
  const text = await response.text();
  if (text.length > 4_000_000) throw new GatewayError({ code: ErrorCode.INVALID_REQUEST, message: 'Native model list exceeds the discovery limit.', statusCode: 502 });
  let body: Record<string, unknown>;
  try { body = JSON.parse(text); } catch { throw new GatewayError({ code: ErrorCode.INVALID_REQUEST, message: 'Invalid native model list JSON.', statusCode: 502 }); }
  const entries = Array.isArray(body.data) ? body.data : Array.isArray(body.models) ? body.models : [];
  await prisma.$transaction(async tx => {
    for (const entry of entries.slice(0, 2000)) {
      const id = entry?.id ?? entry?.slug;
      if (typeof id !== 'string' || !id.length || id.length > 200) continue;
      const data = { displayName: id, capabilities: { transport: 'native', verification: 'NOT_VERIFIED' } };
      await tx.model.upsert({ where: { accountId_modelId: { accountId, modelId: id } }, create: { accountId, modelId: id, ...data }, update: { ...data, discoveredAt: new Date() } });
    }
    await tx.nativeProvider.update({ where: { id: provider.id }, data: { health: { checkedAt: new Date().toISOString(), status: response.status, scope: 'model discovery; inference not verified' } } });
  });
  return true;
}
