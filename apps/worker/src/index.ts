import { Worker, type Job } from 'bullmq';
import { createCodexAdapter } from '@nexus/codex-adapter';
import { loadConfig } from '@nexus/config';
import { prisma } from '@nexus/database';

const CODEX_TURN_QUEUE = 'codex-turns';

interface TurnJobPayload {
  jobId: string;
  userId: string;
  accountId: string;
  threadId: string;
  turnId: string;
  prompt: string;
  modelId: string;
}

async function recoverStuckJobs(): Promise<void> {
  const result = await prisma.job.updateMany({
    where: { status: 'ACTIVE' },
    data: { status: 'QUEUED', lastError: 'Recovered after worker restart' },
  });
  if (result.count > 0) {
    console.info(`[worker] Recovered ${result.count} in-flight jobs after restart.`);
  }
}

async function resumeEligibleRateLimitedAccounts(): Promise<void> {
  const now = new Date();
  const expired = await prisma.codexAccount.findMany({
    where: {
      status: 'RATE_LIMITED',
      rateLimitResetAt: { lte: now },
    },
  });

  for (const acc of expired) {
    await prisma.$transaction([
      prisma.codexAccount.update({
        where: { id: acc.id },
        data: { status: 'AVAILABLE', rateLimitResetAt: null, lastErrorCode: null, lastErrorMessage: null },
      }),
      prisma.rateLimitEvent.updateMany({
        where: { accountId: acc.id, resolvedAt: null },
        data: { resolvedAt: now },
      }),
      prisma.job.updateMany({
        where: { accountId: acc.id, status: 'PAUSED_RATE_LIMIT' },
        data: { status: 'QUEUED', lastError: null },
      }),
      prisma.notification.create({
        data: {
          userId: acc.ownerId,
          type: 'RATE_LIMIT_RESOLVED',
          title: `Rate limit cleared for ${acc.label}`,
          message: 'Provider rate-limit window has elapsed. Eligible queued jobs have been resumed.',
        },
      }),
    ]);
  }
}

async function cleanupExpiredLogs(retentionDays: number): Promise<void> {
  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
  await prisma.requestLog.deleteMany({
    where: { createdAt: { lt: cutoff } },
  });
}

async function main() {
  const config = loadConfig();
  const codexAdapter = createCodexAdapter(config);

  await recoverStuckJobs();

  const worker = new Worker<TurnJobPayload>(
    CODEX_TURN_QUEUE,
    async (job: Job<TurnJobPayload>) => {
      // Background tracking & retry orchestration for queued turns
      const dbJob = await prisma.job.findUnique({ where: { id: job.data.jobId } });
      if (!dbJob || dbJob.status === 'COMPLETED' || dbJob.status === 'CANCELLED') {
        return { skipped: true };
      }
      await prisma.job.update({
        where: { id: dbJob.id },
        data: { attempts: { increment: 1 } },
      });
      return { tracked: true };
    },
    {
      connection: { url: config.REDIS_URL },
      concurrency: 5,
    },
  );

  worker.on('failed', (job, err) => {
    console.error(`[worker] Job ${job?.id} failed:`, err.message);
  });

  const recoveryInterval = setInterval(() => {
    resumeEligibleRateLimitedAccounts().catch((err) => {
      console.error('[worker] Rate-limit recovery check failed:', err);
    });
  }, 15_000);

  const retentionInterval = setInterval(() => {
    cleanupExpiredLogs(config.LOG_RETENTION_DAYS).catch((err) => {
      console.error('[worker] Log retention cleanup failed:', err);
    });
  }, 60 * 60 * 1000);

  const shutdown = async () => {
    clearInterval(recoveryInterval);
    clearInterval(retentionInterval);
    await worker.close();
    await codexAdapter.shutdown();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  console.info(`[worker] Nexus Codex Gateway worker started (mode=${config.CODEX_MODE})`);
}

main().catch((err) => {
  console.error('Fatal worker startup error:', err);
  process.exit(1);
});
