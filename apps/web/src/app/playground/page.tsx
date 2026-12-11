"use client";

import { useState, useRef, useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Play, Square, Terminal } from "lucide-react";
import { DashboardShell } from "@/components/dashboard-shell";
import { API_BASE, apiFetch } from "@/lib/api";

interface ThreadSummary {
  id: string;
  title: string;
  accountId: string;
  workspacePath: string;
  defaultModelId: string | null;
}

interface TurnItem {
  id: string;
  prompt: string;
  responseText: string;
  status: string;
  modelId: string;
  errorMessage?: string | null;
}

export default function PlaygroundPage() {
  const queryClient = useQueryClient();
  const [selectedAccountId, setSelectedAccountId] = useState("");
  const [selectedModelId, setSelectedModelId] = useState("");
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [prompt, setPrompt] = useState("");
  const [streamingText, setStreamingText] = useState("");
  const [activeTurnId, setActiveTurnId] = useState<string | null>(null);
  const [isStreaming, setIsStreaming] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const frame = useRef<number | null>(null);
  const pendingText = useRef("");
  useEffect(
    () => () => {
      abort.current?.abort();
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    },
    [],
  );
  const [copied, setCopied] = useState(false);

  const { data: accountsData } = useQuery({
    queryKey: ["accounts"],
    queryFn: () =>
      apiFetch<{
        accounts: Array<{ id: string; label: string; status: string }>;
      }>("/api/v1/accounts"),
  });

  const { data: modelsData } = useQuery({
    queryKey: ["models", selectedAccountId],
    queryFn: () =>
      apiFetch<{
        models: Array<{ id: string; modelId: string; displayName: string }>;
      }>(
        `/api/v1/models${selectedAccountId ? "?accountId=" + selectedAccountId : ""}`,
      ),
  });

  const { data: threadsData } = useQuery({
    queryKey: ["threads"],
    queryFn: () => apiFetch<{ threads: ThreadSummary[] }>("/api/v1/threads"),
  });

  const { data: threadDetail } = useQuery({
    queryKey: ["thread-detail", activeThreadId],
    queryFn: () =>
      apiFetch<{ thread: ThreadSummary & { turns: TurnItem[] } }>(
        `/api/v1/threads/${activeThreadId}`,
      ),
    enabled: Boolean(activeThreadId),
  });

  const accounts = accountsData?.accounts ?? [];
  const models = modelsData?.models ?? [];
  const threads = threadsData?.threads ?? [];
  useEffect(() => {
    if (
      models.length &&
      !models.some((model) => model.modelId === selectedModelId)
    )
      setSelectedModelId(models[0]!.modelId);
  }, [modelsData, selectedModelId]);

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prompt.trim() || isStreaming) return;
    setErrorMsg(null);
    setStreamingText("");
    setIsStreaming(true);
    const controller = new AbortController();
    abort.current = controller;
    pendingText.current = "";

    try {
      let threadId = activeThreadId;
      if (!threadId) {
        const accountId = selectedAccountId || accounts[0]?.id;
        if (!accountId) {
          throw new Error(
            "Connect at least one ChatGPT account before starting a Codex session.",
          );
        }
        const created = await apiFetch<{ thread: ThreadSummary }>(
          "/api/v1/threads",
          {
            method: "POST",
            body: JSON.stringify({
              accountId,
              title: prompt.slice(0, 48),
              modelId: selectedModelId,
            }),
          },
        );
        threadId = created.thread.id;
        setActiveThreadId(threadId);
        await queryClient.invalidateQueries({ queryKey: ["threads"] });
      }

      const res = await fetch(
        `${API_BASE}/api/v1/threads/${threadId}/turns?stream=true`,
        {
          method: "POST",
          signal: controller.signal,
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            Accept: "text/event-stream",
          },
          body: JSON.stringify({ prompt, modelId: selectedModelId }),
        },
      );

      if (!res.ok || !res.body) {
        const errPayload = await res
          .json()
          .catch(() => ({ message: "Failed to start turn stream." }));
        throw new Error(errPayload.message ?? "Stream failed.");
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split("\n\n");
        buffer = events.pop() ?? "";

        for (const rawEvent of events) {
          const lines = rawEvent.split("\n");
          const eventLine = lines.find((l) => l.startsWith("event: "));
          const dataLine = lines.find((l) => l.startsWith("data: "));
          if (!eventLine || !dataLine) continue;

          const eventName = eventLine.slice(7).trim();
          const payload = JSON.parse(dataLine.slice(6)) as Record<
            string,
            unknown
          >;

          if (
            eventName === "turn.created" &&
            typeof payload.turnId === "string"
          ) {
            setActiveTurnId(payload.turnId);
          } else if (
            eventName === "item.delta" &&
            typeof payload.delta === "string"
          ) {
            pendingText.current += payload.delta;
            if (frame.current === null)
              frame.current = requestAnimationFrame(() => {
                setStreamingText(pendingText.current);
                frame.current = null;
              });
          } else if (eventName === "error") {
            setErrorMsg(String(payload.message ?? "Provider error occurred."));
          }
        }
      }

      setPrompt("");
      await queryClient.invalidateQueries({
        queryKey: ["thread-detail", threadId],
      });
    } catch (err) {
      if (!controller.signal.aborted)
        setErrorMsg(
          err instanceof Error ? err.message : "Playground execution failed.",
        );
    } finally {
      abort.current = null;
      if (frame.current !== null) {
        cancelAnimationFrame(frame.current);
        frame.current = null;
      }
      setStreamingText(pendingText.current);
      setIsStreaming(false);
      setActiveTurnId(null);
    }
  };

  const handleCancel = async () => {
    abort.current?.abort();
    if (!activeTurnId) return;
    await apiFetch(`/api/v1/turns/${activeTurnId}/cancel`, {
      method: "POST",
    }).catch(() => {});
    setIsStreaming(false);
  };

  const copyLatest = async (text: string) => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <DashboardShell>
      <div className="grid grid-cols-1 lg:grid-cols-4 gap-6 h-[calc(100vh-8rem)]">
        {/* Thread History Sidebar */}
        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-4 flex flex-col space-y-3 overflow-hidden">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">Sessions</h2>
            <button
              onClick={() => {
                setActiveThreadId(null);
                setStreamingText("");
              }}
              className="text-xs text-indigo-500 hover:underline"
            >
              + New
            </button>
          </div>
          <div className="flex-1 overflow-y-auto space-y-1.5">
            {threads.map((t) => (
              <button
                key={t.id}
                onClick={() => setActiveThreadId(t.id)}
                className={`w-full text-left px-3 py-2 rounded-md text-xs transition-colors ${
                  activeThreadId === t.id
                    ? "bg-indigo-600/15 text-indigo-400 font-medium"
                    : "hover:bg-[var(--muted)]"
                }`}
              >
                <div className="truncate">{t.title}</div>
              </button>
            ))}
          </div>
        </div>

        {/* Main Playground Area */}
        <div className="lg:col-span-3 rounded-xl border border-[var(--border)] bg-[var(--card)] flex flex-col overflow-hidden">
          <div className="p-3 border-b border-[var(--border)] flex flex-wrap items-center gap-3">
            <select
              value={selectedAccountId || accounts[0]?.id || ""}
              onChange={(e) => setSelectedAccountId(e.target.value)}
              className="rounded-md border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-xs"
            >
              {accounts.length === 0 && (
                <option value="">No Accounts Connected</option>
              )}
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label} ({a.status})
                </option>
              ))}
            </select>

            <select
              value={selectedModelId}
              onChange={(e) => setSelectedModelId(e.target.value)}
              className="rounded-md border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-xs"
            >
              <option value="codex-mini-latest">codex-mini-latest</option>
              <option value="gpt-5-codex">gpt-5-codex</option>
              {models.map((m) => (
                <option key={m.id} value={m.modelId}>
                  {m.displayName}
                </option>
              ))}
            </select>

            {threadDetail?.thread && (
              <div className="ml-auto flex items-center gap-1.5 text-[11px] text-[var(--muted-fg)] font-mono">
                <Terminal className="h-3.5 w-3.5" />
                <span className="truncate max-w-xs">
                  {threadDetail.thread.workspacePath}
                </span>
              </div>
            )}
          </div>

          <div className="flex-1 overflow-y-auto p-5 space-y-5">
            {errorMsg && (
              <div className="rounded-md border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-xs text-red-500">
                {errorMsg}
              </div>
            )}

            {threadDetail?.thread.turns.map((turn) => (
              <div key={turn.id} className="space-y-3">
                <div className="rounded-lg bg-[var(--muted)] p-3 text-sm">
                  <div className="text-[11px] text-[var(--muted-fg)] mb-1">
                    You · {turn.modelId}
                  </div>
                  <div className="whitespace-pre-wrap">{turn.prompt}</div>
                </div>
                <div className="rounded-lg border border-[var(--border)] p-4 text-sm relative">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-[11px] text-indigo-400 font-medium">
                      Codex ({turn.status})
                    </span>
                    {turn.responseText && (
                      <button
                        onClick={() => copyLatest(turn.responseText)}
                        className="inline-flex items-center gap-1 text-xs text-[var(--muted-fg)] hover:text-[var(--fg)]"
                      >
                        {copied ? (
                          <Check className="h-3.5 w-3.5" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                        <span>Copy</span>
                      </button>
                    )}
                  </div>
                  <pre className="whitespace-pre-wrap font-mono text-xs leading-relaxed">
                    {turn.responseText || turn.errorMessage || ""}
                  </pre>
                </div>
              </div>
            ))}

            {isStreaming && (
              <div className="rounded-lg border border-indigo-500/40 bg-indigo-500/5 p-4 text-sm">
                <div className="text-[11px] text-indigo-400 font-medium mb-2">
                  Streaming response...
                </div>
                <pre className="whitespace-pre-wrap font-mono text-xs leading-relaxed">
                  {streamingText}
                </pre>
              </div>
            )}
          </div>

          <form
            onSubmit={handleSend}
            className="p-3 border-t border-[var(--border)] flex gap-2"
          >
            <input
              type="text"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="Send an instruction to Codex App Server..."
              className="flex-1 rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm outline-none focus:border-indigo-500"
            />
            {isStreaming ? (
              <button
                type="button"
                onClick={handleCancel}
                className="inline-flex items-center gap-1.5 rounded-md bg-red-600 hover:bg-red-500 px-4 py-2 text-sm font-medium text-white"
              >
                <Square className="h-3.5 w-3.5" />
                <span>Stop</span>
              </button>
            ) : (
              <button
                type="submit"
                disabled={!prompt.trim()}
                className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-4 py-2 text-sm font-medium text-white"
              >
                <Play className="h-3.5 w-3.5" />
                <span>Run</span>
              </button>
            )}
          </form>
        </div>
      </div>
    </DashboardShell>
  );
}
