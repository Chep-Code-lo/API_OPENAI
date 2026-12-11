import { Redis } from "ioredis";
import type { AppConfig } from "@nexus/config";
import { prisma, type Prisma } from "@nexus/database";
import { ErrorCode, GatewayError } from "@nexus/shared";

// Immediate admission with a zero-length inference queue: overload fails fast.
// Only optional, coalesced statistics are deferred; authorization is never cached here.
export class RequestQueueService {
  private redis: Redis | null = null;
  private activePerUser = new Map<string, number>();
  private controllers = new Set<AbortController>();
  private writes = new Map<string, () => Promise<unknown>>();
  private scheduled = new Map<string, number>();
  private logs: Prisma.RequestLogCreateManyInput[] = [];
  private flushing?: Promise<void>;
  private draining = false;
  private health?: { expires: number; value: boolean };
  private timer: ReturnType<typeof setInterval>;
  constructor(private readonly config: AppConfig) {
    this.timer = setInterval(() => {
      void this.flush();
    }, 1000);
    this.timer.unref();
  }
  getRedis(): Redis {
    if (!this.redis) {
      this.redis = new Redis(this.config.REDIS_URL, {
        maxRetriesPerRequest: 1,
        connectTimeout: 2000,
        commandTimeout: 2000,
        lazyConnect: true,
        retryStrategy: (times) =>
          times > 3
            ? null
            : Math.min(2000, 200 * 2 ** times + Math.random() * 100),
      });
      this.redis.on("error", () => {});
    }
    return this.redis;
  }
  async checkRedisHealth(): Promise<boolean> {
    if (!this.config.REDIS_ENABLED) return true;
    if (this.health && this.health.expires > Date.now())
      return this.health.value;
    let value = false;
    try {
      value = (await this.getRedis().ping()) === "PONG";
    } catch {}
    this.health = { expires: Date.now() + 10000, value };
    return value;
  }
  acquireUserSlot(userId: string): void {
    if (this.draining)
      throw new GatewayError({
        code: ErrorCode.CODEX_UNAVAILABLE,
        message: "Gateway is draining for shutdown.",
        statusCode: 503,
      });
    const count = this.activePerUser.get(userId) ?? 0;
    if (count >= this.config.CODEX_MAX_CONCURRENT_PER_USER)
      throw new GatewayError({
        code: ErrorCode.RATE_LIMITED,
        message:
          "Gateway concurrency limit reached. Wait for an active request to finish.",
        statusCode: 429,
        retryable: true,
      });
    this.activePerUser.set(userId, count + 1);
  }
  releaseUserSlot(userId: string): void {
    const count = (this.activePerUser.get(userId) ?? 1) - 1;
    if (count > 0) this.activePerUser.set(userId, count);
    else this.activePerUser.delete(userId);
  }
  track(controller: AbortController): () => void {
    this.controllers.add(controller);
    return () => this.controllers.delete(controller);
  }
  beginDrain(): void {
    this.draining = true;
  }
  abortActive(): void {
    for (const controller of this.controllers) controller.abort();
  }
  defer(key: string, write: () => Promise<unknown>, intervalMs = 0): void {
    const now = Date.now();
    if (intervalMs && (this.scheduled.get(key) ?? 0) > now) return;
    if (
      !this.writes.has(key) &&
      this.writes.size >= this.config.BACKGROUND_WRITE_LIMIT
    )
      return;
    if (intervalMs) {
      this.scheduled.delete(key);
      this.scheduled.set(key, now + intervalMs);
      if (this.scheduled.size > this.config.BACKGROUND_WRITE_LIMIT)
        this.scheduled.delete(this.scheduled.keys().next().value!);
    }
    this.writes.set(key, write);
  }
  recordRequest(log: Prisma.RequestLogCreateManyInput): void {
    if (this.logs.length < this.config.BACKGROUND_WRITE_LIMIT)
      this.logs.push(log);
  }
  private flush(): Promise<void> {
    if (this.flushing) return this.flushing;
    const logs = this.logs.splice(0, 100);
    const batch = [...this.writes].slice(0, 25);
    for (const [key] of batch) this.writes.delete(key);
    const tasks = batch.map(([, operation]) => operation);
    if (logs.length)
      tasks.unshift(() =>
        prisma.requestLog.createMany({ data: logs, skipDuplicates: true }),
      );
    this.flushing = (async () => {
      for (let offset = 0; offset < tasks.length; offset += 4)
        await Promise.allSettled(
          tasks
            .slice(offset, offset + 4)
            .map((task) => Promise.resolve().then(task)),
        );
    })().finally(() => {
      this.flushing = undefined;
    });
    return this.flushing;
  }
  async close(): Promise<void> {
    this.beginDrain();
    this.abortActive();
    clearInterval(this.timer);
    await this.flushing;
    const deadline = Date.now() + 5000;
    while ((this.logs.length || this.writes.size) && Date.now() < deadline)
      await this.flush();
    this.redis?.disconnect();
    this.writes.clear();
    this.logs = [];
  }
}
