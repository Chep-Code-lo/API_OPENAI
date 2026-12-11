import { resolve } from "node:path";
import { rm } from "node:fs/promises";
import {
  assertAccountOwnership,
  hasMinimumRole,
  isLiveSiwcEnabled,
  refreshSiwcToken,
  type SafeUser,
} from "@nexus/auth";
import type { CodexAdapter, CodexAuthContext } from "@nexus/codex-adapter";
import type { AppConfig } from "@nexus/config";
import { prisma, type AccountStatus, type CodexAccount } from "@nexus/database";
import { decryptSecret, encryptSecret, maskEmail } from "@nexus/security";
import { ErrorCode, GatewayError, UserRole } from "@nexus/shared";
import { getEffectiveSiwcConfig } from "./siwc-config.js";
import { managedCodexHome } from "./managed-home.js";
import { syncNativeModels } from "./native/account-manager.js";

const tokenRefreshes = new Map<string, Promise<string>>();

export interface SafeAccountView {
  id: string;
  ownerId: string;
  owner?: { id: string; name: string; email: string };
  label: string;
  displayName: string;
  maskedEmail: string;
  subscriptionPlan: CodexAccount["subscriptionPlan"];
  status: CodexAccount["status"];
  lastAuthAt: Date | null;
  lastSuccessAt: Date | null;
  rateLimitResetAt: Date | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  disabled: boolean;
  modelsCount?: number;
  createdAt: Date;
  updatedAt: Date;
  cooldownUntil: Date | null;
  quotaCheckedAt: Date | null;
  quotaSnapshot: CodexAccount["quotaSnapshot"];
}

export function toSafeAccount(
  account: CodexAccount & {
    owner?: { id: string; name: string; email: string };
    _count?: { models: number };
  },
): SafeAccountView {
  return {
    id: account.id,
    ownerId: account.ownerId,
    ...(account.owner ? { owner: account.owner } : {}),
    label: account.label,
    displayName: account.displayName,
    maskedEmail: account.maskedEmail,
    subscriptionPlan: account.subscriptionPlan,
    status: account.status,
    lastAuthAt: account.lastAuthAt,
    lastSuccessAt: account.lastSuccessAt,
    rateLimitResetAt: account.rateLimitResetAt,
    lastErrorCode: account.lastErrorCode,
    lastErrorMessage: account.lastErrorMessage,
    disabled: account.disabled,
    ...(account._count ? { modelsCount: account._count.models } : {}),
    createdAt: account.createdAt,
    updatedAt: account.updatedAt,
    cooldownUntil: account.cooldownUntil,
    quotaCheckedAt: account.quotaCheckedAt,
    quotaSnapshot: account.quotaSnapshot,
  };
}

export async function listAccounts(
  user: SafeUser,
  filters: { search?: string; status?: AccountStatus } = {},
): Promise<SafeAccountView[]> {
  const isAdmin = hasMinimumRole(user.role as UserRole, UserRole.ADMIN);

  const accounts = await prisma.codexAccount.findMany({
    where: {
      ...(isAdmin ? {} : { ownerId: user.id }),
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.search
        ? {
            OR: [
              { label: { contains: filters.search, mode: "insensitive" } },
              {
                displayName: { contains: filters.search, mode: "insensitive" },
              },
              {
                maskedEmail: { contains: filters.search, mode: "insensitive" },
              },
            ],
          }
        : {}),
    },
    include: {
      owner: { select: { id: true, name: true, email: true } },
      _count: { select: { models: true } },
    },
    orderBy: { createdAt: "desc" },
  });

  return accounts.map(toSafeAccount);
}

export async function getAccountById(accountId: string, user: SafeUser) {
  const account = await prisma.codexAccount.findUnique({
    where: { id: accountId },
    include: {
      owner: { select: { id: true, name: true, email: true } },
      models: { orderBy: { modelId: "asc" } },
      usageSnapshots: { orderBy: { capturedAt: "desc" }, take: 10 },
      rateLimitEvents: { orderBy: { createdAt: "desc" }, take: 10 },
    },
  });

  if (!account) {
    throw new GatewayError({
      code: ErrorCode.NOT_FOUND,
      message: "Account not found.",
      statusCode: 404,
      retryable: false,
    });
  }

  assertAccountOwnership(account.ownerId, user.id, user.role as UserRole, true);
  return {
    ...toSafeAccount(account),
    models: account.models,
    usageSnapshots: account.usageSnapshots,
    rateLimitEvents: account.rateLimitEvents,
  };
}

export async function createMockDevAccount(
  user: SafeUser,
  label: string,
  config: AppConfig,
): Promise<SafeAccountView> {
  if (config.NODE_ENV === "production" || config.CODEX_MODE !== "mock") {
    throw new GatewayError({
      code: ErrorCode.PERMISSION_DENIED,
      message:
        "Mock accounts are strictly disabled outside development/test mode.",
      statusCode: 403,
      retryable: false,
      suggestedAction:
        "Use Sign in with ChatGPT (SIWC) to connect an authorized account.",
    });
  }

  const encryptedToken = encryptSecret(
    `mock_siwc_access_${user.id}_${Date.now()}`,
    config.ENCRYPTION_MASTER_KEY,
  );
  const now = new Date();

  const account = await prisma.$transaction(async (tx) => {
    const oauth = await tx.oAuthConnection.create({
      data: {
        userId: user.id,
        provider: "dev_mock",
        subject: `mock_${user.id}_${Date.now()}`,
        encryptedAccessToken: encryptedToken,
        scopes: "openid profile email",
        tokenExpiresAt: new Date(Date.now() + 3600_000),
      },
    });

    const created = await tx.codexAccount.create({
      data: {
        ownerId: user.id,
        oauthConnectionId: oauth.id,
        label,
        displayName: `${user.name} (Dev Mock)`,
        maskedEmail: maskEmail(user.email),
        subscriptionPlan: "UNKNOWN",
        status: "CONNECTED",
        lastAuthAt: now,
      },
      include: { owner: { select: { id: true, name: true, email: true } } },
    });

    await tx.auditLog.create({
      data: {
        actorId: user.id,
        action: "ACCOUNT_CONNECTED_DEV_MOCK",
        targetType: "CodexAccount",
        targetId: created.id,
      },
    });

    return created;
  });

  return toSafeAccount(account);
}

export function getIsolatedWorkspacePath(
  config: AppConfig,
  userId: string,
  accountId: string,
): string {
  const workspacePath = resolve(config.CODEX_WORKSPACE_ROOT, userId, accountId);
  return workspacePath;
}

export async function getAuthorizedCodexContext(
  accountId: string,
  actorId: string,
  config: AppConfig,
  allowHealthRead = false,
): Promise<CodexAuthContext> {
  const account = await prisma.codexAccount.findUnique({
    where: { id: accountId },
    include: { oauthConnection: true },
  });

  if (!account) {
    throw new GatewayError({
      code: ErrorCode.NOT_FOUND,
      message: "Codex account not found.",
      statusCode: 404,
      retryable: false,
    });
  }

  // Strict per-user entitlement & credential isolation: never allow another user to execute with someone else's account
  if (account.ownerId !== actorId) {
    throw new GatewayError({
      code: ErrorCode.PERMISSION_DENIED,
      message:
        "Cross-account execution is forbidden. You may only run Codex with your own authorized account.",
      statusCode: 403,
      retryable: false,
    });
  }

  if (account.disabled || account.status === "DISABLED") {
    throw new GatewayError({
      code: ErrorCode.PERMISSION_DENIED,
      message: "This Codex account is disabled.",
      statusCode: 403,
      retryable: false,
    });
  }

  if (
    account.status === "DISCONNECTED" ||
    !account.oauthConnection ||
    account.oauthConnection.revokedAt
  ) {
    throw new GatewayError({
      code: ErrorCode.REVOKED_AUTH,
      message: "This ChatGPT account is disconnected. Please re-authenticate.",
      statusCode: 401,
      retryable: false,
    });
  }

  if (account.status === "RATE_LIMITED" && !allowHealthRead) {
    if (!account.rateLimitResetAt || account.rateLimitResetAt > new Date()) {
      throw new GatewayError({
        code: ErrorCode.RATE_LIMITED,
        message: "Account is currently rate-limited by the provider. Continued conversations stay on their original account; wait for reset or start a separate conversation on an authorized eligible account.",
        statusCode: 429,
        retryable: true,
        suggestedAction: account.rateLimitResetAt
          ? `Wait until ${account.rateLimitResetAt.toISOString()} before retrying.`
          : "Refresh provider quota when the limit resets.",
        details: { resetAt: account.rateLimitResetAt?.toISOString() ?? null, upstreamCode: 'usage_limit_reached' },
      });
    }
  }

  const conn = account.oauthConnection;
  if (conn.provider === "codex_managed") {
    if (config.CODEX_MODE !== "app-server") {
      throw new GatewayError({
        code: ErrorCode.CODEX_UNAVAILABLE,
        message: "Real accounts require CODEX_MODE=app-server.",
        statusCode: 503,
      });
    }
    return {
      accountId: account.id,
      accessToken: "",
      workspacePath: getIsolatedWorkspacePath(config, actorId, account.id),
      codexHome: managedCodexHome(config.CODEX_WORKSPACE_ROOT, conn.subject),
    };
  }
  if (conn.provider === "dev_mock" && config.CODEX_MODE !== "mock") {
    throw new GatewayError({
      code: ErrorCode.INVALID_OAUTH_AUTH,
      message: "This is a mock account. Add a real ChatGPT account.",
      statusCode: 400,
    });
  }
  let accessToken = decryptSecret(
    conn.encryptedAccessToken,
    config.ENCRYPTION_MASTER_KEY,
  );

  const performRefresh = (): Promise<string> => {
    const running = tokenRefreshes.get(conn.id);
    if (running) return running;
    const operation = (async () => {
      const current = await prisma.oAuthConnection.findUniqueOrThrow({
        where: { id: conn.id },
      });
      if (current.revokedAt)
        throw new GatewayError({
          code: ErrorCode.REVOKED_AUTH,
          statusCode: 401,
          message: "OAuth connection has been revoked.",
        });
      if (
        current.encryptedAccessToken !== conn.encryptedAccessToken &&
        (!current.tokenExpiresAt || current.tokenExpiresAt > new Date())
      )
        return decryptSecret(
          current.encryptedAccessToken,
          config.ENCRYPTION_MASTER_KEY,
        );
      const effective = await getEffectiveSiwcConfig(config);
      if (!current.encryptedRefreshToken || !isLiveSiwcEnabled(effective)) {
        await prisma.codexAccount.update({
          where: { id: account.id },
          data: { status: "REAUTH_REQUIRED" },
        });
        throw new GatewayError({
          code: ErrorCode.EXPIRED_OAUTH_AUTH,
          message: "OAuth token expired and cannot be refreshed automatically.",
          statusCode: 401,
          retryable: false,
          suggestedAction:
            "Re-authenticate the account with Sign in with ChatGPT.",
        });
      }

      const refreshToken = decryptSecret(
        current.encryptedRefreshToken,
        config.ENCRYPTION_MASTER_KEY,
      );
      const refreshed = await refreshSiwcToken(effective, refreshToken);
      const encAccess = encryptSecret(
        refreshed.accessToken,
        config.ENCRYPTION_MASTER_KEY,
      );
      const encRefresh = refreshed.refreshToken
        ? encryptSecret(refreshed.refreshToken, config.ENCRYPTION_MASTER_KEY)
        : current.encryptedRefreshToken;

      await prisma.oAuthConnection.update({
        where: { id: conn.id },
        data: {
          encryptedAccessToken: encAccess,
          encryptedRefreshToken: encRefresh,
          lastRefreshedAt: new Date(),
          tokenExpiresAt: refreshed.expiresIn
            ? new Date(Date.now() + refreshed.expiresIn * 1000)
            : null,
        },
      });

      return refreshed.accessToken;
    })();
    tokenRefreshes.set(conn.id, operation);
    void operation
      .finally(() => tokenRefreshes.delete(conn.id))
      .catch(() => {});
    return operation;
  };

  if (
    conn.tokenExpiresAt &&
    conn.tokenExpiresAt <= new Date() &&
    conn.provider === "openai_siwc"
  ) {
    accessToken = await performRefresh();
  }

  return {
    accountId: account.id,
    accessToken,
    workspacePath: getIsolatedWorkspacePath(config, actorId, account.id),
    onRefreshToken: performRefresh,
  };
}

export async function testAccountConnection(
  accountId: string,
  user: SafeUser,
  config: AppConfig,
  adapter: CodexAdapter,
): Promise<SafeAccountView> {
  const account = await prisma.codexAccount.findUnique({
    where: { id: accountId },
  });
  if (!account) {
    throw new GatewayError({
      code: ErrorCode.NOT_FOUND,
      message: "Account not found.",
      statusCode: 404,
    });
  }
  assertAccountOwnership(
    account.ownerId,
    user.id,
    user.role as UserRole,
    false,
  );

  if (await syncNativeModels(accountId, user.id, config))
    return toSafeAccount(account);
  try {
    const authCtx = await getAuthorizedCodexContext(
      account.id,
      user.id,
      config,
    );
    const init = await adapter.initializeSession(authCtx);
    const models = await adapter.listModels(authCtx, false);
    const usage = await adapter.readUsage(authCtx);

    await prisma.$transaction(async (tx) => {
      for (const m of models) {
        await tx.model.upsert({
          where: {
            accountId_modelId: { accountId: account.id, modelId: m.id },
          },
          create: {
            accountId: account.id,
            modelId: m.id,
            displayName: m.displayName,
            isHidden: m.isHidden,
            capabilities: m.capabilities as object,
          },
          update: {
            displayName: m.displayName,
            isHidden: m.isHidden,
            capabilities: m.capabilities as object,
            discoveredAt: new Date(),
          },
        });
      }

      await tx.usageSnapshot.create({
        data: {
          accountId: account.id,
          periodLabel: "current",
          requestsCount: usage.requestsCount ?? 0,
          inputTokens: usage.inputTokens ?? null,
          outputTokens: usage.outputTokens ?? null,
          quotaPercentUsed: usage.quotaPercentUsed ?? null,
          providerStatusNote: usage.note,
        },
      });

      await tx.codexAccount.update({
        where: { id: account.id },
        data: {
          status: "AVAILABLE",
          lastSuccessAt: new Date(),
          lastErrorCode: null,
          lastErrorMessage: null,
          ...(init.planType === "PLUS" || init.planType === "PRO"
            ? { subscriptionPlan: init.planType }
            : {}),
        },
      });
    });
  } catch (err) {
    const gwErr =
      err instanceof GatewayError
        ? err
        : new GatewayError({
            code: ErrorCode.CODEX_UNAVAILABLE,
            message:
              err instanceof Error ? err.message : "Connection test failed.",
          });

    await prisma.codexAccount.update({
      where: { id: account.id },
      data: {
        status:
          gwErr.code === ErrorCode.RATE_LIMITED
            ? "RATE_LIMITED"
            : gwErr.code === ErrorCode.EXPIRED_OAUTH_AUTH
              ? "REAUTH_REQUIRED"
              : "ERROR",
        lastErrorCode: gwErr.code,
        lastErrorMessage: gwErr.message,
      },
    });
    throw gwErr;
  }

  const updated = await prisma.codexAccount.findUniqueOrThrow({
    where: { id: account.id },
    include: {
      owner: { select: { id: true, name: true, email: true } },
      _count: { select: { models: true } },
    },
  });
  return toSafeAccount(updated);
}

export async function markAccountRateLimited(
  accountId: string,
  reason: string,
  resetAt?: Date,
): Promise<void> {
  const account = await prisma.codexAccount.findUnique({
    where: { id: accountId },
  });
  if (!account) return;

  await prisma.$transaction(async (tx) => {
    await tx.codexAccount.update({
      where: { id: accountId },
      data: {
        status: "RATE_LIMITED",
        rateLimitResetAt: resetAt ?? null,
        lastErrorCode: ErrorCode.RATE_LIMITED,
        lastErrorMessage: reason,
      },
    });

    await tx.rateLimitEvent.create({
      data: {
        accountId,
        reason,
        resetAt: resetAt ?? null,
      },
    });

    await tx.job.updateMany({
      where: { accountId, status: "QUEUED" },
      data: { status: "PAUSED_RATE_LIMIT", lastError: reason },
    });

    await tx.notification.create({
      data: {
        userId: account.ownerId,
        type: "RATE_LIMIT",
        title: `Rate limit reached for ${account.label}`,
        message: resetAt
          ? `${reason}. Queued tasks are paused until ${resetAt.toISOString()}.`
          : `${reason}. Queued tasks are paused until the provider window resets.`,
      },
    });
  });
}

export async function disconnectManagedAccount(
  accountId: string,
  user: SafeUser,
  config: AppConfig,
  adapter: CodexAdapter,
) {
  const existing = await prisma.codexAccount.findUnique({
    where: { id: accountId },
    include: { oauthConnection: true },
  });
  if (!existing)
    throw new GatewayError({
      code: ErrorCode.NOT_FOUND,
      message: "Account not found.",
      statusCode: 404,
    });
  assertAccountOwnership(
    existing.ownerId,
    user.id,
    user.role as UserRole,
    false,
  );
  await adapter.shutdown(accountId);
  await prisma.$transaction(async (tx) => {
    if (existing.oauthConnectionId)
      await tx.oAuthConnection.update({
        where: { id: existing.oauthConnectionId },
        data: { revokedAt: new Date() },
      });
    await tx.nativeProvider.deleteMany({ where: { accountId } });
    await tx.codexAccount.update({
      where: { id: accountId },
      data: { status: "DISCONNECTED" },
    });
    await tx.auditLog.create({
      data: {
        actorId: user.id,
        action: "ACCOUNT_DISCONNECTED",
        targetType: "CodexAccount",
        targetId: accountId,
      },
    });
  });
  if (existing.oauthConnection?.provider === "codex_managed")
    await rm(
      managedCodexHome(
        config.CODEX_WORKSPACE_ROOT,
        existing.oauthConnection.subject,
      ),
      { recursive: true, force: true, maxRetries: 10, retryDelay: 200 },
    );
  return { ok: true };
}

export async function resumeRateLimitedAccountJobs(
  accountId: string,
): Promise<number> {
  const result = await prisma.$transaction(async (tx) => {
    await tx.codexAccount.update({
      where: { id: accountId },
      data: {
        status: "AVAILABLE",
        rateLimitResetAt: null,
        lastErrorCode: null,
        lastErrorMessage: null,
      },
    });
    await tx.rateLimitEvent.updateMany({
      where: { accountId, resolvedAt: null },
      data: { resolvedAt: new Date() },
    });
    return tx.job.updateMany({
      where: { accountId, status: "PAUSED_RATE_LIMIT" },
      data: { status: "QUEUED", lastError: null },
    });
  });
  return result.count;
}
