import { prisma } from '@nexus/database';
import { ErrorCode, GatewayError } from '@nexus/shared';
import { accountEligible } from '../inference-router.js';
import { NativeSessionManager } from './session-manager.js';
import { affinityError, conversationId, handoff, hasContinuation, itemBindings, sessionBindings } from './affinity.js';
export type NativeCredential = { id: string; ownerId: string; accountId: string; accountIds: string[]; automatic: boolean; pinnedAccountId?: string };
export const nativeProviderSelect = { id: true, accountId: true, name: true, baseUrl: true, modelCatalogPath: true, disabled: true, health: true, createdAt: true, updatedAt: true } as const;
export class NativeProviderManager {
  constructor(readonly sessions: NativeSessionManager) {}
  async resolve(key: NativeCredential, body: Record<string, unknown>, headers: Record<string, unknown>) {
    const handles = sessionBindings(headers);
    const state = itemBindings(body.input);
    const previous = body.previous_response_id;
    const conversation = conversationId(body.conversation);
    if (typeof previous === 'string') state.push({ kind: 'response', value: previous });
    if (conversation) state.push({ kind: 'conversation', value: conversation });
    return this.sessions.resolve(key, [...handles, ...state, ...[...handles, ...state].map(binding => ({ ...binding, kind: `bridge-${binding.kind}` }))]);
  }

  async select(key: NativeCredential, body: Record<string, unknown>, headers: Record<string, unknown>, resolved?: Awaited<ReturnType<NativeProviderManager['resolve']>>, claim = true) {
    const affinity = (resolved ??= await this.resolve(key, body, headers)).accountId;
    const accountId = affinity ?? key.accountId;
    const base = await prisma.nativeProvider.findFirst({ where: { accountId, account: { ownerId: key.ownerId } }, include: { account: true } });
    if (!base) return null;
    // State is never migrated and no transport failure triggers an identity change.
    if (typeof body.previous_response_id === 'string' && !resolved.kinds.has('response')) throw affinityError('The native previous response is unknown or expired.');
    if (key.automatic && !affinity && hasContinuation(body)) throw affinityError('The original account for this continuation could not be verified.');
    let selected = base;
    if (key.automatic && !key.pinnedAccountId && !affinity && !hasContinuation(body) && (base.disabled || !accountEligible(base.account))) {
      const alternatives = await prisma.nativeProvider.findMany({ where: { accountId: { in: key.accountIds }, baseUrl: base.baseUrl, disabled: false, account: { ownerId: key.ownerId } }, include: { account: true }, orderBy: { createdAt: 'asc' } });
      const eligible = alternatives.find(provider => accountEligible(provider.account));
      if (eligible) selected = eligible;
    }
    if (selected.disabled || !accountEligible(selected.account)) throw new GatewayError({ code: ErrorCode.RATE_LIMITED, message: `Selected native provider account is unavailable, disabled or rate-limited. ${handoff}`, statusCode: 429 });
    if (claim) await this.sessions.bindSession(key.id, selected.accountId, sessionBindings(headers));
    return selected;
  }
}
