import { randomBytes, createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { prisma } from "@nexus/database";
import { toSafeUser, type SafeUser } from "@nexus/auth";
import type { AppConfig } from "@nexus/config";
import type { CodexAdapter } from "@nexus/codex-adapter";
import { redactSecrets } from "@nexus/security";
import { ErrorCode, GatewayError } from "@nexus/shared";
import { requireAuth } from "../middleware/auth.js";
import {
  createManagedKey,
  updateManagedKey,
  revokeManagedKey,
  safeKeySelect,
} from "./api-keys.js";
import {
  getAuthorizedCodexContext,
  testAccountConnection,
  disconnectManagedAccount,
} from "../services/account-service.js";
import { refreshAccountQuota } from "../services/account-health.js";
import type { CodexLoginService } from "../services/codex-login.js";
import { nativeProviderSelect } from "../services/native/provider-manager.js";
import { compatibilityReport } from "../services/native/capability-registry.js";

const scope = z.enum(["read", "accounts:write", "keys:write"]);
const tokenSchema = z.object({
  name: z.string().trim().min(1).max(100),
  scopes: z.array(scope).min(1).default(["read"]),
  expiresInDays: z.number().int().min(1).max(90).default(7),
});
const tokenSelect = {
  id: true,
  name: true,
  prefix: true,
  scopes: true,
  expiresAt: true,
  revokedAt: true,
  lastUsedAt: true,
  createdAt: true,
} as const;
export const hashMcpToken = (token: string) =>
  createHash("sha256").update(token).digest("hex");
const accountSelect = {
  id: true,
  label: true,
  maskedEmail: true,
  subscriptionPlan: true,
  status: true,
  disabled: true,
  lastAuthAt: true,
  lastSuccessAt: true,
  lastErrorCode: true,
  rateLimitResetAt: true,
  cooldownUntil: true,
  quotaSnapshot: true,
  quotaCheckedAt: true,
} as const;

export function registerMcpRoutes(
  app: FastifyInstance,
  deps: { config: AppConfig; adapter: CodexAdapter; logins: CodexLoginService },
) {
  const { config, adapter, logins } = deps;

  app.get(
    "/api/v1/mcp/tokens",
    { preHandler: requireAuth },
    async (request) => ({
      tokens: await prisma.mcpToken.findMany({
        where: { ownerId: request.authUser!.id },
        select: tokenSelect,
        orderBy: { createdAt: "desc" },
      }),
      mcpUrl: `${config.API_URL.replace(/\/$/, "")}/mcp`,
    }),
  );
  app.post(
    "/api/v1/mcp/tokens",
    { preHandler: requireAuth },
    async (request, reply) => {
      const body = tokenSchema.parse(request.body);
      if (
        request.authUser!.role === "VIEWER" &&
        body.scopes.some((scope) => scope !== "read")
      )
        throw new GatewayError({
          code: ErrorCode.PERMISSION_DENIED,
          message: "Viewers can only create read-only MCP tokens.",
          statusCode: 403,
        });
      const raw = `mcp-nexus-${randomBytes(32).toString("hex")}`;
      const token = await prisma.$transaction(async (tx) => {
        const saved = await tx.mcpToken.create({
          data: {
            ownerId: request.authUser!.id,
            name: body.name,
            prefix: raw.slice(0, 18),
            tokenHash: hashMcpToken(raw),
            scopes: [...new Set(["read", ...body.scopes])],
            expiresAt: new Date(Date.now() + body.expiresInDays * 86_400_000),
          },
          select: tokenSelect,
        });
        await tx.auditLog.create({
          data: {
            actorId: request.authUser!.id,
            action: "MCP_TOKEN_CREATED",
            targetType: "McpToken",
            targetId: saved.id,
          },
        });
        return saved;
      });
      reply.header("Cache-Control", "no-store");
      return reply.code(201).send({ token, secret: raw });
    },
  );
  app.delete(
    "/api/v1/mcp/tokens/:id",
    { preHandler: requireAuth },
    async (request) => {
      const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
      const result = await prisma.mcpToken.updateMany({
        where: { id, ownerId: request.authUser!.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (!result.count)
        throw new GatewayError({
          code: ErrorCode.NOT_FOUND,
          message: "MCP token not found.",
          statusCode: 404,
        });
      await prisma.auditLog.create({
        data: {
          actorId: request.authUser!.id,
          action: "MCP_TOKEN_REVOKED",
          targetType: "McpToken",
          targetId: id,
        },
      });
      return { ok: true };
    },
  );

  const createServer = (user: SafeUser, scopes: string[]) => {
    const server = new McpServer(
      { name: "nexus-gateway-management", version: "1.1.0" },
      {
        instructions:
          "Manage only the authenticated owner's Gateway accounts and model keys. Model inference remains at /v1/responses. Never request, reveal, or return credentials. New API keys are collected once in the authenticated web console. Account login is completed by the human in the console. Automatic routing never changes accounts after output begins or retries provider quota errors. Ask the user before disabling accounts or revoking keys.",
        maxToolInputElements: 1000,
      },
    );
    const protect = async (operation: () => Promise<unknown>) => {
      try {
        const text = redactSecrets(JSON.stringify(await operation()));
        return {
          content: [{ type: "text" as const, text }],
          structuredContent: JSON.parse(text) as Record<string, unknown>,
        };
      } catch (error) {
        const message =
          error instanceof GatewayError
            ? redactSecrets(error.message)
            : error instanceof z.ZodError
              ? "Invalid tool arguments."
              : "Operation failed. Check the Gateway console and server logs.";
        return {
          isError: true,
          content: [{ type: "text" as const, text: message }],
        };
      }
    };
    const ownAccount = async (id: string) => {
      const account = await prisma.codexAccount.findFirst({
        where: { id, ownerId: user.id },
        select: accountSelect,
      });
      if (!account)
        throw new GatewayError({
          code: ErrorCode.NOT_FOUND,
          message: "Account not found.",
          statusCode: 404,
        });
      return account;
    };
    const read = {
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: false,
    };
    const write = {
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: false,
    };
    const ownProvider = async (id: string) => {
      const provider = await prisma.nativeProvider.findFirst({
        where: { id, account: { ownerId: user.id } },
        select: nativeProviderSelect,
      });
      if (!provider)
        throw new GatewayError({
          code: ErrorCode.NOT_FOUND,
          message: "Provider not found.",
          statusCode: 404,
        });
      return provider;
    };
    server.registerTool(
      "gateway_status",
      {
        description:
          "Safe Gateway architecture and owned account counts; inference does not depend on MCP.",
        inputSchema: {},
        annotations: read,
      },
      () =>
        protect(async () => ({
          architecture: "hybrid",
          inference: "/v1/responses",
          mcp: "management only",
          appServerMode: config.CODEX_MODE,
          accounts: await prisma.codexAccount.count({
            where: { ownerId: user.id },
          }),
        })),
    );
    server.registerTool(
      "provider_list",
      {
        description:
          "List owned native API providers and the legacy adapter, without credentials.",
        inputSchema: {},
        annotations: read,
      },
      () =>
        protect(async () => ({
          providers: await prisma.nativeProvider.findMany({
            where: { account: { ownerId: user.id } },
            select: nativeProviderSelect,
          }),
          legacy: {
            transport: "app-server",
            authentication: "Codex-managed OAuth",
          },
        })),
    );
    server.registerTool(
      "provider_health",
      {
        description:
          "Read the last observed provider status. This does not prove inference features or refresh quotas.",
        inputSchema: { providerId: z.string().uuid() },
        annotations: read,
      },
      ({ providerId }) =>
        protect(async () => ({
          health: (await ownProvider(providerId)).health,
        })),
    );
    server.registerTool(
      "provider_capabilities",
      {
        description:
          "Evidence-aware native compatibility report; unverified provider/model features are not declared supported.",
        inputSchema: {
          providerId: z.string().uuid(),
          model: z.string().min(1).max(200).optional(),
        },
        annotations: read,
      },
      ({ providerId, model }) =>
        protect(async () => {
          await ownProvider(providerId);
          return compatibilityReport(model, providerId);
        }),
    );
    server.registerTool(
      "account_list",
      {
        description:
          "List owned account status and quota metadata without credentials.",
        inputSchema: {},
        annotations: read,
      },
      () =>
        protect(async () => ({
          accounts: await prisma.codexAccount.findMany({
            where: { ownerId: user.id },
            select: accountSelect,
          }),
        })),
    );
    server.registerTool(
      "account_status",
      {
        description: "Read one owned account status.",
        inputSchema: { accountId: z.string().uuid() },
        annotations: read,
      },
      ({ accountId }) =>
        protect(async () => ({ account: await ownAccount(accountId) })),
    );
    server.registerTool(
      "quota_status",
      {
        description:
          "Read last observed account quota. Missing native quota remains unknown.",
        inputSchema: { accountId: z.string().uuid() },
        annotations: read,
      },
      ({ accountId }) =>
        protect(async () => {
          const account = await ownAccount(accountId);
          return {
            quota: account.quotaSnapshot,
            checkedAt: account.quotaCheckedAt,
            resetAt: account.rateLimitResetAt,
          };
        }),
    );
    server.registerTool(
      "session_status",
      {
        description:
          "List native affinity binding metadata for your API keys. No external IDs, conversation content or credentials.",
        inputSchema: {},
        annotations: read,
      },
      () =>
        protect(async () => {
          const keys = await prisma.apiKey.findMany({
            where: { ownerId: user.id, revokedAt: null },
            select: { id: true },
          });
          return {
            sessions: await prisma.nativeSession.findMany({
              where: {
                keyId: { in: keys.map((key) => key.id) },
                expiresAt: { gt: new Date() },
              },
              select: {
                id: true,
                keyId: true,
                accountId: true,
                kind: true,
                createdAt: true,
                expiresAt: true,
              },
              take: 100,
              orderBy: { createdAt: "desc" },
            }),
          };
        }),
    );
    server.registerTool(
      "compatibility_report",
      {
        description:
          "Report transport coverage and verification gaps honestly.",
        inputSchema: {},
        annotations: read,
      },
      () => protect(async () => compatibilityReport()),
    );
    server.registerTool(
      "diagnostics",
      {
        description:
          "Safe diagnostics without configuration secrets, environment values or auth files.",
        inputSchema: {},
        annotations: read,
      },
      () =>
        protect(async () => ({
          nativeProviders: await prisma.nativeProvider.count({
            where: { account: { ownerId: user.id } },
          }),
          appServer: config.CODEX_MODE,
          nativeAuthentication:
            "official API key only; no extraction of managed ChatGPT tokens",
          crossAccountStateMigration: false,
          automaticQuotaRetry: false,
          compatibility: compatibilityReport(),
        })),
    );
    if (user.role !== "VIEWER" && scopes.includes("keys:write"))
      server.registerTool(
        "account_select",
        {
          description:
            "Select an already granted account as the manual default of one owned key. Existing native sessions remain pinned and cannot move.",
          inputSchema: {
            keyId: z.string().uuid(),
            accountId: z.string().uuid(),
          },
          annotations: write,
        },
        ({ keyId, accountId }) =>
          protect(async () => {
            const key = await prisma.apiKey.findFirst({
              where: { id: keyId, ownerId: user.id, revokedAt: null },
              include: { allowedAccounts: true },
            });
            if (
              !key ||
              !key.allowedAccounts.some(
                (grant) => grant.accountId === accountId,
              )
            )
              throw new GatewayError({
                code: ErrorCode.PERMISSION_DENIED,
                message: "Account must already be granted to the selected key.",
                statusCode: 403,
              });
            return {
              apiKey: await updateManagedKey(user, keyId, {
                accountId,
                accountIds: key.allowedAccounts.map((grant) => grant.accountId),
                routingMode: "manual",
              }),
            };
          }),
      );
    server.registerTool(
      "nexus_accounts_list",
      {
        description:
          "List your accounts, quota, rate limits, connection status and temporary cooldowns. No credentials.",
        inputSchema: {},
        annotations: read,
      },
      () =>
        protect(async () => ({
          accounts: await prisma.codexAccount.findMany({
            where: { ownerId: user.id },
            select: accountSelect,
            orderBy: { label: "asc" },
          }),
        })),
    );
    server.registerTool(
      "nexus_account_status",
      {
        description:
          "Get safe account status and last provider-reported quota snapshot.",
        inputSchema: { accountId: z.string().uuid() },
        annotations: read,
      },
      ({ accountId }) =>
        protect(async () => ({ account: await ownAccount(accountId) })),
    );
    server.registerTool(
      "nexus_account_quota_refresh",
      {
        description:
          "Refresh provider-reported quota and rate-limit windows. Unknown remains unknown; this does not send a model prompt.",
        inputSchema: { accountId: z.string().uuid() },
        annotations: { ...read, openWorldHint: true },
      },
      ({ accountId }) =>
        protect(async () => {
          await ownAccount(accountId);
          return {
            quota: await refreshAccountQuota(
              accountId,
              user.id,
              config,
              adapter,
            ),
          };
        }),
    );
    server.registerTool(
      "nexus_models_list",
      {
        description:
          "List models and reasoning capabilities available on one of your accounts.",
        inputSchema: { accountId: z.string().uuid() },
        annotations: { ...read, openWorldHint: true },
      },
      ({ accountId }) =>
        protect(async () => {
          await ownAccount(accountId);
          const auth = await getAuthorizedCodexContext(
            accountId,
            user.id,
            config,
            true,
          );
          return {
            models: (await adapter.listModels(auth)).map((model) => ({
              id: model.id,
              displayName: model.displayName,
              isHidden: model.isHidden,
              reasoningEfforts: model.capabilities.reasoningEfforts ?? [],
              defaultReasoningEffort:
                model.capabilities.defaultReasoningEffort ?? null,
            })),
          };
        }),
    );
    server.registerTool(
      "nexus_api_keys_list",
      {
        description:
          "List safe metadata, account grants, routing mode and expiry of your model API keys. Full keys are never returned.",
        inputSchema: {},
        annotations: read,
      },
      () =>
        protect(async () => ({
          keys: await prisma.apiKey.findMany({
            where: { ownerId: user.id },
            select: safeKeySelect,
            orderBy: { createdAt: "desc" },
          }),
        })),
    );
    if (user.role !== "VIEWER" && scopes.includes("keys:write")) {
      server.registerTool(
        "nexus_api_key_create",
        {
          description:
            "Create a model API key for selected owned accounts. Returns metadata and a console URL; the raw key is revealed only once to the logged-in human in the web console within 10 minutes.",
          inputSchema: {
            name: z.string().min(1).max(100),
            accountIds: z.array(z.string().uuid()).min(1).max(50),
            accountId: z.string().uuid().optional(),
            expiresInDays: z.number().int().min(1).max(365).optional(),
            routingMode: z.enum(["manual", "auto"]).default("manual"),
          },
          annotations: write,
        },
        (args) =>
          protect(async () => {
            const created = await createManagedKey(user, args, config, true);
            return {
              apiKey: created.apiKey,
              revealUrl: "revealUrl" in created ? created.revealUrl : undefined,
            };
          }),
      );
      server.registerTool(
        "nexus_api_key_update",
        {
          description:
            "Change the account grants, default account and optional routing mode of an existing key. Does not change or reveal its secret.",
          inputSchema: {
            keyId: z.string().uuid(),
            accountIds: z.array(z.string().uuid()).min(1).max(50),
            accountId: z.string().uuid(),
            routingMode: z.enum(["manual", "auto"]).optional(),
          },
          annotations: write,
        },
        ({ keyId, ...body }) =>
          protect(async () => ({
            apiKey: await updateManagedKey(user, keyId, body),
          })),
      );
      server.registerTool(
        "nexus_api_key_revoke",
        {
          description:
            "Revoke one of your model keys. This blocks future calls using that key. Confirm the key id with the user before calling.",
          inputSchema: { keyId: z.string().uuid() },
          annotations: { ...write, destructiveHint: true },
        },
        ({ keyId }) => protect(() => revokeManagedKey(user, keyId)),
      );
    }
    if (user.role !== "VIEWER" && scopes.includes("accounts:write")) {
      server.registerTool(
        "nexus_account_disconnect",
        {
          description:
            "Disconnect one of your ChatGPT accounts and remove its local credentials. Confirm the account id with the user before calling.",
          inputSchema: { accountId: z.string().uuid() },
          annotations: { ...write, destructiveHint: true },
        },
        ({ accountId }) =>
          protect(async () => {
            await ownAccount(accountId);
            return disconnectManagedAccount(accountId, user, config, adapter);
          }),
      );
      server.registerTool(
        "nexus_account_login_start",
        {
          description:
            "Start a browser OAuth ChatGPT connection. Returns only an authenticated console URL where the human opens the official OpenAI sign-in link. Gateway credentials and OAuth codes are never returned through MCP.",
          inputSchema: { label: z.string().trim().min(1).max(100) },
          annotations: { ...write, openWorldHint: true },
        },
        ({ label }) =>
          protect(async () => {
            const login = await logins.start(user, label, "browser");
            return {
              loginId: login.loginId,
              status: login.status,
              consoleUrl: `${config.APP_URL}/accounts?loginId=${encodeURIComponent(login.loginId)}`,
            };
          }),
      );
      server.registerTool(
        "nexus_account_login_status",
        {
          description:
            "Read login progress without receiving the OpenAI URL, device code or tokens.",
          inputSchema: { loginId: z.string().uuid() },
          annotations: read,
        },
        ({ loginId }) =>
          protect(async () => {
            const login = logins.status(loginId, user.id);
            return {
              loginId,
              status: login.status,
              accountId: login.accountId,
              expiresAt: login.expiresAt,
            };
          }),
      );
      server.registerTool(
        "nexus_account_login_cancel",
        {
          description: "Cancel your pending account login.",
          inputSchema: { loginId: z.string().uuid() },
          annotations: write,
        },
        ({ loginId }) =>
          protect(async () => {
            await logins.cancel(loginId, user.id);
            return { ok: true };
          }),
      );
      server.registerTool(
        "nexus_account_update",
        {
          description:
            "Rename or enable/disable an owned account. Disabling excludes it from new inference requests; confirm with the user first.",
          inputSchema: {
            accountId: z.string().uuid(),
            label: z.string().trim().min(1).max(100).optional(),
            disabled: z.boolean().optional(),
          },
          annotations: write,
        },
        ({ accountId, label, disabled }) =>
          protect(async () => {
            const current = await ownAccount(accountId);
            const account = await prisma.codexAccount.update({
              where: { id: current.id },
              data: {
                ...(label ? { label } : {}),
                ...(disabled !== undefined ? { disabled } : {}),
              },
              select: accountSelect,
            });
            await prisma.auditLog.create({
              data: {
                actorId: user.id,
                action: "ACCOUNT_UPDATED_MCP",
                targetType: "CodexAccount",
                targetId: account.id,
              },
            });
            return { account };
          }),
      );
      server.registerTool(
        "nexus_account_test",
        {
          description:
            "Test your account connection and refresh its model catalog without sending a user model prompt.",
          inputSchema: { accountId: z.string().uuid() },
          annotations: { ...read, openWorldHint: true },
        },
        ({ accountId }) =>
          protect(async () => {
            await ownAccount(accountId);
            await testAccountConnection(accountId, user, config, adapter);
            return { account: await ownAccount(accountId) };
          }),
      );
    }
    return server;
  };

  app.route({
    method: ["POST", "GET", "DELETE"],
    url: "/mcp",
    handler: async (request, reply) => {
      const origin = request.headers.origin;
      const allowedOrigins = new Set([
        config.APP_URL,
        ...config.CORS_ORIGIN.split(",").map((value) => value.trim()),
      ]);
      let host: string;
      try {
        host = new URL(`http://${request.headers.host ?? ""}`).hostname;
      } catch {
        return reply.code(403).send({ error: "Untrusted MCP host." });
      }
      const allowedHosts = new Set([
        new URL(config.API_URL).hostname,
        ...(config.NODE_ENV !== "production"
          ? ["localhost", "127.0.0.1", "[::1]"]
          : []),
      ]);
      if ((origin && !allowedOrigins.has(origin)) || !allowedHosts.has(host))
        return reply.code(403).send({ error: "Untrusted MCP host or origin." });
      const authorization = request.headers.authorization;
      const raw =
        typeof authorization === "string" && /^Bearer /i.test(authorization)
          ? authorization.slice(7).trim()
          : "";
      const stored = /^mcp-nexus-[a-f0-9]{64}$/.test(raw)
        ? await prisma.mcpToken.findUnique({
            where: { tokenHash: hashMcpToken(raw) },
            include: { owner: true },
          })
        : null;
      if (
        !stored ||
        stored.revokedAt ||
        stored.expiresAt <= new Date() ||
        !stored.owner.isActive ||
        !stored.scopes.includes("read")
      )
        return reply
          .header("WWW-Authenticate", "Bearer")
          .code(401)
          .send({ error: "Invalid, expired or revoked MCP token." });
      if (request.method !== "POST")
        return reply.header("Allow", "POST").code(405).send({
          error: "This stateless MCP endpoint accepts POST requests.",
        });
      await prisma.mcpToken.update({
        where: { id: stored.id },
        data: { lastUsedAt: new Date() },
      });
      const server = createServer(toSafeUser(stored.owner), stored.scopes);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      await server.connect(transport);
      for (const [name, value] of Object.entries(reply.getHeaders()))
        if (value !== undefined) reply.raw.setHeader(name, value);
      reply.raw.setHeader("Cache-Control", "no-store");
      reply.hijack();
      reply.raw.once("close", () => {
        void server.close().catch(() => {});
      });
      await transport.handleRequest(request.raw, reply.raw, request.body);
      return reply;
    },
  });
}
