import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import {
  assertAccountOwnership,
  buildSiwcAuthorizeUrl,
  exchangeSiwcCode,
  isLiveSiwcEnabled,
} from '@nexus/auth';
import type { CodexAdapter } from '@nexus/codex-adapter';
import type { AppConfig } from '@nexus/config';
import { prisma, type AccountStatus } from '@nexus/database';
import { decryptSecret, encryptSecret, maskEmail } from '@nexus/security';
import {
  connectAccountSchema,
  ErrorCode,
  GatewayError,
  updateAccountSchema,
  UserRole,
} from '@nexus/shared';
import { requireAuth } from '../middleware/auth.js';
import {
  createMockDevAccount,
  getAuthorizedCodexContext,
  getAccountById,
  listAccounts,
  testAccountConnection,
  toSafeAccount,
  disconnectManagedAccount,
} from '../services/account-service.js';
import { getEffectiveSiwcConfig } from '../services/siwc-config.js';
import { CodexLoginService } from '../services/codex-login.js';
import { refreshAccountQuota } from '../services/account-health.js';

const resetOperations = new Map<string, { key: string; operation: Promise<unknown> }>();
const OAUTH_TX_COOKIE = 'nexus_siwc_tx';

export function registerAccountRoutes(
  app: FastifyInstance,
  deps: { config: AppConfig; codexAdapter: CodexAdapter; codexLogins?: CodexLoginService },
): void {
  const { config, codexAdapter } = deps;
  const codexLogins = deps.codexLogins ?? new CodexLoginService(config);
  app.addHook('onClose', () => codexLogins.close());

  app.get('/api/v1/accounts/login/:loginId', { preHandler: requireAuth }, async (request) => {
    const { loginId } = request.params as { loginId: string };
    return codexLogins.status(loginId, request.authUser!.id);
  });
  app.post('/api/v1/accounts/:id/quota', { preHandler: requireAuth }, async request => {
    const { id } = request.params as { id: string };
    return { quota: await refreshAccountQuota(id, request.authUser!.id, config, codexAdapter) };
  });
  app.post('/api/v1/accounts/:id/reset-credit', { preHandler: requireAuth }, async request => {
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const body = z.object({ confirmed: z.literal(true), idempotencyKey: z.string().uuid(), creditId: z.string().min(1).max(512).optional() }).parse(request.body);
    const ownerId = request.authUser!.id;
    const auth = await getAuthorizedCodexContext(id, ownerId, config, true);
    if (await prisma.nativeProvider.findUnique({ where: { accountId: id }, select: { id: true } }) || !codexAdapter.consumeResetCredit) throw new GatewayError({ code: ErrorCode.INVALID_REQUEST, statusCode: 501, message: 'Reset credits require an officially connected ChatGPT App Server account.' });
    const running = resetOperations.get(id);
    if (running) {
      if (running.key === body.idempotencyKey) return running.operation;
      throw new GatewayError({ code: ErrorCode.CONFLICT, statusCode: 409, message: 'A reset operation is already pending for this account.' });
    }
    const operation = (async () => {
      await prisma.auditLog.create({ data: { actorId: ownerId, action: 'RESET_CREDIT_REQUESTED', targetType: 'CodexAccount', targetId: id, metadata: { idempotencyKey: body.idempotencyKey, confirmed: true } } });
      // The upstream owns eligibility and enforces idempotency, including retries
      // after an ambiguous timeout. Never generate a replacement key server-side.
      const result = await codexAdapter.consumeResetCredit!(auth, { idempotencyKey: body.idempotencyKey, ...(body.creditId ? { creditId: body.creditId } : {}) });
      await prisma.auditLog.create({ data: { actorId: ownerId, action: 'RESET_CREDIT_RESULT', targetType: 'CodexAccount', targetId: id, metadata: { idempotencyKey: body.idempotencyKey, outcome: result.outcome } } });
      let quota; try { quota = await refreshAccountQuota(id, ownerId, config, codexAdapter); } catch { /* A failed refresh must not automatically repeat redemption. */ }
      return { outcome: result.outcome, quota };
    })();
    resetOperations.set(id, { key: body.idempotencyKey, operation });
    try { return await operation; } finally { resetOperations.delete(id); }
  });

  app.delete('/api/v1/accounts/login/:loginId', { preHandler: requireAuth }, async (request) => {
    const { loginId } = request.params as { loginId: string };
    await codexLogins.cancel(loginId, request.authUser!.id);
    return { ok: true };
  });

  app.get('/api/v1/accounts', { preHandler: requireAuth }, async (request) => {
    const query = request.query as { search?: string; status?: AccountStatus };
    const accounts = await listAccounts(request.authUser!, query);
    const effective = await getEffectiveSiwcConfig(config);
    return {
      accounts,
      siwcConfigured: isLiveSiwcEnabled(effective),
      codexMode: codexAdapter.mode,
      codexLoginAvailable: codexAdapter.mode === 'app-server',
    };
  });

  app.post('/api/v1/accounts/connect', { preHandler: requireAuth }, async (request, reply) => {
    const body = connectAccountSchema.parse(request.body);

    if (body.mode === 'codex') {
      return codexLogins.start(request.authUser!, body.label, body.loginType);
    }

    if (body.mode === 'dev_mock') {
      const account = await createMockDevAccount(request.authUser!, body.label, config);
      return reply.code(201).send({ mode: 'dev_mock', account });
    }

    const effective = await getEffectiveSiwcConfig(config);
    const siwc = buildSiwcAuthorizeUrl(effective);
    const txPayload = encryptSecret(
      JSON.stringify({
        userId: request.authUser!.id,
        label: body.label,
        state: siwc.state,
        nonce: siwc.nonce,
        codeVerifier: siwc.codeVerifier,
        createdAt: Date.now(),
      }),
      config.ENCRYPTION_MASTER_KEY,
    );

    reply.setCookie(OAUTH_TX_COOKIE, txPayload, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: config.COOKIE_SECURE,
      maxAge: 600,
    });

    return reply.send({
      mode: 'siwc',
      authorizeUrl: siwc.authorizeUrl,
    });
  });

  app.get('/api/v1/accounts/oauth/callback', { preHandler: requireAuth }, async (request, reply) => {
    const query = request.query as { code?: string; state?: string; error?: string; error_description?: string };
    const rawTx = request.cookies?.[OAUTH_TX_COOKIE];
    reply.clearCookie(OAUTH_TX_COOKIE, { path: '/' });

    if (query.error) {
      throw new GatewayError({
        code: ErrorCode.INVALID_OAUTH_AUTH,
        message: `OAuth authorization failed: ${query.error_description ?? query.error}`,
        statusCode: 400,
      });
    }

    if (!rawTx || !query.code || !query.state) {
      throw new GatewayError({
        code: ErrorCode.INVALID_OAUTH_AUTH,
        message: 'Missing OAuth callback code, state, or transaction cookie.',
        statusCode: 400,
      });
    }

    const tx = JSON.parse(decryptSecret(rawTx, config.ENCRYPTION_MASTER_KEY)) as {
      userId: string;
      label: string;
      state: string;
      nonce: string;
      codeVerifier: string;
    };

    if (tx.userId !== request.authUser!.id || tx.state !== query.state) {
      throw new GatewayError({
        code: ErrorCode.INVALID_OAUTH_AUTH,
        message: 'OAuth state validation failed.',
        statusCode: 400,
      });
    }

    const effective = await getEffectiveSiwcConfig(config);
    const tokens = await exchangeSiwcCode(effective, {
      code: query.code,
      codeVerifier: tx.codeVerifier,
      expectedNonce: tx.nonce,
    });

    const encAccess = encryptSecret(tokens.accessToken, config.ENCRYPTION_MASTER_KEY);
    const encRefresh = tokens.refreshToken
      ? encryptSecret(tokens.refreshToken, config.ENCRYPTION_MASTER_KEY)
      : null;
    const encId = tokens.idToken ? encryptSecret(tokens.idToken, config.ENCRYPTION_MASTER_KEY) : null;

    const account = await prisma.$transaction(async (db) => {
      const oauth = await db.oAuthConnection.upsert({
        where: {
          userId_provider_subject: {
            userId: request.authUser!.id,
            provider: 'openai_siwc',
            subject: tokens.subject,
          },
        },
        create: {
          userId: request.authUser!.id,
          provider: 'openai_siwc',
          subject: tokens.subject,
          encryptedAccessToken: encAccess,
          encryptedRefreshToken: encRefresh,
          encryptedIdToken: encId,
          scopes: tokens.scope ?? config.SIWC_SCOPES,
          tokenExpiresAt: tokens.expiresIn ? new Date(Date.now() + tokens.expiresIn * 1000) : null,
        },
        update: {
          encryptedAccessToken: encAccess,
          encryptedRefreshToken: encRefresh,
          encryptedIdToken: encId,
          revokedAt: null,
          lastRefreshedAt: new Date(),
          tokenExpiresAt: tokens.expiresIn ? new Date(Date.now() + tokens.expiresIn * 1000) : null,
        },
      });

      const existingAcc = await db.codexAccount.findUnique({
        where: { oauthConnectionId: oauth.id },
      });

      const saved = existingAcc
        ? await db.codexAccount.update({
            where: { id: existingAcc.id },
            data: {
              label: tx.label,
              displayName: tokens.displayName ?? existingAcc.displayName,
              maskedEmail: tokens.email ? maskEmail(tokens.email) : existingAcc.maskedEmail,
              status: 'CONNECTED',
              lastAuthAt: new Date(),
              lastErrorCode: null,
              lastErrorMessage: null,
            },
          })
        : await db.codexAccount.create({
            data: {
              ownerId: request.authUser!.id,
              oauthConnectionId: oauth.id,
              label: tx.label,
              displayName: tokens.displayName ?? 'ChatGPT Subscriber',
              maskedEmail: maskEmail(tokens.email),
              subscriptionPlan: 'UNKNOWN',
              status: 'CONNECTED',
              lastAuthAt: new Date(),
            },
          });

      await db.auditLog.create({
        data: {
          actorId: request.authUser!.id,
          action: 'ACCOUNT_CONNECTED_SIWC',
          targetType: 'CodexAccount',
          targetId: saved.id,
        },
      });

      return saved;
    });

    return reply.redirect(`${config.APP_URL}/accounts?connected=${account.id}`);
  });

  app.get('/api/v1/accounts/:id', { preHandler: requireAuth }, async (request) => {
    const { id } = request.params as { id: string };
    const account = await getAccountById(id, request.authUser!);
    return { account };
  });

  app.patch('/api/v1/accounts/:id', { preHandler: requireAuth }, async (request) => {
    const { id } = request.params as { id: string };
    const body = updateAccountSchema.parse(request.body);
    const existing = await prisma.codexAccount.findUnique({ where: { id } });
    if (!existing) {
      throw new GatewayError({ code: ErrorCode.NOT_FOUND, message: 'Account not found.', statusCode: 404 });
    }
    assertAccountOwnership(existing.ownerId, request.authUser!.id, request.authUser!.role as UserRole, false);

    const updated = await prisma.codexAccount.update({
      where: { id },
      data: {
        ...(body.label !== undefined ? { label: body.label } : {}),
        ...(body.disabled !== undefined
          ? { disabled: body.disabled, status: body.disabled ? 'DISABLED' : 'CONNECTED' }
          : {}),
      },
      include: { owner: { select: { id: true, name: true, email: true } } },
    });

    return { account: toSafeAccount(updated) };
  });

  app.delete('/api/v1/accounts/:id', { preHandler: requireAuth }, async (request) => {
    const { id } = request.params as { id: string };
    return disconnectManagedAccount(id, request.authUser!, config, codexAdapter);
  });

  app.post('/api/v1/accounts/:id/test', { preHandler: requireAuth }, async (request) => {
    const { id } = request.params as { id: string };
    const account = await testAccountConnection(id, request.authUser!, config, codexAdapter);
    return { account };
  });

  app.post('/api/v1/accounts/:id/refresh', { preHandler: requireAuth }, async (request) => {
    const { id } = request.params as { id: string };
    const account = await testAccountConnection(id, request.authUser!, config, codexAdapter);
    return { account };
  });
}
