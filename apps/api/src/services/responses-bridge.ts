import { readTokenUsage, type TokenUsage } from './token-usage.js';
import { randomUUID } from "node:crypto";
import type { AppConfig } from "@nexus/config";
import {
  StdioJsonRpcTransport,
  type CodexAdapter,
  type CodexAuthContext,
} from "@nexus/codex-adapter";
import { ErrorCode, GatewayError } from "@nexus/shared";

export type Item = Record<string, unknown>;
interface Tool {
  alias: string;
  name: string;
  namespace?: string;
  custom: boolean;
  definition: Item;
}
export interface InferenceInput {
  model: string;
  instructions?: string;
  input: Item[];
  tools: Item[];
  reasoning?: {
    effort?: string;
    summary?: "auto" | "concise" | "detailed" | "none";
  };
}
export interface ReasoningEvent {
  itemId: string;
  summaryIndex: number;
  delta: string;
}
export interface InferenceResult {
  text: string;
  calls: Item[];
  usage?: TokenUsage;
  protocol?: { rawEvents: number; rawReasoning: number; encryptedReasoning: number };
  reasoning?: Item[];
}
export type ResponseRunner = (
  auth: CodexAuthContext,
  input: InferenceInput,
  onText: (delta: string) => void,
  signal: AbortSignal,
  onReasoning?: (event: ReasoningEvent) => void,
) => Promise<InferenceResult>;

export function clientTools(definitions: Item[]): Tool[] {
  const tools: Tool[] = [];
  const add = (tool: Item, namespace?: string) => {
    if (tool.type === "namespace" && Array.isArray(tool.tools)) {
      for (const nested of tool.tools) add(nested as Item, String(tool.name));
      return;
    }
    if (tool.type !== "function" && tool.type !== "custom") {
      throw new GatewayError({
        code: ErrorCode.INVALID_REQUEST,
        message: `Unsupported tool type: ${String(tool.type)}. Disable built-in web search in the client; function and custom tools are supported.`,
        statusCode: 400,
      });
    }
    if (typeof tool.name !== "string" || !tool.name)
      throw new GatewayError({
        code: ErrorCode.INVALID_REQUEST,
        message: "Tool name is required.",
        statusCode: 400,
      });
    const alias = `nexus_client_${tools.length}`;
    const custom = tool.type === "custom";
    tools.push({
      alias,
      name: tool.name,
      namespace,
      custom,
      definition: {
        type: "function",
        name: alias,
        description: `Client tool ${namespace ? namespace + "." : ""}${tool.name}. ${String(tool.description ?? "")}${custom ? "\nSupply the complete raw tool input as the input string. " + JSON.stringify(tool.format ?? {}) : ""}`,
        inputSchema: custom
          ? {
              type: "object",
              properties: { input: { type: "string" } },
              required: ["input"],
              additionalProperties: false,
            }
          : (tool.parameters ?? { type: "object", properties: {} }),
      },
    });
  };
  for (const tool of definitions) add(tool);
  return tools;
}

// New Codex clients declare tools in developer additional_tools history items.
// The bridge registers those as dynamic client tools instead of treating them
// as text messages. Native Responses forwarding does not use this conversion.
export function prepareLegacyInput(
  items: Item[],
  definitions: Item[],
): { items: Item[]; tools: Item[] } {
  const declarations = items.filter((item) => item.type === "additional_tools");
  if (!declarations.length) return { items, tools: definitions };
  const all = [...definitions];
  for (const item of declarations) {
    if (
      item.role !== "developer" ||
      !Array.isArray(item.tools) ||
      item.tools.some(
        (tool) => !tool || typeof tool !== "object" || Array.isArray(tool),
      )
    ) {
      throw new GatewayError({
        code: ErrorCode.INVALID_REQUEST,
        message:
          "additional_tools requires a developer role and an array of tool definitions.",
        statusCode: 400,
      });
    }
    for (const tool of item.tools as Item[])
      if (
        !all.some(
          (existing) => JSON.stringify(existing) === JSON.stringify(tool),
        )
      )
        all.push(tool);
  }
  const flattened = clientTools(all);
  if (flattened.length > 256)
    throw new GatewayError({
      code: ErrorCode.INVALID_REQUEST,
      message: "Too many client tools for the App Server bridge (maximum 256).",
      statusCode: 400,
    });
  const names = new Set<string>();
  for (const tool of flattened) {
    const name = JSON.stringify([tool.namespace ?? "", tool.name]);
    if (names.has(name))
      throw new GatewayError({
        code: ErrorCode.INVALID_REQUEST,
        message:
          "Conflicting duplicate client tool declarations are not supported by the App Server bridge.",
        statusCode: 400,
      });
    names.add(name);
  }
  return {
    items: items.filter((item) => item.type !== "additional_tools"),
    tools: all,
  };
}

// The App Server bridge creates a fresh thread for each response. Apply the
// latest positional effort to turn/start instead of injecting an untrusted
// configuration control (which Codex may filter from injected history).
// Keep original controls in stored client history; native passthrough is untouched.
export function prepareLegacyConfiguration(
  items: Item[],
  initial: InferenceInput["reasoning"] | null | undefined,
): { items: Item[]; reasoning: InferenceInput["reasoning"] } {
  let reasoning = initial ?? undefined;
  const messages: Item[] = [];
  for (const item of items) {
    if (item.type !== "configuration_update") {
      messages.push(item);
      continue;
    }
    const settings = item.reasoning;
    if (
      Object.keys(item).some(
        (key) => !["type", "id", "reasoning"].includes(key),
      )
    ) {
      throw new GatewayError({
        code: ErrorCode.INVALID_REQUEST,
        statusCode: 501,
        message:
          "The App Server bridge supports configuration_update.reasoning.effort only. Other configuration updates require a native Responses provider.",
      });
    }
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
      throw new GatewayError({
        code: ErrorCode.INVALID_REQUEST,
        statusCode: 400,
        message:
          "configuration_update requires a reasoning object with an effort value.",
      });
    }
    const update = settings as Item;
    if (Object.keys(update).some((key) => key !== "effort")) {
      throw new GatewayError({
        code: ErrorCode.INVALID_REQUEST,
        statusCode: 501,
        message:
          "This reasoning configuration update is not supported by the App Server bridge; use a native Responses provider.",
      });
    }
    // Effort names can be model-defined; do not fabricate or silently downgrade them.
    if (
      typeof update.effort !== "string" ||
      !/^[a-z][a-z0-9_-]{0,63}$/.test(update.effort)
    ) {
      throw new GatewayError({
        code: ErrorCode.INVALID_REQUEST,
        statusCode: 400,
        message:
          "configuration_update.reasoning.effort must be a non-empty effort name.",
      });
    }
    reasoning = { ...reasoning, effort: update.effort };
  }
  return { items: messages, reasoning };
}

function historyItems(items: Item[], tools: Tool[]): Item[] {
  return items.map((original) => {
    // Ordinary bridge IDs are gateway-local. Opaque items are different: their
    // original upstream ID can be authenticated by the ciphertext and MUST stay.
    const { id: _callerItemId, ...withoutId } = original;
    const item = typeof original.encrypted_content === 'string' ? original : withoutId;
    if (item.type === "function_call" || item.type === "custom_tool_call") {
      const tool = tools.find(
        (t) =>
          t.name === item.name &&
          (!t.namespace || t.namespace === item.namespace),
      );
      const { input: customInput, ...callFields } = item;
      return {
        ...(item.type === 'custom_tool_call' ? callFields : item),
        type: "function_call",
        call_id: item.call_id,
        name: tool?.alias ?? item.name,
        arguments:
          item.type === "custom_tool_call"
            ? JSON.stringify({ input: customInput })
            : item.arguments,
      };
    }
    if (item.type === "custom_tool_call_output")
      return {
        ...item,
        type: "function_call_output",
        call_id: item.call_id,
        output: item.output,
      };
    if (item.role) {
      const role = item.role === "system" ? "developer" : item.role;
      const content =
        typeof item.content === "string"
          ? [
              {
                type: role === "assistant" ? "output_text" : "input_text",
                text: item.content,
              },
            ]
          : Array.isArray(item.content)
            ? item.content.map((part) => ({
                ...part,
                type: part.type === "input_image" ? "input_image" : role === "assistant" ? "output_text" : "input_text",
              }))
            : item.content;
      return { ...item, type: "message", role, content };
    }
    return item;
  });
}

// Expose caller tools to Codex as dynamic tools. Calls are returned to the caller;
// they are never executed in the gateway's workspace. Each request replays the
// client's Responses history into an ephemeral thread, including tool results.
export function createResponseRunner(
  config: AppConfig,
  adapter: CodexAdapter,
): ResponseRunner {
  return async (auth, input, onText, signal, onReasoning) => {
    const tools = clientTools(input.tools);
    if (adapter.mode === "mock") {
      if (input.input.some(item => Array.isArray(item.content) && item.content.some((part: Item) => part.type === 'input_image'))) throw new GatewayError({ code: ErrorCode.INVALID_REQUEST, statusCode: 501, message: 'Mock mode cannot process images. Use a real vision-capable account/provider.' });
      const thread = await adapter.startThread(auth, { modelId: input.model });
      const result = await adapter.runTurn(
        auth,
        {
          threadId: thread.threadId,
          modelId: input.model,
          prompt: input.input
            .map((item) =>
              typeof item.content === "string"
                ? item.content
                : JSON.stringify(item),
            )
            .join("\n"),
        },
        (event) => {
          if (event.type === "item.delta") onText(event.delta);
        },
        signal,
      );
      return { text: result.fullText, calls: [] };
    }
    if (!auth.codexHome)
      throw new GatewayError({
        code: ErrorCode.INVALID_OAUTH_AUTH,
        message:
          "Connect this account using the Codex sign-in button before using external API clients.",
        statusCode: 401,
      });
    const lease = await adapter.acquireTransport?.(auth);
    const transport =
      lease?.transport ??
      new StdioJsonRpcTransport(
        config.CODEX_BIN_PATH,
        auth.workspacePath,
        "",
        30_000,
        auth.codexHome,
      );
    let detach = () => {};
    let cancelled = false;
    let threadId = "";
    let turnId = "";
    let text = "";
    let usage: TokenUsage | undefined;
    const calls: Item[] = [];
    const summaries = new Map<string, Map<number, string>>();
    const rawReasoning = new Map<string, Item>();
    const summaryReasoning = (): Item[] =>
      [...summaries].map(([id, parts]) => ({
        id,
        type: "reasoning",
        summary: [...parts]
          .sort((a, b) => a[0] - b[0])
          .map(([, text]) => ({ type: "summary_text", text })),
      }));
    const reasoning = (): Item[] => {
      const result = new Map(summaryReasoning().map(item => [String(item.id), item]));
      for (const [id, item] of rawReasoning) result.set(id, { ...result.get(id), ...item });
      return [...result.values()];
    };
    let finish: (result: InferenceResult) => void = () => {};
    let fail: (error: Error) => void = () => {};
    let settled = false;
    let completedResult: InferenceResult | undefined;
    let unsupportedOpaqueOutput: GatewayError | undefined;
    let rawEvents = 0, rawReasoningCount = 0;
    const done = new Promise<InferenceResult>((resolve, reject) => {
      finish = (result) => {
        if (!settled) {
          settled = true;
          completedResult = { ...result, ...(usage ? { usage } : {}), protocol: { rawEvents, rawReasoning: rawReasoningCount, encryptedReasoning: rawReasoning.size } };
          resolve(completedResult);
        }
      };
      fail = (error) => {
        if (!settled) {
          settled = true;
          reject(error);
        }
      };
    });
    // Attach rejection handling before handshake, so startup errors cannot leave
    // an unobserved rejected promise while the RPC request is also failing.
    void done.catch(() => {});
    const onAbort = () => {
      cancelled = true;
      fail(
        new GatewayError({
          code: ErrorCode.STREAM_INTERRUPTED,
          message: "Request cancelled or timed out.",
          statusCode: 408,
        }),
      );
    };
    signal.addEventListener("abort", onAbort, { once: true });
    const timeout = setTimeout(onAbort, config.CODEX_TURN_TIMEOUT_MS);
    let idle = setTimeout(onAbort, config.UPSTREAM_FIRST_BYTE_TIMEOUT_MS);
    const handleServerRequest = async (method: string, params: Item) => {
      if (method === "item/tool/call") {
        const tool = tools.find((t) => t.alias === params.tool);
        if (!tool) throw new Error("Unknown client tool");
        const args =
          typeof params.arguments === "string"
            ? JSON.parse(params.arguments)
            : params.arguments;
        calls.push({
          type: tool.custom ? "custom_tool_call" : "function_call",
          id: `fc_${randomUUID().replaceAll("-", "")}`,
          call_id: String(params.callId),
          name: tool.name,
          ...(tool.namespace ? { namespace: tool.namespace } : {}),
          ...(tool.custom
            ? { input: String((args as Item)?.input ?? "") }
            : { arguments: JSON.stringify(args ?? {}) }),
          status: "completed",
        });
        // End this inference at the tool boundary; the client executes the tool
        // locally and includes its output in its next /responses request.
        finish({
          text,
          calls,
          ...((summaries.size || rawReasoning.size) ? { reasoning: reasoning() } : {}),
        });
        return {
          success: false,
          contentItems: [
            {
              type: "inputText",
              text: "Execution delegated to the API client.",
            },
          ],
        };
      }
      if (method === "item/permissions/requestApproval")
        return { permissions: {}, scope: "turn" };
      if (method.endsWith("/requestApproval")) return { decision: "decline" };
      throw new Error(`Unsupported server request: ${method}`);
    };
    const onNotification = (event: { method: string; params: Item }) => {
      if (event.params.threadId !== threadId) return;
      if (event.method === 'thread/tokenUsage/updated') {
        // This bridge uses one fresh ephemeral thread: total covers all upstream
        // calls in this request, while last would lose earlier tool/retry usage.
        usage = readTokenUsage((event.params.tokenUsage as Item)?.total) ?? usage;
        if (completedResult && usage) completedResult.usage = usage;
        return;
      }
      if (event.method === 'rawResponseItem/completed') {
        rawEvents++;
        const item = event.params.item as Item | undefined;
        if (item?.type !== 'reasoning' && typeof item?.encrypted_content === 'string') {
          cancelled = true;
          unsupportedOpaqueOutput = new GatewayError({ code: ErrorCode.INVALID_REQUEST, statusCode: 501, message: 'Upstream returned opaque non-reasoning output that the App Server bridge cannot losslessly translate. Use the original native Responses provider/account; do not repeat tools already executed.' });
          fail(unsupportedOpaqueOutput);
          return;
        }
        if (item?.type === 'reasoning') rawReasoningCount++;
        if (item?.type === 'reasoning' && typeof item.encrypted_content === 'string' && item.encrypted_content) {
          const id = typeof item.id === 'string' ? item.id : `raw:${rawReasoning.size}`;
          // Only protocol reasoning ciphertext and the public summary leave this
          // bridge; never expose internal raw content, credentials or RPC data.
          rawReasoning.set(id, { ...(typeof item.id === 'string' ? { id: item.id } : {}), type: 'reasoning', encrypted_content: item.encrypted_content, summary: Array.isArray(item.summary) ? item.summary : [], ...(item.internal_chat_message_metadata_passthrough != null ? { internal_chat_message_metadata_passthrough: item.internal_chat_message_metadata_passthrough } : {}) });
        }
        if (completedResult) {
          completedResult.reasoning = reasoning();
          completedResult.protocol = { rawEvents, rawReasoning: rawReasoningCount, encryptedReasoning: rawReasoning.size };
        }
        return;
      }
      if (settled) return;
      clearTimeout(idle); idle = setTimeout(onAbort, config.UPSTREAM_IDLE_TIMEOUT_MS);
      if (event.method === "transport/closed") {
        fail(new Error("Codex app-server disconnected."));
        return;
      }
      if (event.method === "item/agentMessage/delta") {
        const delta = String(event.params.delta ?? "");
        text += delta;
        onText(delta);
      } else if (event.method === "item/reasoning/summaryTextDelta") {
        const itemId = String(event.params.itemId);
        const summaryIndex = Number(event.params.summaryIndex ?? 0);
        const delta = String(event.params.delta ?? "");
        const parts = summaries.get(itemId) ?? new Map<number, string>();
        parts.set(summaryIndex, (parts.get(summaryIndex) ?? "") + delta);
        summaries.set(itemId, parts);
        onReasoning?.({ itemId, summaryIndex, delta });
      } else if (event.method === "turn/completed") {
        const turn = event.params.turn as Item;
        if (turn?.status === "failed")
          fail(
            new Error(
              String((turn.error as Item)?.message ?? "Codex turn failed."),
            ),
          );
        else
          finish({
            text,
            calls,
            ...((summaries.size || rawReasoning.size) ? { reasoning: reasoning() } : {}),
          });
      } else if (event.method === "error" && event.params.willRetry !== true) {
        fail(
          new Error(
            String(
              (event.params.error as Item)?.message ??
                "Codex inference failed.",
            ),
          ),
        );
      }
    };
    try {
      if (signal.aborted) throw new Error("Request cancelled");
      if (!lease) {
        transport.on("error", fail);
        transport.on("exit", () =>
          fail(new Error("Codex disconnected during the response.")),
        );
        transport.setServerRequestHandler(handleServerRequest);
        transport.on("notification", onNotification);
        await transport.start();
        await transport.request("initialize", {
          clientInfo: { name: "nexus-responses-gateway", version: "1.0.0" },
          capabilities: { experimentalApi: true },
        });
        transport.notify("initialized", {});
        const account = await transport.request<{ account?: { type: string } }>(
          "account/read",
          {},
        );
        if (account.account?.type !== "chatgpt")
          throw new GatewayError({
            code: ErrorCode.EXPIRED_OAUTH_AUTH,
            message:
              "ChatGPT session expired. Reconnect the account in Accounts.",
            statusCode: 401,
          });
      }
      const thread = await transport.request<{ thread: { id: string } }>(
        "thread/start",
        {
          model: input.model,
          cwd: auth.workspacePath,
          ephemeral: true,
          experimentalRawEvents: true,
          sandbox: "read-only",
          approvalPolicy: "never",
          baseInstructions:
            input.instructions ??
            "Follow the user instructions. Use the supplied client tools when needed.",
          developerInstructions:
            "You are serving a remote API client. Only use nexus_client_* dynamic tools for actions; all tools execute on the client. Do not use gateway filesystem or built-in tools.",
          config: {
            "features.shell_tool": false,
            "features.code_mode": false,
            "features.code_mode_host": false,
            "features.multi_agent": false,
            "features.sleep_tool": false,
            web_search: "disabled",
          },
          dynamicTools: tools.map((tool) => tool.definition),
        },
      );
      threadId = thread.thread.id;
      if (lease)
        detach = transport.subscribeThread(
          threadId,
          onNotification,
          handleServerRequest,
        );
      const history = historyItems(input.input, tools);
      const last = history.at(-1);
      const lastContent = last?.role === 'user' && Array.isArray(last.content)
        ? last.content as Item[] : null;
      const turnInput = lastContent?.map(part => part.type === 'input_image'
        ? { type: 'image', url: part.image_url, ...(part.detail != null ? { detail: part.detail } : {}) }
        : { type: 'text', text: String(part.text ?? '') });
      if (lastContent) history.pop();
      if (history.length)
        await transport.request("thread/inject_items", {
          threadId,
          items: history,
        });
      const turn = await transport.request<{ turn: { id: string } }>(
        "turn/start",
        {
          threadId,
          model: input.model,
          input: turnInput ?? [{ type: 'text', text: 'Continue from the supplied conversation and tool results.' }],
          ...(input.reasoning?.effort
            ? { effort: input.reasoning.effort }
            : {}),
          ...(input.reasoning?.summary
            ? { summary: input.reasoning.summary }
            : {}),
        },
      );
      turnId = turn.turn.id;
      return await done;
    } finally {
      clearTimeout(timeout);
      clearTimeout(idle);
      signal.removeEventListener("abort", onAbort);
      if (threadId && turnId && (calls.length || cancelled))
        await transport
          .request("turn/interrupt", { threadId, turnId }, 5000)
          .catch(() => {});
      if (lease) {
        if (threadId)
          await transport
            .request("thread/unsubscribe", { threadId }, 5000)
            .catch(() => {});
        detach();
        lease.release();
      } else { detach(); await transport.close(); }
      // Raw completion can arrive after a dynamic tool settled the result.
      // Never silently drop opaque fields discovered during the cleanup fence.
      if (unsupportedOpaqueOutput) throw unsupportedOpaqueOutput;
    }
  };
}
