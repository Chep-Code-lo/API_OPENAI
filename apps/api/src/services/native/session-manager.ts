import { createHash } from "node:crypto";
import { prisma, type NativeSession } from "@nexus/database";
import { ErrorCode, GatewayError } from "@nexus/shared";
const hash = (kind: string, value: string) =>
  createHash("sha256")
    .update(kind + ":" + value)
    .digest("hex");
const conflict = () =>
  new GatewayError({
    code: ErrorCode.INVALID_REQUEST,
    message:
      "Session affinity mismatch. Continue with the original authorized account and API key.",
    statusCode: 409,
  });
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
