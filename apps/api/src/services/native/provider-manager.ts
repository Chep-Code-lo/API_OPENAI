import { prisma } from '@nexus/database';
import { ErrorCode, GatewayError } from '@nexus/shared';
import { accountEligible } from '../inference-router.js';
import { NativeSessionManager } from './session-manager.js';
export type NativeCredential = { id: string; ownerId: string; accountId: string; accountIds: string[]; automatic: boolean; pinnedAccountId?: string };
export function hasOpaqueInput(value: unknown): boolean {
  const pending: unknown[] = [value];
  while (pending.length) {
    const item = pending.pop();
    if (!item || typeof item !== 'object') continue;
    const object = item as Record<string, unknown>;
    if (typeof object.encrypted_content === 'string' || ['compaction', 'context_compaction', 'compaction_summary'].includes(String(object.type))) return true;
    for (const nested of Object.values(object)) if (nested && typeof nested === 'object') pending.push(nested);
  }
  return false;
}
export const nativeProviderSelect = { id: true, accountId: true, name: true, baseUrl: true, modelCatalogPath: true, disabled: true, health: true, createdAt: true, updatedAt: true } as const;
export class NativeProviderManager {
  constructor(readonly sessions: NativeSessionManager) {}
  async select(key: NativeCredential, body: Record<string, unknown>, headers: Record<string, unknown>) {
    let affinity: string | undefined;
    for (const name of ['session-id', 'thread-id']) {
      const value = headers[name];
      if (typeof value === 'string') {
        const session = await this.sessions.lookup(key.id, name, value);
        if (affinity && session && affinity !== session.accountId) throw this.mismatch();
        affinity = session?.accountId ?? affinity;
      }
    }
    if (typeof body.previous_response_id === 'string') {
      const previous = await this.sessions.require(key.id, 'response', body.previous_response_id);
      if (affinity && affinity !== previous.accountId) throw this.mismatch();
      affinity = previous.accountId;
    }
    if (affinity && (!key.accountIds.includes(affinity) || (key.pinnedAccountId && key.pinnedAccountId !== affinity))) throw this.mismatch();
    const accountId = affinity ?? key.accountId;
    const base = await prisma.nativeProvider.findFirst({ where: { accountId, account: { ownerId: key.ownerId } }, include: { account: true } });
    if (!base) return null;
    // State is never migrated and no transport failure triggers an identity change.
    const opaque = hasOpaqueInput(body.input) || body.conversation != null;
    if (key.automatic && !key.pinnedAccountId && !affinity && opaque) throw this.mismatch();
    let selected = base;
    if (key.automatic && !key.pinnedAccountId && !affinity && !accountEligible(base.account)) {
      const alternatives = await prisma.nativeProvider.findMany({ where: { accountId: { in: key.accountIds }, baseUrl: base.baseUrl, disabled: false, account: { ownerId: key.ownerId } }, include: { account: true }, orderBy: { createdAt: 'asc' } });
      const eligible = alternatives.find(provider => accountEligible(provider.account));
      if (eligible) selected = eligible;
    }
    if (selected.disabled || !accountEligible(selected.account)) throw new GatewayError({ code: ErrorCode.RATE_LIMITED, message: 'Selected native provider account is unavailable, disabled or rate-limited. Refresh status after reset.', statusCode: 429 });
    for (const name of ['session-id', 'thread-id']) if (typeof headers[name] === 'string') await this.sessions.bind(key.id, selected.accountId, name, headers[name] as string);
    return selected;
  }
  private mismatch() { return new GatewayError({ code: ErrorCode.INVALID_REQUEST, message: 'Opaque or continued state requires the original explicitly selected account/session. Cross-account state migration is disabled.', statusCode: 409 }); }
}
