import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { rm } from "node:fs/promises";
import type { SafeUser } from "@nexus/auth";
import type { AppConfig } from "@nexus/config";
import { StdioJsonRpcTransport } from "@nexus/codex-adapter";
import { prisma, type SubscriptionPlan } from "@nexus/database";
import { encryptSecret, maskEmail } from "@nexus/security";
import { ErrorCode, GatewayError } from "@nexus/shared";
import { managedCodexHome } from "./managed-home.js";

interface Login {
  id: string;
  ownerId: string;
  label: string;
  home: string;
  transport: StdioJsonRpcTransport;
  state: "pending" | "saving" | "completed" | "failed" | "cancelled";
  expiresAt: number;
  providerLoginId?: string;
  authorizeUrl?: string;
  verificationUrl?: string;
  userCode?: string;
  accountId?: string;
  error?: string;
  completion?: Promise<void>;
}

// Codex owns OAuth and token refresh; each connection has its own CODEX_HOME.
// No credentials or auth.json contents are returned to the browser.
export class CodexLoginService {
  private logins = new Map<string, Login>();
  private timer: ReturnType<typeof setInterval>;

  constructor(private readonly config: AppConfig) {
    this.timer = setInterval(() => {
      for (const login of this.logins.values()) {
        if (Date.now() > login.expiresAt && login.state !== "saving") {
          if (login.state === "pending") {
            login.state = "failed";
            void this.dispose(login).catch(() => {});
          }
          this.logins.delete(login.id);
        }
      }
    }, 30_000);
    this.timer.unref();
  }

  private async dispose(login: Login): Promise<void> {
    await login.transport.close();
    if (login.state !== "completed")
      await rm(managedCodexHome(this.config.CODEX_WORKSPACE_ROOT, login.id), {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 200,
      });
  }

  private get(id: string, ownerId: string): Login {
    const login = this.logins.get(id);
    if (!login || login.ownerId !== ownerId || Date.now() > login.expiresAt) {
      throw new GatewayError({
        code: ErrorCode.NOT_FOUND,
        message: "Login expired or not found. Please start again.",
        statusCode: 404,
      });
    }
    return login;
  }

  status(id: string, ownerId: string) {
    const login = this.get(id, ownerId);
    return {
      loginId: login.id,
      status: login.state === "saving" ? "pending" : login.state,
      authorizeUrl: login.authorizeUrl,
      verificationUrl: login.verificationUrl,
      userCode: login.userCode,
      accountId: login.accountId,
      error: login.error,
      expiresAt: new Date(login.expiresAt).toISOString(),
    };
  }

  async start(user: SafeUser, label: string, type: "browser" | "device") {
    if (this.config.CODEX_MODE !== "app-server") {
      throw new GatewayError({
        code: ErrorCode.CODEX_UNAVAILABLE,
        message: "Set CODEX_MODE=app-server to connect a real account.",
        statusCode: 503,
      });
    }
    if (
      [...this.logins.values()].some(
        (l) =>
          l.ownerId === user.id &&
          (l.state === "pending" || l.state === "saving"),
      )
    ) {
      throw new GatewayError({
        code: ErrorCode.INVALID_REQUEST,
        message: "Finish or cancel your pending login first.",
        statusCode: 409,
      });
    }
    const id = randomUUID();
    const home = managedCodexHome(this.config.CODEX_WORKSPACE_ROOT, id);
    const transport = new StdioJsonRpcTransport(
      this.config.CODEX_BIN_PATH,
      home,
      "",
      30_000,
      home,
    );
    const login: Login = {
      id,
      ownerId: user.id,
      label,
      home,
      transport,
      state: "pending",
      expiresAt: Date.now() + 15 * 60_000,
    };
    this.logins.set(id, login);
    transport.on(
      "notification",
      (notification: { method: string; params: Record<string, unknown> }) => {
        if (
          notification.method !== "account/login/completed" ||
          login.state !== "pending"
        )
          return;
        if (
          login.providerLoginId &&
          notification.params.loginId !== login.providerLoginId
        )
          return;
        if (!notification.params.success) {
          login.state = "failed";
          login.error = "OpenAI sign-in was not completed. Please try again.";
          void this.dispose(login).catch(() => {});
          return;
        }
        login.state = "saving";
        login.completion = this.complete(login).catch(() => {
          login.state = "failed";
          login.error =
            "Could not save the ChatGPT connection. Please try again.";
          void this.dispose(login).catch(() => {});
        });
      },
    );
    const failed = () => {
      if (login.state === "pending") {
        login.state = "failed";
        login.error = "Codex disconnected. Please try signing in again.";
        void this.dispose(login).catch(() => {});
      }
    };
    transport.on("error", failed);
    transport.on("exit", failed);
    try {
      await transport.start();
      await transport.request("initialize", {
        clientInfo: { name: "nexus-codex-gateway", version: "1.0.0" },
        capabilities: {},
      });
      transport.notify("initialized", {});
      const result = await transport.request<{
        loginId: string;
        authUrl?: string;
        verificationUrl?: string;
        userCode?: string;
      }>("account/login/start", {
        type: type === "device" ? "chatgptDeviceCode" : "chatgpt",
      });
      login.providerLoginId = result.loginId;
      login.authorizeUrl = result.authUrl;
      login.verificationUrl = result.verificationUrl;
      login.userCode = result.userCode;
      if (
        type === "browser"
          ? !result.authUrl
          : !result.verificationUrl || !result.userCode
      ) {
        throw new Error("Missing login instructions");
      }
      return { mode: "codex", ...this.status(id, user.id) };
    } catch {
      login.state = "failed";
      await this.dispose(login);
      this.logins.delete(id);
      throw new GatewayError({
        code: ErrorCode.CODEX_UNAVAILABLE,
        message:
          "Cannot start Codex sign-in. Check CODEX_BIN_PATH and network access; for device login, enable device code authorization in ChatGPT settings.",
        statusCode: 503,
      });
    }
  }

  private async complete(login: Login): Promise<void> {
    const result = await login.transport.request<{
      account?: { type: string; email: string; planType: string };
    }>("account/read", {});
    if (result.account?.type !== "chatgpt" || !result.account.email)
      throw new Error("ChatGPT account missing");
    const account = result.account;
    const plan = account.planType?.toUpperCase();
    const subscriptionPlan: SubscriptionPlan = [
      "PLUS",
      "PRO",
      "FREE",
      "TEAM",
      "ENTERPRISE",
    ].includes(plan)
      ? (plan as SubscriptionPlan)
      : "UNKNOWN";
    const saved = await prisma.$transaction(async (tx) => {
      const connection = await tx.oAuthConnection.create({
        data: {
          userId: login.ownerId,
          provider: "codex_managed",
          subject: login.id,
          encryptedAccessToken: encryptSecret(
            "codex-managed",
            this.config.ENCRYPTION_MASTER_KEY,
          ),
          scopes: "codex-managed",
        },
      });
      const created = await tx.codexAccount.create({
        data: {
          ownerId: login.ownerId,
          oauthConnectionId: connection.id,
          label: login.label,
          displayName: account.email,
          maskedEmail: maskEmail(account.email),
          subscriptionPlan,
          status: "CONNECTED",
          lastAuthAt: new Date(),
        },
      });
      await tx.auditLog.create({
        data: {
          actorId: login.ownerId,
          action: "ACCOUNT_CONNECTED_CODEX",
          targetType: "CodexAccount",
          targetId: created.id,
        },
      });
      return created;
    });
    login.accountId = saved.id;
    login.state = "completed";
    await login.transport.close();
  }

  async cancel(id: string, ownerId: string): Promise<void> {
    const login = this.get(id, ownerId);
    if (login.state !== "pending") return;
    login.state = "cancelled";
    if (login.providerLoginId)
      await login.transport
        .request("account/login/cancel", { loginId: login.providerLoginId })
        .catch(() => {});
    await this.dispose(login);
  }

  async close(): Promise<void> {
    clearInterval(this.timer);
    await Promise.all(
      [...this.logins.values()].map(async (login) => {
        if (login.completion) await login.completion;
        if (login.state === "pending") login.state = "cancelled";
        await this.dispose(login);
      }),
    );
    this.logins.clear();
  }
}
