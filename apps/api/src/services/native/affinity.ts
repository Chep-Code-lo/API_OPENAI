import { createHash } from 'node:crypto';
import { ErrorCode, GatewayError } from '@nexus/shared';

export type AffinityBinding = { kind: string; value: string };
type Item = Record<string, unknown>;
const opaqueTypes = new Set(['compaction', 'context_compaction', 'compaction_summary', 'item_reference']);
const toolOutputs = new Set(['function_call_output', 'custom_tool_call_output', 'mcp_call_output', 'computer_call_output', 'local_shell_call_output', 'shell_call_output', 'apply_patch_call_output']);
export const handoff = 'Restore access to the original account or use Checkpoint Handoff: open a new Codex session in the same workspace with a reviewed progress note.';

export function affinityError(message: string) {
  return new GatewayError({ code: ErrorCode.CONFLICT, statusCode: 409, message: `${message} ${handoff}` });
}

export function sessionBindings(headers: Record<string, unknown>): AffinityBinding[] {
  return ['thread-id', 'session-id'].flatMap(kind => {
    const value = headers[kind];
    if (value == null || value === '') return [];
    if (typeof value !== 'string' || value.length > 1000) throw affinityError('Invalid session identifier.');
    return [{ kind, value }];
  });
}

export function conversationId(value: unknown): string | undefined {
  if (typeof value === 'string' && value) return value;
  if (value && typeof value === 'object' && typeof (value as Item).id === 'string') return (value as Item).id as string;
}

export function itemBindings(input: unknown, output = false): AffinityBinding[] {
  if (!Array.isArray(input)) return [];
  const bindings = new Map<string, AffinityBinding>();
  const add = (kind: string, value: unknown) => {
    if (typeof value !== 'string' || !value) return;
    const digest = createHash('sha256').update(value).digest('hex');
    bindings.set(`${kind}:${digest}`, { kind, value: digest });
  };
  for (const item of input) {
    if (!item || typeof item !== 'object') continue;
    add('item', item.id);
    add('reasoning', item.encrypted_content);
    add('reasoning', item.encrypted_function_args);
    if (toolOutputs.has(item.type) || (output && typeof item.type === 'string' && item.type.endsWith('_call'))) add('tool-call', item.call_id);
    if (bindings.size > 512) throw affinityError('Too many continuation identifiers.');
  }
  return [...bindings.values()];
}

export function hasContinuation(body: Item): boolean {
  if (body.previous_response_id != null || body.conversation != null) return true;
  return Array.isArray(body.input) && body.input.some(item => item && typeof item === 'object' && (
    item.role === 'assistant' || item.type === 'reasoning' || toolOutputs.has(item.type) || opaqueTypes.has(item.type) ||
    (typeof item.type === 'string' && item.type.endsWith('_call')) || item.encrypted_content != null || item.encrypted_function_args != null
  ));
}
