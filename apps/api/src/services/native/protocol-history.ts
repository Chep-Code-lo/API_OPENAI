import { createHash, createHmac } from 'node:crypto';
import { prisma } from '@nexus/database';
import { encryptSecret, decryptSecret } from '@nexus/security';
import type { ProtocolSnapshot } from './retained-responses.js';

// The observed upstream response selects an immutable generation, including on forks.
export class ProtocolHistory {
  private writers = 0;
  constructor(private readonly secret: string) {}
  private ref(scope: string, responseId: string) {
    return createHmac('sha256', this.secret).update(JSON.stringify([scope, responseId])).digest('hex');
  }
  async load(keyId: string, scope: string, responseId: string): Promise<ProtocolSnapshot | undefined> {
    let ref = this.ref(scope, responseId);
    const deltas: ProtocolSnapshot['items'][] = [];
    let prefix: string | undefined;
    for (let depth = 0; depth < 8; depth++) {
      const row = await prisma.nativeProtocolHistory.findFirst({ where: { ref, keyId, expiresAt: { gt: new Date() } } });
      if (!row) return;
      const envelope = JSON.parse(decryptSecret(row.payload, this.secret));
      if (envelope.format !== 1 || envelope.ref !== ref || envelope.keyId !== keyId ||
          !Array.isArray(envelope.snapshot?.items) || typeof envelope.snapshot.prefix !== 'string') return;
      prefix ??= envelope.snapshot.prefix;
      if (prefix !== envelope.snapshot.prefix) return;
      deltas.unshift(envelope.snapshot.items);
      if (!envelope.parent) return { items: deltas.flat(), prefix: envelope.snapshot.prefix };
      ref = envelope.parent;
    }
  }
  async publish(keyId: string, scope: string, responseId: string, snapshot: ProtocolSnapshot, previous?: string, deltaCount?: number) {
    if (this.writers >= 4) return;
    this.writers++;
    try {
      const ref = this.ref(scope, responseId);
      await prisma.$transaction(async tx => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(68113225)`;
        let parent: string | undefined;
        let depth = 0;
        if (previous && deltaCount !== undefined && deltaCount > 0 && deltaCount < snapshot.items.length) {
          const parentRef = this.ref(scope, previous);
          const row = await tx.nativeProtocolHistory.findFirst({ where: { ref: parentRef, keyId, expiresAt: { gt: new Date() } } });
          if (row) {
            const prior = JSON.parse(decryptSecret(row.payload, this.secret));
            const prefixHash = createHash('sha256').update(JSON.stringify(snapshot.items.slice(0, -deltaCount))).digest('hex');
            if (prior.ref === parentRef && prior.keyId === keyId && prior.digest === prefixHash && prior.depth < 7 &&
                prior.snapshot.prefix === snapshot.prefix && prior.count === snapshot.items.length - deltaCount) {
              parent = parentRef;
              depth = prior.depth + 1;
            }
          }
        }
        const stored = parent ? { prefix: snapshot.prefix, items: snapshot.items.slice(-deltaCount!) } : snapshot;
        const digest = createHash('sha256').update(JSON.stringify(snapshot.items)).digest('hex');
        const payload = encryptSecret(JSON.stringify({ format: 1, ref, keyId, parent, depth, digest, count: snapshot.items.length, snapshot: stored }), this.secret);
        await tx.nativeProtocolHistory.deleteMany({ where: { expiresAt: { lte: new Date() } } });
        await tx.nativeProtocolHistory.createMany({ data: [{ keyId, ref, payload, expiresAt: new Date(Date.now() + 86400000) }], skipDuplicates: true });
        await tx.$executeRaw`DELETE FROM "NativeProtocolHistory" WHERE ref IN (SELECT ref FROM "NativeProtocolHistory" ORDER BY "expiresAt" DESC, ref OFFSET 64)`;
      });
    } finally {
      this.writers--;
    }
  }
}
