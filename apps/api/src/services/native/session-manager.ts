import { createHash } from "node:crypto";
import { prisma, type NativeSession } from "@nexus/database";
import { ErrorCode, GatewayError } from "@nexus/shared";
import { affinityError, type AffinityBinding } from './affinity.js';
const hash = (kind: string, value: string) =>
  createHash("sha256")
    .update(kind + ":" + value)
    .digest("hex");
const conflict = () => affinityError('Session affinity identifiers disagree or have expired.');
export class NativeSessionManager {
  // Affinity is immutable, not authorization. Every request still validates key grants and account state.
  private cache = new Map<string, NativeSession>();
  private pending = new Map<string, Promise<void>>();
  private key(keyId: string, kind: string, value: string) {
    return keyId + ":" + hash(kind, value);
  }
  private remember(entry: NativeSession) {
    const key = entry.keyId + ":" + entry.bindingHash;
    this.cache.delete(key);
    this.cache.set(key, entry);
    if (this.cache.size > 1024)
      this.cache.delete(this.cache.keys().next().value!);
  }

  async resolve(key: { id: string; accountIds: string[]; accountId: string; automatic: boolean; pinnedAccountId?: string }, bindings: AffinityBinding[]) {
    const values = [...new Set(bindings.map(binding => hash(binding.kind, binding.value)))];
    await Promise.all(values.map(value => this.pending.get(`${key.id}:${value}`)));
    const now = Date.now();
    const known = values.map(value => this.cache.get(`${key.id}:${value}`)).filter((entry): entry is NativeSession => Boolean(entry && entry.expiresAt.getTime() > now));
    const cached = new Set(known.map(entry => entry.bindingHash));
    const missing = values.filter(value => !cached.has(value));
    if (missing.length) {
      const rows = await prisma.nativeSession.findMany({ where: { keyId: key.id, bindingHash: { in: missing } } });
      if (rows.some(row => row.expiresAt.getTime() <= now)) throw conflict();
      for (const row of rows) { this.remember(row); known.push(row); }
    }
    const accounts = new Set(known.map(row => row.accountId));
    if (accounts.size > 1) throw affinityError('Session, response, or tool identifiers belong to different accounts.');
    const accountId = known[0]?.accountId;
    if (accountId && !key.accountIds.includes(accountId)) throw affinityError('This API key no longer has access to the original account. Update its allowed accounts to resume.');
    if (accountId && (key.pinnedAccountId ?? (!key.automatic ? key.accountId : accountId)) !== accountId) throw affinityError('The selected account differs from the original account.');
    return { accountId, kinds: new Set(known.map(row => row.kind)) };
  }

  async bindSession(keyId: string, accountId: string, bindings: AffinityBinding[]) {
    if (!bindings.length) return;
    const ordered = bindings.map(binding => {
      if (!binding.value || binding.value.length > 1000) throw conflict();
      return { ...binding, bindingHash: hash(binding.kind, binding.value) };
    })
      .filter(binding => {
        const entry = this.cache.get(`${keyId}:${binding.bindingHash}`);
        if (!entry) return true;
        if (entry.accountId !== accountId || entry.expiresAt <= new Date()) throw conflict();
        return false;
      })
      .sort((a, b) => a.bindingHash.localeCompare(b.bindingHash));
    if (!ordered.length) return;
    const entries = await prisma.$transaction(async tx => {
      const result: NativeSession[] = [];
      for (const { kind, bindingHash } of ordered) {
        const entry = await tx.nativeSession.upsert({
          where: { keyId_bindingHash: { keyId, bindingHash } },
          create: { keyId, accountId, kind, bindingHash, expiresAt: new Date(Date.now() + 30 * 86400000) },
          update: {},
        });
        if (entry.accountId !== accountId || entry.expiresAt <= new Date()) throw conflict();
        result.push(entry);
      }
      return result;
    });
    for (const entry of entries) this.remember(entry);
  }

  async lookup(keyId: string, kind: string, value: string) {
    const id = this.key(keyId, kind, value);
    await this.pending.get(id);
    const cached = this.cache.get(id);
    if (cached && cached.expiresAt.getTime() > Date.now()) return cached;
    this.cache.delete(id);
    const entry = await prisma.nativeSession.findFirst({
      where: {
        keyId,
        bindingHash: hash(kind, value),
        expiresAt: { gt: new Date() },
      },
    });
    if (entry) this.remember(entry);
    return entry;
  }
  bind(
    keyId: string,
    accountId: string,
    kind: string,
    value: string,
  ): Promise<void> {
    if (!value || value.length > 1000) return Promise.reject(conflict());
    const id = this.key(keyId, kind, value),
      cached = this.cache.get(id);
    if (cached && cached.expiresAt.getTime() > Date.now())
      return cached.accountId === accountId
        ? Promise.resolve()
        : Promise.reject(conflict());
    const pending = this.pending.get(id);
    if (pending)
      return pending.then(() => this.bind(keyId, accountId, kind, value));
    if (this.pending.size >= 1024)
      return Promise.reject(
        new GatewayError({
          code: ErrorCode.CODEX_UNAVAILABLE,
          statusCode: 503,
          message:
            "Session persistence is busy. Retry after active work completes.",
        }),
      );
    const bindingHash = hash(kind, value);
    const operation = (async () => {
      const entry = await prisma.nativeSession.upsert({
        where: { keyId_bindingHash: { keyId, bindingHash } },
        create: {
          keyId,
          accountId,
          bindingHash,
          kind,
          expiresAt: new Date(Date.now() + 30 * 86400000),
        },
        update: {},
      });
      if (entry.accountId !== accountId || entry.expiresAt <= new Date())
        throw conflict();
      this.remember(entry);
    })();
    this.pending.set(id, operation);
    void operation.finally(() => this.pending.delete(id)).catch(() => {});
    return operation;
  }
  async require(keyId: string, kind: string, value: string) {
    const entry = await this.lookup(keyId, kind, value);
    if (!entry)
      throw new GatewayError({
        code: ErrorCode.NOT_FOUND,
        message:
          "Unknown or expired upstream response/session. Supply full history with an explicit account; upstream state is never moved between identities.",
        statusCode: 404,
      });
    return entry;
  }
}
