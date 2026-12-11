import { createHash } from 'node:crypto';
import { prisma } from '@nexus/database';
import type { RequestQueueService } from './queue-service.js';
export interface TokenUsage { input_tokens: number; output_tokens: number; total_tokens: number; input_tokens_details?: { cached_tokens: number }; output_tokens_details?: { reasoning_tokens: number } }
const count = (value: unknown): number | undefined => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 2147483647 ? value : undefined;
export function readTokenUsage(value: unknown): TokenUsage | undefined {
  if (!value || typeof value !== 'object') return;
  const v = value as Record<string, any>;
  const input = count(v.input_tokens ?? v.inputTokens), output = count(v.output_tokens ?? v.outputTokens);
  if (input === undefined || output === undefined) return;
  const total = count(v.total_tokens ?? v.totalTokens) ?? count(input + output);
  if (total === undefined) return;
  const cached = count(v.input_tokens_details?.cached_tokens ?? v.cachedInputTokens);
  const reasoning = count(v.output_tokens_details?.reasoning_tokens ?? v.reasoningOutputTokens);
  return { input_tokens: input, output_tokens: output, total_tokens: total, ...(cached !== undefined ? { input_tokens_details: { cached_tokens: cached } } : {}), ...(reasoning !== undefined ? { output_tokens_details: { reasoning_tokens: reasoning } } : {}) };
}
export function chatTokenUsage(usage: TokenUsage | undefined) {
  return usage ? { prompt_tokens: usage.input_tokens, completion_tokens: usage.output_tokens, total_tokens: usage.total_tokens, ...(usage.input_tokens_details ? { prompt_tokens_details: usage.input_tokens_details } : {}), ...(usage.output_tokens_details ? { completion_tokens_details: usage.output_tokens_details } : {}) } : null;
}
export function recordTokenUsage(queue: RequestQueueService, accountId: string, responseId: string, modelId: string | undefined, transport: string, usage: TokenUsage | undefined) {
  if (!usage) return;
  // Idempotent across completed events, response retrieval and websocket replay.
  const hash = createHash('sha256').update(accountId + ':' + responseId).digest('hex');
  const id = `${hash.slice(0,8)}-${hash.slice(8,12)}-4${hash.slice(13,16)}-a${hash.slice(17,20)}-${hash.slice(20,32)}`;
  queue.defer('usage:' + id, () => prisma.usageSnapshot.upsert({ where: { id }, create: { id, accountId, periodLabel: 'inference', requestsCount: 1, inputTokens: usage.input_tokens, outputTokens: usage.output_tokens, totalTokens: usage.total_tokens, cachedInputTokens: usage.input_tokens_details?.cached_tokens, reasoningTokens: usage.output_tokens_details?.reasoning_tokens, modelId, transport, providerStatusNote: 'Provider-reported inference usage; no cost or quota estimate.' }, update: {} }));
}
