import { z } from 'zod';
import { resolveCodexBinary } from './codex-binary.js';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_NAME: z.string().default('Nexus Codex Gateway'),
  APP_URL: z.string().url().default('http://localhost:3000'),
  API_URL: z.string().url().default('http://localhost:4000'),
  PORT: z.coerce.number().int().positive().default(4000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

  DATABASE_URL: z.string().min(1).default('postgresql://nexus:nexus@localhost:5432/nexus_codex?schema=public'),
  REDIS_URL: z.string().min(1).default('redis://localhost:6379'),

  ENCRYPTION_MASTER_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, 'ENCRYPTION_MASTER_KEY must be a 64-character hex string (32 bytes)')
    .default('0000000000000000000000000000000000000000000000000000000000000000'),
  SESSION_SECRET: z.string().min(32).default('dev_session_secret_minimum_32_characters_long_key'),
  COOKIE_DOMAIN: z.string().optional().default(''),
  COOKIE_SECURE: z
    .string()
    .transform((v) => v === 'true')
    .default(false),
  CORS_ORIGIN: z.string().default('http://localhost:3000'),

  ENABLE_LIVE_SIWC: z
    .string()
    .transform((v) => v === 'true')
    .default(false),
  SIWC_ISSUER: z.string().url().default('https://auth.openai.com'),
  SIWC_AUTHORIZE_URL: z.string().url().default('https://auth.openai.com/api/accounts/authorize'),
  SIWC_TOKEN_URL: z.string().url().default('https://auth.openai.com/api/accounts/oauth/token'),
  SIWC_JWKS_URL: z.string().url().default('https://auth.openai.com/.well-known/jwks.json'),
  SIWC_CLIENT_ID: z.string().default(''),
  SIWC_REDIRECT_URI: z.string().url().default('http://localhost:4000/api/v1/accounts/oauth/callback'),
  SIWC_SCOPES: z
    .string()
    .default('openid profile email offline_access resource.invoke chatgpt.tokens.use.direct'),
  SIWC_RESOURCE: z.string().url().default('https://api.openai.com/v1'),
  EXT_AGENT_HOST_ID: z.string().default('nexus-codex-gateway-host-001'),

  CODEX_MODE: z.enum(['app-server', 'mock']).default('mock'),
  CODEX_BIN_PATH: z.string().default('codex'),
  CODEX_WORKSPACE_ROOT: z.string().default('./workspaces'),
  CODEX_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(120000),
  CODEX_MAX_CONCURRENT_PER_USER: z.coerce.number().int().positive().default(2),
  // Administrator-controlled allowlist, never supplied by an inference/MCP request.
  NATIVE_ALLOWED_ORIGINS: z.string().default('https://api.openai.com'),
  NATIVE_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(300000),
  NATIVE_BODY_LIMIT_BYTES: z.coerce.number().int().positive().max(100_000_000).default(32_000_000),

  LOG_RETENTION_DAYS: z.coerce.number().int().positive().default(30),
});

export type AppConfig = z.infer<typeof envSchema>;

let cachedConfig: AppConfig | null = null;

export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const parsed = envSchema.parse(env);
  parsed.CODEX_BIN_PATH = resolveCodexBinary(parsed.CODEX_BIN_PATH);

  if (parsed.NODE_ENV === 'production') {
    if (parsed.CODEX_MODE === 'mock') {
      throw new Error('SECURITY VIOLATION: CODEX_MODE=mock is forbidden in production.');
    }
    if (
      parsed.ENCRYPTION_MASTER_KEY ===
      '0000000000000000000000000000000000000000000000000000000000000000'
    ) {
      throw new Error('SECURITY VIOLATION: Default ENCRYPTION_MASTER_KEY is forbidden in production.');
    }
    if (parsed.SESSION_SECRET.startsWith('dev_session_secret')) {
      throw new Error('SECURITY VIOLATION: Default SESSION_SECRET is forbidden in production.');
    }
  }

  cachedConfig = parsed;
  return parsed;
}

export function getConfig(): AppConfig {
  if (!cachedConfig) {
    return loadConfig();
  }
  return cachedConfig;
}
