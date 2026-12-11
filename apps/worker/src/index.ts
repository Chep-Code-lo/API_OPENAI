import { loadConfig } from "@nexus/config";
import { prisma } from "@nexus/database";

async function main() {
  const config = loadConfig();
  let running: Promise<void> | undefined;
  const cleanup = () => {
    if (running || !config.MAINTENANCE_ENABLED) return;
    running = (async () => {
      const take = config.MAINTENANCE_BATCH_SIZE;
      const now = new Date();
      const logs = await prisma.requestLog.findMany({
        where: {
          createdAt: {
            lt: new Date(Date.now() - config.LOG_RETENTION_DAYS * 86400000),
          },
        },
        select: { id: true },
        take,
        orderBy: { createdAt: "asc" },
      });
      if (logs.length)
        await prisma.requestLog.deleteMany({
          where: { id: { in: logs.map((row) => row.id) } },
        });
      const sessions = await prisma.nativeSession.findMany({
        where: { expiresAt: { lt: now } },
        select: { id: true },
        take,
        orderBy: { expiresAt: "asc" },
      });
      if (sessions.length)
        await prisma.nativeSession.deleteMany({
          where: { id: { in: sessions.map((row) => row.id) } },
        });
      const secrets = await prisma.apiKeySecret.findMany({
        where: { expiresAt: { lt: now } },
        select: { apiKeyId: true },
        take,
      });
      if (secrets.length)
        await prisma.apiKeySecret.deleteMany({
          where: { apiKeyId: { in: secrets.map((row) => row.apiKeyId) } },
        });
    })()
      .catch(() =>
        console.error("[maintenance] Cleanup failed; retrying next interval."),
      )
      .finally(() => {
        running = undefined;
      });
  };
  cleanup();
  const timer = setInterval(cleanup, 60_000);
  const shutdown = async () => {
    clearInterval(timer);
    await running;
    await prisma.$disconnect();
    process.exit(0);
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  console.info(
    "[maintenance] Bounded retention enabled. Inference is executed directly by the API; interrupted work is never replayed.",
  );
}
main().catch(() => {
  console.error("[maintenance] Startup failed.");
  process.exit(1);
});
