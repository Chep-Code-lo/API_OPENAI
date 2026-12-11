import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import type { AppConfig } from '@nexus/config';
import { prisma } from '@nexus/database';
import { ErrorCode, GatewayError } from '@nexus/shared';

export const CODEX_TURN_QUEUE = 'codex-turns';

export interface CodexTurnJobPayload {
  jobId: string;
  userId: string;
  accountId: string;
  threadId: string;
  turnId: string;
  prompt: string;
  modelId: string;
}

export class RequestQueueService {
  private redis: Redis | null = null;
  private queue: Queue<CodexTurnJobPayload> | null = null;
  private activePerUser = new Map<string, number>();

  constructor(private readonly config: AppConfig) {}

  getRedis(): Redis {
    if (!this.redis) {
      this.redis = new Redis(this.config.REDIS_URL, {
        maxRetriesPerRequest: null,
        lazyConnect: true,
      });
    }
    return this.redis;
  }

  getQueue(): Queue<CodexTurnJobPayload> {
    if (!this.queue) {
      this.queue = new Queue<CodexTurnJobPayload>(CODEX_TURN_QUEUE, {
        connection: { url: this.config.REDIS_URL },
        defaultJobOptions: {
          attempts: 3,
          backoff: { type: 'exponential', delay: 2000 },
          removeOnComplete: 100,
          removeOnFail: 200,
        },
      });
    }
    return this.queue;
  }

  async checkRedisHealth(): Promise<boolean> {
    try {
      const pong = await this.getRedis().ping();
      return pong === 'PONG';
    } catch {
      return false;
    }
  }

  acquireUserSlot(userId: string): void {
    const current = this.activePerUser.get(userId) ?? 0;
    if (current >= this.config.CODEX_MAX_CONCURRENT_PER_USER) {
      throw new GatewayError({
        code: ErrorCode.RATE_LIMITED,
        message: `Per-user concurrency limit (${this.config.CODEX_MAX_CONCURRENT_PER_USER}) reached.`,
        statusCode: 429,
        retryable: true,
        suggestedAction: 'Wait for an active request to complete or cancel an in-flight turn.',
      });
    }
    this.activePerUser.set(userId, current + 1);
  }

  releaseUserSlot(userId: string): void {
    const current = this.activePerUser.get(userId) ?? 0;
    if (current <= 1) this.activePerUser.delete(userId);
    else this.activePerUser.set(userId, current - 1);
  }

  async enqueueTurnJob(payload: CodexTurnJobPayload, idempotencyKey?: string): Promise<string> {
    if (idempotencyKey) {
      const existing = await prisma.job.findUnique({ where: { idempotencyKey } });
      if (existing) {
        throw new GatewayError({
          code: ErrorCode.DUPLICATE_REQUEST,
          message: 'A request with this idempotencyKey has already been submitted.',
          statusCode: 409,
          retryable: false,
          details: { existingJobId: existing.id },
        });
      }
    }

    const dbJob = await prisma.job.create({
      data: {
        id: payload.jobId,
        userId: payload.userId,
        accountId: payload.accountId,
        threadId: payload.threadId,
        turnId: payload.turnId,
        queueName: CODEX_TURN_QUEUE,
        idempotencyKey: idempotencyKey ?? null,
        status: 'QUEUED',
      },
    });

    try {
      const bullJob = await this.getQueue().add('execute-turn', payload, {
        jobId: dbJob.id,
      });
      await prisma.job.update({
        where: { id: dbJob.id },
        data: { bullJobId: bullJob.id ?? dbJob.id },
      });
    } catch {
      // If Redis is temporarily unavailable in dev, keep DB record for recovery
    }

    return dbJob.id;
  }

  async close(): Promise<void> {
    await this.queue?.close();
    if (this.redis) {
      await this.redis.quit().catch(() => {});
    }
  }
}
