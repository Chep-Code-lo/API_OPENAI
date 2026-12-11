import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { createInterface, type Interface } from "node:readline";
import { EventEmitter } from "node:events";
import { resolveCodexBinary } from "@nexus/config";

type Handler = (
  method: string,
  params: Record<string, unknown>,
) => Promise<unknown>;
type Notification = { method: string; params: Record<string, unknown> };
export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: number;
  method: string;
  params?: Record<string, unknown>;
}
export interface JsonRpcNotification {
  jsonrpc: "2.0";
  method: string;
  params?: Record<string, unknown>;
}
export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export class StdioJsonRpcTransport extends EventEmitter {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private starting?: Promise<void>;
  private started = false;
  private closed = false;
  private lines?: Interface;
  private nextId = 1;
  private writes: Promise<void> = Promise.resolve();
  private pending = new Map<
    number,
    {
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private serverRequestHandler?: Handler;
  private threads = new Map<
    string,
    { notify: (event: Notification) => void; request?: Handler }
  >();

  constructor(
    private readonly binPath: string,
    private readonly workspacePath: string,
    private readonly accessToken: string,
    private readonly requestTimeoutMs = 30000,
    private readonly codexHome?: string,
  ) {
    super();
  }
  setServerRequestHandler(handler: Handler): void {
    this.serverRequestHandler = handler;
  }
  subscribeThread(
    threadId: string,
    notify: (event: Notification) => void,
    request?: Handler,
  ): () => void {
    if (this.threads.has(threadId))
      throw new Error("A turn is already active on this thread.");
    this.threads.set(threadId, { notify, request });
    return () => {
      this.threads.delete(threadId);
    };
  }
  hasActiveThread(threadId: string): boolean {
    return this.threads.has(threadId);
  }
  private rejectPending(error: Error): void {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
  }
  async start(): Promise<void> {
    if (this.proc) return;
    if (this.starting) return this.starting;
    if (this.closed || this.started)
      throw new Error(
        "Codex transport is closed; acquire a new account session.",
      );
    this.starting = this.open();
    return this.starting;
  }
  private async open(): Promise<void> {
    this.started = true;
    const env: Record<string, string | undefined> = { ...process.env };
    for (const name of [
      "ENCRYPTION_MASTER_KEY",
      "SESSION_SECRET",
      "DATABASE_URL",
      "REDIS_URL",
      "ACCESS_TOKEN",
      "OPENAI_API_KEY",
      "CODEX_API_KEY",
      "CODEX_ACCESS_TOKEN",
      "CHATGPT_AUTH_TOKEN",
      "NEXUS_API_KEY",
      "NEXUS_MCP_TOKEN",
      "POSTGRES_PASSWORD",
      "REDIS_PASSWORD",
      "TUNNEL_TOKEN",
      "CF_ACCESS_CLIENT_SECRET",
    ])
      delete env[name];
    env.CODEX_HOME = this.codexHome ?? `${this.workspacePath}/.codex`;
    await Promise.all([
      mkdir(this.workspacePath, { recursive: true }),
      mkdir(env.CODEX_HOME, { recursive: true, mode: 0o700 }),
    ]);
    if (this.closed)
      throw new Error("Codex transport closed during initialization.");
    const child = spawn(
      resolveCodexBinary(this.binPath, import.meta.url),
      [
        "-c",
        'cli_auth_credentials_store="file"',
        "app-server",
        "--listen",
        "stdio://",
      ],
      {
        cwd: this.workspacePath,
        env,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      },
    );
    this.proc = child;
    this.lines = createInterface({ input: child.stdout });
    this.lines.on("line", (line) => {
      let value: Record<string, unknown>;
      try {
        value = JSON.parse(line);
      } catch {
        return;
      }
      this.handleMessage(value);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (this.listenerCount("stderr"))
        this.emit("stderr", chunk.toString("utf8"));
    });
    child.on("exit", (code, signal) => {
      this.rejectPending(
        new Error(`Codex app-server exited (code=${code}, signal=${signal})`),
      );
      this.lines?.close();
      this.proc = null;
      for (const [threadId, handlers] of this.threads)
        handlers.notify({ method: "transport/closed", params: { threadId } });
      this.emit("exit", { code, signal });
      this.threads.clear();
    });
    child.on("error", (error) => {
      this.rejectPending(error);
      this.proc = null;
      if (this.listenerCount("error")) this.emit("error", error);
    });
  }
  private handleMessage(message: Record<string, unknown>): void {
    const id = message.id;
    if (typeof id === "number" && typeof message.method !== "string") {
      const entry = this.pending.get(id);
      if (!entry) return;
      clearTimeout(entry.timer);
      this.pending.delete(id);
      const error = message.error as
        | { code?: number; message?: string }
        | undefined;
      if (error)
        entry.reject(
          new Error(
            `RPC ${error.code ?? -32000}: ${error.message ?? "Unknown RPC error"}`,
          ),
        );
      else entry.resolve(message.result);
    } else if (typeof message.method === "string") {
      const params = (message.params as Record<string, unknown>) ?? {};
      const threadId =
        typeof params.threadId === "string" ? params.threadId : "";
      if (typeof id === "number" || typeof id === "string") {
        const handler =
          this.threads.get(threadId)?.request ?? this.serverRequestHandler;
        const result = handler
          ? Promise.resolve().then(() =>
              handler(message.method as string, params),
            )
          : Promise.reject(new Error("Unhandled server request"));
        void result
          .then(
            (value) => this.writeLine({ jsonrpc: "2.0", id, result: value }),
            () =>
              this.writeLine({
                jsonrpc: "2.0",
                id,
                error: {
                  code: -32000,
                  message: "Server request declined or failed.",
                },
              }),
          )
          .catch(() => {});
      } else {
        const notification = { method: message.method, params };
        try {
          this.threads.get(threadId)?.notify(notification);
        } catch {
          try {
            this.threads
              .get(threadId)
              ?.notify({ method: "transport/closed", params: { threadId } });
          } catch {}
        }
        this.emit("notification", notification);
      }
    }
  }
  private writeLine(payload: unknown, requestId?: number): Promise<void> {
    const child = this.proc;
    const line = `${JSON.stringify(payload)}\n`;
    const write = this.writes.then(() => {
      if (requestId !== undefined && !this.pending.has(requestId)) return;
      if (!child || this.proc !== child || !child.stdin.writable || this.closed)
        throw new Error("Codex transport is not connected.");
      return new Promise<void>((resolve, reject) =>
        child.stdin.write(line, (error) => (error ? reject(error) : resolve())),
      );
    });
    this.writes = write.catch(() => {});
    return write;
  }
  async request<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    timeoutMs = this.requestTimeoutMs,
  ): Promise<T> {
    await this.start();
    if (this.pending.size >= 128) throw new Error("Codex RPC queue is full.");
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Codex request timed out (${method})`));
      }, timeoutMs);
      timer.unref();
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      });
      void this.writeLine({ jsonrpc: "2.0", id, method, params }, id).catch(
        (error) => {
          const entry = this.pending.get(id);
          if (entry) {
            clearTimeout(entry.timer);
            this.pending.delete(id);
            reject(error);
          }
        },
      );
    });
  }
  notify(method: string, params?: Record<string, unknown>): void {
    void this.start()
      .then(() => this.writeLine({ jsonrpc: "2.0", method, params }))
      .catch((error) => {
        if (this.listenerCount("error")) this.emit("error", error);
      });
  }
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.rejectPending(new Error("Codex transport closed."));
    const child = this.proc;
    if (!child) {
      await this.starting?.catch(() => {});
      return;
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        resolve();
      }, 2000);
      timer.unref();
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
      child.kill("SIGTERM");
    });
    this.proc = null;
    this.lines?.close();
    this.threads.clear();
  }
}
