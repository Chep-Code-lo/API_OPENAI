import { createHash } from 'node:crypto';
import { prisma } from '@nexus/database';
import { ErrorCode, GatewayError } from '@nexus/shared';
const hash = (kind: string, value: string) => createHash('sha256').update(kind + ':' + value).digest('hex');
const conflict = () => new GatewayError({ code: ErrorCode.INVALID_REQUEST, message: 'Session affinity mismatch. Continue with the original authorized account and API key.', statusCode: 409 });
export class NativeSessionManager {
  async lookup(keyId: string, kind: string, value: string) {
    return prisma.nativeSession.findFirst({ where: { keyId, bindingHash: hash(kind, value), expiresAt: { gt: new Date() } } });
  }
  async bind(keyId: string, accountId: string, kind: string, value: string) {
    if (!value || value.length > 1000) throw conflict();
    const bindingHash = hash(kind, value);
    const entry = await prisma.nativeSession.upsert({
      where: { keyId_bindingHash: { keyId, bindingHash } },
      create: { keyId, accountId, bindingHash, kind, expiresAt: new Date(Date.now() + 30 * 86400000) },
      update: {},
    });
    if (entry.accountId !== accountId || entry.expiresAt <= new Date()) throw conflict();
  }
  async require(keyId: string, kind: string, value: string) {
    const entry = await this.lookup(keyId, kind, value);
    if (!entry) throw new GatewayError({ code: ErrorCode.NOT_FOUND, message: 'Unknown or expired upstream response/session. Supply full history with an explicit account; upstream state is never moved between identities.', statusCode: 404 });
    return entry;
  }
}
