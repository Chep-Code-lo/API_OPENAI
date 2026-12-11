import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import websocket from '@fastify/websocket';
import { ZodError } from 'zod';
import { createCodexAdapter, type CodexAdapter } from '@nexus/codex-adapter';
import { loadConfig, type AppConfig } from '@nexus/config';
import { prisma } from '@nexus/database';
import { redactSecrets } from '@nexus/security';
import { ErrorCode, GatewayError } from '@nexus/shared';
import { RequestQueueService } from './services/queue-service.js';
import { registerHealthRoutes } from './routes/health.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerAccountRoutes } from './routes/accounts.js';
import { registerModelRoutes } from './routes/models.js';
import { registerThreadRoutes } from './routes/threads.js';
import { registerObservabilityRoutes } from './routes/observability.js';
import { registerTeamRoutes } from './routes/team.js';
import { registerSettingsRoutes } from './routes/settings.js';
import { registerApiKeyRoutes } from './routes/api-keys.js';
import { registerCompatibleRoutes } from './routes/compatible.js';
import type { ResponseRunner } from './services/responses-bridge.js';
import { registerMcpRoutes } from './routes/mcp.js';
import { CodexLoginService } from './services/codex-login.js';
import { registerProviderRoutes } from './routes/providers.js';
import { nativeRequestAccounts } from './services/native/protocol.js';

export interface BuildServerOptions {
  config?: AppConfig;
  codexAdapter?: CodexAdapter;
  responseRunner?: ResponseRunner;
}

export async function buildServer(options: BuildServerOptions = {}): Promise<{
  app: FastifyInstance;
  config: AppConfig;
  queueService: RequestQueueService;
  codexAdapter: CodexAdapter;
}> {
  const config = options.config ?? loadConfig();
  const codexAdapter = options.codexAdapter ?? createCodexAdapter(config);
  const queueService = new RequestQueueService(config);

  const app = Fastify({
    logger: {
      level: config.LOG_LEVEL,
      redact: [
        'req.headers.authorization',
        'req.headers.cookie',
        '*.password',
        '*.accessToken',
        '*.refreshToken',
      ],
    },
    genReqId: (req) => {
      const header = req.headers['x-request-id'];
      return typeof header === 'string' && header.length > 0 ? header : randomUUID();
    },
  });

  await app.register(cookie, {
    secret: config.SESSION_SECRET,
  });
  await app.register(websocket, { options: { maxPayload: config.NATIVE_BODY_LIMIT_BYTES, perMessageDeflate: false } });

  await app.register(cors, {
    origin: config.CORS_ORIGIN.split(',').map((s) => s.trim()),
    credentials: true,
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
      },
    },
  });

  await app.register(rateLimit, {
    max: 120,
    timeWindow: '1 minute',
  });

  await app.register(swagger, {
    openapi: {
      info: {
        title: 'Nexus Codex Gateway API',
        description:
          'Self-hosted gateway for managing authorized ChatGPT subscription accounts and OpenAI Codex App Server sessions.',
        version: '1.0.0',
      },
      servers: [{ url: config.API_URL }],
    },
  });

  await app.register(swaggerUi, {
    routePrefix: '/docs',
  });

  app.addHook('onSend', async (request, reply) => {
    reply.header('X-Request-Id', request.id);
  });

  app.addHook('onResponse', async (request, reply) => {
    if (request.authUser && (request.url.startsWith('/api/v1/') || request.url.startsWith('/v1/'))) {
      const durationMs = Math.round(reply.elapsedTime ?? 0);
      await prisma.requestLog
        .create({
          data: {
            requestId: request.id,
            userId: request.authUser.id,
            ...(nativeRequestAccounts.get(request) ? { accountId: nativeRequestAccounts.get(request) } : {}),
            method: request.method,
            path: request.url.split('?')[0] ?? request.url,
            statusCode: reply.statusCode,
            durationMs,
          },
        })
        .catch(() => {});
    }
  });

  app.setErrorHandler((error, request, reply) => {
    const requestId = request.id;

    if (error instanceof GatewayError) {
      return reply.code(error.statusCode).send(error.toJSON(requestId));
    }

    if (error instanceof ZodError) {
      const gw = new GatewayError({
        code: ErrorCode.INVALID_REQUEST,
        message: 'Validation failed for request payload.',
        statusCode: 400,
        retryable: false,
        suggestedAction: 'Fix the invalid fields and resubmit.',
        details: { issues: error.issues },
      });
      return reply.code(400).send(gw.toJSON(requestId));
    }

    const safeMessage = redactSecrets(error instanceof Error ? error.message : 'Internal server error');
    request.log.error({ err: safeMessage, requestId }, 'Unhandled API error');

    const gw = new GatewayError({
      code: ErrorCode.INTERNAL_ERROR,
      message: config.NODE_ENV === 'production' ? 'An internal error occurred.' : safeMessage,
      statusCode: 500,
      retryable: false,
      suggestedAction: 'Provide the requestId to your administrator.',
    });
    return reply.code(500).send(gw.toJSON(requestId));
  });

  registerHealthRoutes(app, { queueService, codexAdapter });
  registerAuthRoutes(app, config);
  const codexLogins = new CodexLoginService(config);
  registerAccountRoutes(app, { config, codexAdapter, codexLogins });
  registerModelRoutes(app);
  registerThreadRoutes(app, { config, codexAdapter, queueService });
  registerObservabilityRoutes(app);
  registerTeamRoutes(app);
  registerSettingsRoutes(app, config);
  registerApiKeyRoutes(app, config);
  registerProviderRoutes(app, config);
  registerCompatibleRoutes(app, { config, codexAdapter, queueService, responseRunner: options.responseRunner });
  registerMcpRoutes(app, { config, adapter: codexAdapter, logins: codexLogins });

  app.addHook('onClose', async () => {
    await codexAdapter.shutdown();
    await queueService.close();
  });

  return { app, config, queueService, codexAdapter };
}
