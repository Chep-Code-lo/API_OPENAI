import type { AppConfig } from "@nexus/config";
import type { CodexAdapter, CodexRateLimits } from "@nexus/codex-adapter";
import { prisma } from "@nexus/database";
import { getAuthorizedCodexContext } from "./account-service.js";

async function performQuotaRefresh(
  accountId: string,
  ownerId: string,
  config: AppConfig,
  adapter: CodexAdapter,
): Promise<CodexRateLimits> {
  const native = await prisma.nativeProvider.findFirst({
    where: { accountId, account: { ownerId } },
    select: { id: true },
  });
  if (native)
    return {
      available: false,
      windows: [],
      note: "Native API account quota is not exposed here. Observed rate-limit headers are available under provider health; limits are not inferred.",
    };
  const auth = await getAuthorizedCodexContext(
    accountId,
    ownerId,
    config,
    true,
  );
  const quota = adapter.readRateLimits
    ? await adapter.readRateLimits(auth)
    : {
        available: false,
        windows: [],
        note: "Provider does not expose quota.",
      };
  const exhausted = quota.windows.filter((window) => window.usedPercent >= 100 && (!window.resetsAt || new Date(window.resetsAt).getTime() > Date.now()));
  const resets = exhausted
    .map((window) => (window.resetsAt ? new Date(window.resetsAt) : null))
    .filter((date): date is Date => date !== null && date > new Date());
  await prisma.codexAccount.updateMany({
    where: { id: accountId, ownerId, disabled: false, status: { in: ["CONNECTED", "AVAILABLE", "RATE_LIMITED"] } },
    data: {
      quotaSnapshot: quota as unknown as object,
      quotaCheckedAt: new Date(),
      ...(exhausted.length
        ? {
            status: "RATE_LIMITED",
            rateLimitResetAt: resets.length
              ? new Date(Math.max(...resets.map((date) => date.getTime())))
              : null,
          }
        : quota.available
          ? {
              status: "CONNECTED",
              rateLimitResetAt: null,
              lastErrorCode: null,
              lastErrorMessage: null,
            }
          : {}),
    },
  });
  return quota;
}

const quotaRefreshes = new Map<string, Promise<CodexRateLimits>>();
export function refreshAccountQuota(
  accountId: string,
  ownerId: string,
  config: AppConfig,
  adapter: CodexAdapter,
): Promise<CodexRateLimits> {
  const key = ownerId + ":" + accountId;
  const pending = quotaRefreshes.get(key);
  if (pending) return pending;
  const operation = performQuotaRefresh(accountId, ownerId, config, adapter);
  quotaRefreshes.set(key, operation);
  void operation.finally(() => quotaRefreshes.delete(key)).catch(() => {});
  return operation;
}
