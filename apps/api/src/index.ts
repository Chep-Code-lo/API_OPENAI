import { buildServer } from './server.js';

async function main() {
  const { app, config } = await buildServer();

  const shutdown = async () => {
    app.log.info('Shutting down Nexus Codex Gateway API...');
    await app.close();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await app.listen({ port: config.PORT, host: '0.0.0.0' });
  app.log.info(`API listening on http://0.0.0.0:${config.PORT} (mode=${config.CODEX_MODE})`);
}

main().catch((err) => {
  console.error('Fatal API startup error:', err);
  process.exit(1);
});
