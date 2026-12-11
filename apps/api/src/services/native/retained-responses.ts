import { createHash } from 'node:crypto';
type Item = Record<string, unknown>;
type Entry = { expires: number; bytes: number; items: Item[]; prefix: string };
export type ProtocolSnapshot = Pick<Entry, 'items' | 'prefix'>;

function consistentToolHistory(items: Item[], requireResults: boolean) {
  const calls = new Map<string, string>();
  const seen = new Set<string>();
  for (const item of items) {
    const type = String(item.type);
    if (!['custom_tool_call', 'function_call', 'custom_tool_call_output', 'function_call_output'].includes(type)) continue;
    const id = String(item.call_id);
    if (type.endsWith('_output')) {
      if (calls.get(id) !== type.slice(0, -7)) return false;
      calls.delete(id);
    } else {
      if (seen.has(id)) return false;
      seen.add(id);
      calls.set(id, type);
    }
  }
  return !requireResults || calls.size === 0;
}

const object = (value: unknown): value is Item => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const inputItems = (input: unknown): Item[] | undefined => typeof input === 'string'
  ? [{ role: 'user', content: input }]
  : Array.isArray(input) && input.every(object) ? input : undefined;
function ordered(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(ordered);
  return object(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(value[key])])) : value;
}
function prefix(body: Item): string {
  // Changes to instructions/tools/unknown model options cannot be assumed safe
  // for reasoning whose authenticated state was produced by an earlier prefix.
  const { input: _input, previous_response_id: _previous, stream: _stream, store: _store, ...options } = body;
  return createHash('sha256').update(JSON.stringify(ordered(options))).digest('hex');
}

// Deliberately conservative: hosted tools, references, compaction and unknown
// item types need provider-specific evidence before they can be replayed safely.
function replayable(items: Item[]): boolean {
  return items.every(item => {
    if (item.type === 'additional_tools') return item.role === 'developer' && Array.isArray(item.tools) && clientToolsOnly(item.tools);
    if (item.type === 'reasoning') return typeof item.encrypted_content === 'string' && item.encrypted_content.length > 0;
    if (['function_call', 'custom_tool_call', 'function_call_output', 'custom_tool_call_output'].includes(String(item.type)))
      return typeof item.call_id === 'string' && item.call_id.length > 0;
    if (item.type !== 'message' && !(item.type == null && item.role)) return false;
    return typeof item.content === 'string' || (Array.isArray(item.content) && item.content.every(part => object(part) &&
      ['input_text', 'output_text', 'input_image'].includes(String(part.type)) && part.file_id == null));
  });
}

function clientToolsOnly(tools: unknown): boolean {
  return tools == null || (Array.isArray(tools) && tools.every(tool => object(tool) &&
    (['function', 'custom'].includes(String(tool.type)) || (tool.type === 'namespace' && clientToolsOnly(tool.tools)))));
}

/** Bounded hot cache. Durable snapshots are authenticated separately. */
export class RetainedResponses {
  private entries = new Map<string, Entry>();
  private bytes = 0;
  private readonly maxBytes = 8 * 1024 * 1024;
  private readonly maxEntryBytes = 2 * 1024 * 1024;
  private readonly ttl = 15 * 60_000;
  private drop(id: string) {
    const entry = this.entries.get(id);
    if (entry) this.bytes -= entry.bytes;
    this.entries.delete(id);
  }
  clear() { this.entries.clear(); this.bytes = 0; }
  expire() {
    for (const [id, entry] of this.entries) if (entry.expires <= Date.now()) this.drop(id);
  }
  private key(scope: string, id: string) { return JSON.stringify([scope, id]); }
  has(scope: string, id: string) {
    this.expire();
    return this.entries.has(this.key(scope, id));
  }
  restore(scope: string, id: string, snapshot: ProtocolSnapshot) {
    if (!Array.isArray(snapshot.items) || !snapshot.items.every(object) || !replayable(snapshot.items)
      || !consistentToolHistory(snapshot.items, false) || typeof snapshot.prefix !== 'string') return;
    this.cache(scope, id, snapshot);
  }
  private fullInput(scope: string, body: Item): Item[] | undefined {
    this.expire();
    if (body.conversation != null || body.background === true || body.truncation === 'auto' || body.context_management != null || !clientToolsOnly(body.tools)) return;
    const input = inputItems(body.input);
    if (!input || !replayable(input)) return;
    if (body.previous_response_id == null) {
      // Without a verified parent, only a fresh prompt establishes a baseline.
      if (!input.length || input.some(item => !['user','system','developer'].includes(String(item.role)) ||
        (item.type != null && item.type !== 'message'))) return;
      return input;
    }
    if (typeof body.previous_response_id !== 'string') return;
    const previous = this.entries.get(this.key(scope, body.previous_response_id));
    if (!previous || previous.prefix !== prefix(body)) return;
    return [...previous.items, ...input];
  }
  recover(scope: string, body: Item): Item | undefined {
    if (typeof body.previous_response_id !== 'string') return;
    const input = this.fullInput(scope, body);
    if (!input || !consistentToolHistory(input, true)) return;
    // Keep every retained item/opaque field and all current request options.
    const { previous_response_id: _previous, ...fresh } = body;
    return { ...fresh, input };
  }
  remember(scope: string, body: Item, response: Item) {
    // No incomplete, failed, background or summary-only reasoning baselines.
    if (body.store === false) return;
    if (response.status !== 'completed' || response.object !== 'response' || typeof response.id !== 'string' ||
      !Array.isArray(response.output) || !response.output.every(object)) return;
    const input = this.fullInput(scope, body);
    if (!input || !replayable(response.output)) return;
    const usage = object(response.usage) ? response.usage : undefined;
    const details = object(usage?.output_tokens_details) ? usage.output_tokens_details : undefined;
    const ciphertext = response.output.some(item => item.type === 'reasoning' && typeof item.encrypted_content === 'string');
    if (!ciphertext && details?.reasoning_tokens !== 0) return;
    const items = [...input, ...response.output];
    if (!consistentToolHistory(items, false)) return;
    return this.cache(scope, response.id, { items, prefix: prefix(body) });
  }
  private cache(scope: string, responseId: string, snapshot: ProtocolSnapshot) {
    const items = snapshot.items;
    const serialized = JSON.stringify(items);
    const bytes = Buffer.byteLength(serialized);
    if (bytes > this.maxEntryBytes) return;
    const id = this.key(scope, responseId);
    this.drop(id);
    while (this.entries.size >= 64 || this.bytes + bytes > this.maxBytes) this.drop(this.entries.keys().next().value!);
    // Independent snapshot; subsequent observers/callers cannot mutate the chain.
    this.entries.set(id, { expires: Date.now() + this.ttl, bytes, items: JSON.parse(serialized), prefix: snapshot.prefix });
    this.bytes += bytes;
    return snapshot;
  }
}

// Read only bounded error bodies before any downstream output. Rebuild the
// original response so non-replay errors retain their exact bytes/status/headers.
export async function inspectReplayError(response: Response): Promise<{ response: Response; message?: string }> {
  if (response.status !== 400 || !response.body || !response.headers.get('content-type')?.includes('json')) return { response };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    chunks.push(part.value); size += part.value.byteLength;
    if (size > 64 * 1024) {
      // Continue passthrough without buffering a potentially huge upstream error.
      const body = new ReadableStream<Uint8Array>({
        start(controller) { for (const chunk of chunks) controller.enqueue(chunk); },
        async pull(controller) { const next = await reader.read(); if (next.done) controller.close(); else controller.enqueue(next.value); },
        cancel(reason) { return reader.cancel(reason); },
      });
      return { response: new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers }) };
    }
  }
  const bytes = Buffer.concat(chunks);
  let message: string | undefined;
  try { const value = JSON.parse(bytes.toString('utf8')); if (typeof value?.error?.message === 'string') message = value.error.message; } catch { /* Preserve malformed upstream error. */ }
  return { response: new Response(bytes, { status: response.status, statusText: response.statusText, headers: response.headers }), message };
}
