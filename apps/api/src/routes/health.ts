import type { FastifyInstance } from 'fastify';
import { prisma } from '@nexus/database';
import type { CodexAdapter } from '@nexus/codex-adapter';
import type { RequestQueueService } from '../services/queue-service.js';
import { codexCircuitBreaker } from '../services/circuit-breaker.js';

export function registerHealthRoutes(
  app: FastifyInstance,
  deps: { queueService: RequestQueueService; codexAdapter: CodexAdapter },
): void {
  app.get('/health', async () => ({
    status: 'ok',
    service: 'nexus-codex-gateway-api',
    timestamp: new Date().toISOString(),
  }));

  app.get('/ready', async (_request, reply) => {
    let dbHealthy = false;
    try {
      await prisma.$queryRaw`SELECT 1`;
      dbHealthy = true;
    } catch {
      dbHealthy = false;
    }

    const redisHealthy = await deps.queueService.checkRedisHealth();
    const circuitState = codexCircuitBreaker.getState();
    const ready = dbHealthy;

    return reply.code(ready ? 200 : 503).send({
      status: ready ? 'ready' : 'degraded',
      checks: {
        database: dbHealthy ? 'up' : 'down',
        redis: redisHealthy ? 'up' : 'down',
        codexAdapterMode: deps.codexAdapter.mode,
        codexCircuitBreaker: circuitState,
      },
      timestamp: new Date().toISOString(),
    });
  });
}
