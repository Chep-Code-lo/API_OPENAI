import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../../apps/api/src/server.js';
import { loadConfig } from '../../packages/config/src/index.js';

describe('API Contract & Security Integration Tests', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    const config = loadConfig({
      NODE_ENV: 'test',
      CODEX_MODE: 'mock',
      ENABLE_LIVE_SIWC: 'false',
    });
    const built = await buildServer({ config });
    app = built.app;
  });

  afterAll(async () => {
    await app?.close();
  });

  it('GET /health returns 200 ok with X-Request-Id', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['x-request-id']).toBeTruthy();
    const body = res.json();
    expect(body.status).toBe('ok');
  });

  it('serves Swagger documentation and static assets after dependency updates', async () => {
    const html = await app.inject({ method: 'GET', url: '/docs/' });
    expect(html.statusCode).toBe(200);
    const asset = await app.inject({ method: 'GET', url: '/docs/static/swagger-ui.css' });
    expect(asset.statusCode).toBe(200);
    expect(asset.headers['content-type']).toContain('text/css');
  });

  it('rejects unauthenticated requests to private endpoints with 401 structured error', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/accounts' });
    expect(res.statusCode).toBe(401);
    const body = res.json();
    expect(body.code).toBe('UNAUTHORIZED');
    expect(body.requestId).toBeTruthy();
    expect(body.retryable).toBe(false);
  });

  it('validates login payload with Zod and returns 400 INVALID_REQUEST on malformed input', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'not-an-email', password: '' },
    });
    expect(res.statusCode).toBe(400);
    const body = res.json();
    expect(body.code).toBe('INVALID_REQUEST');
    expect(body.requestId).toBeTruthy();
  });

  it('exposes OpenAPI JSON documentation at /docs/json', async () => {
    const res = await app.inject({ method: 'GET', url: '/docs/json' });
    expect(res.statusCode).toBe(200);
    const spec = res.json();
    expect(spec.openapi).toBeDefined();
    expect(spec.info.title).toBe('Nexus Codex Gateway API');
  });
});
