import { z } from 'zod';

export const registerAdminSchema = z.object({
  email: z.string().email(),
  name: z.string().min(2).max(100),
  password: z.string().min(12).max(128),
  teamName: z.string().min(2).max(100).optional().default('Default Workspace'),
});

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export const connectAccountSchema = z.object({
  label: z.string().trim().min(1).max(100),
  mode: z.enum(['siwc', 'dev_mock', 'codex']).optional().default('siwc'),
  loginType: z.enum(['browser', 'device']).optional().default('browser'),
});

export const updateAccountSchema = z.object({
  label: z.string().min(1).max(100).optional(),
  disabled: z.boolean().optional(),
});

export const createThreadSchema = z.object({
  accountId: z.string().uuid(),
  title: z.string().min(1).max(200).optional(),
  workspacePath: z.string().min(1).max(500).optional(),
  modelId: z.string().min(1).max(100).optional(),
});

export const createTurnSchema = z.object({
  prompt: z.string().min(1).max(32000),
  modelId: z.string().min(1).max(100).optional(),
  idempotencyKey: z.string().min(8).max(128).optional(),
});

export const createInvitationSchema = z.object({
  email: z.string().email(),
  role: z.enum(['ADMIN', 'MEMBER', 'VIEWER']).default('MEMBER'),
});

export const updateSettingsSchema = z.object({
  maxConcurrentPerUser: z.number().int().min(1).max(10).optional(),
  requestTimeoutMs: z.number().int().min(5000).max(600000).optional(),
  logRetentionDays: z.number().int().min(1).max(365).optional(),
  siwc: z
    .object({
      enabled: z.boolean(),
      clientId: z.string().trim().max(256),
      redirectUri: z.string().url(),
      scopes: z.string().trim().min(1).max(500).optional(),
    })
    .optional(),
});
