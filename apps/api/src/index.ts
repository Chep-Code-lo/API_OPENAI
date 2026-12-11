import { buildServer } from "./server.js";

async function main() {
  const { app, config, queueService } = await buildServer();
  let stopping = false;

  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    queueService.beginDrain();
    const abort = setTimeout(() => queueService.abortActive(), 15_000);
    const force = setTimeout(() => process.exit(1), 25_000);
    force.unref();
    app.log.info("Shutting down Nexus Codex Gateway API...");
    await app.close();
    clearTimeout(abort);
    clearTimeout(force);
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  await app.listen({ port: config.PORT, host: config.HOST });
  app.log.info(
    `API listening on http://${config.HOST}:${config.PORT} (mode=${config.CODEX_MODE})`,
  );
}

main().catch((err) => {
  console.error("Fatal API startup error:", err);
  process.exit(1);
});
