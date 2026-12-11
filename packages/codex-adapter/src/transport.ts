import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { EventEmitter } from 'node:events';

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: number;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcNotification {
  jsonrpc: '2.0';
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: number;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export class StdioJsonRpcTransport extends EventEmitter {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }
  >();
  private serverRequestHandler?: (method: string, params: Record<string, unknown>) => Promise<unknown>;

  constructor(
    private readonly binPath: string,
    private readonly workspacePath: string,
    private readonly accessToken: string,
    private readonly requestTimeoutMs = 120000,
    private readonly codexHome?: string,
  ) {
    super();
  }

  setServerRequestHandler(
    handler: (method: string, params: Record<string, unknown>) => Promise<unknown>,
  ): void {
    this.serverRequestHandler = handler;
  }

  start(): void {
    if (this.proc) return;
    mkdirSync(this.workspacePath, { recursive: true });

    const sanitizedEnv: Record<string, string | undefined> = { ...process.env };
    delete sanitizedEnv.ENCRYPTION_MASTER_KEY;
    delete sanitizedEnv.SESSION_SECRET;
    delete sanitizedEnv.DATABASE_URL;
    delete sanitizedEnv.REDIS_URL;
    // Never inherit the host's own Codex identity or API credentials.
    delete sanitizedEnv.ACCESS_TOKEN;
    delete sanitizedEnv.OPENAI_API_KEY;
    delete sanitizedEnv.CODEX_API_KEY;
    delete sanitizedEnv.CODEX_ACCESS_TOKEN;
    delete sanitizedEnv.CHATGPT_AUTH_TOKEN;
    delete sanitizedEnv.NEXUS_API_KEY;
    delete sanitizedEnv.NEXUS_MCP_TOKEN;
    delete sanitizedEnv.POSTGRES_PASSWORD;
    delete sanitizedEnv.REDIS_PASSWORD;
    sanitizedEnv.CODEX_HOME = this.codexHome ?? `${this.workspacePath}/.codex`;
    mkdirSync(sanitizedEnv.CODEX_HOME, { recursive: true, mode: 0o700 });

    this.proc = spawn(this.binPath, ['-c', 'cli_auth_credentials_store="file"', 'app-server', '--listen', 'stdio://'], {
      cwd: this.workspacePath,
      env: sanitizedEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const rl = createInterface({ input: this.proc.stdout });
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const msg = JSON.parse(trimmed) as Record<string, unknown>;
        this.handleMessage(msg);
      } catch {
        // Ignore non-JSON diagnostic lines on stdout
      }
    });

    this.proc.stderr.on('data', (chunk: Buffer) => {
      this.emit('stderr', chunk.toString('utf8'));
    });

    this.proc.on('exit', (code, signal) => {
      const err = new Error(`Codex app-server exited (code=${code}, signal=${signal})`);
      for (const [id, entry] of this.pending.entries()) {
        clearTimeout(entry.timer);
        entry.reject(err);
        this.pending.delete(id);
      }
      this.proc = null;
      this.emit('exit', { code, signal });
    });

    this.proc.on('error', (err) => {
      for (const [id, entry] of this.pending.entries()) {
        clearTimeout(entry.timer);
        entry.reject(err);
        this.pending.delete(id);
      }
      this.proc = null;
      if (this.listenerCount('error') > 0) this.emit('error', err);
    });
  }

  private handleMessage(msg: Record<string, unknown>): void {
    const hasId = typeof msg.id === 'number';
    const hasMethod = typeof msg.method === 'string';

    if (hasId && !hasMethod) {
      const pending = this.pending.get(msg.id as number);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pending.delete(msg.id as number);

      if (msg.error && typeof msg.error === 'object') {
        const errObj = msg.error as { code?: number; message?: string };
        pending.reject(new Error(`RPC ${errObj.code ?? -32000}: ${errObj.message ?? 'Unknown RPC error'}`));
      } else {
        pending.resolve(msg.result);
      }
      return;
    }

    if (hasId && hasMethod) {
      // Server-to-client request
      const reqId = msg.id as number;
      const method = msg.method as string;
      const params = (msg.params as Record<string, unknown>) ?? {};
      if (this.serverRequestHandler) {
        this.serverRequestHandler(method, params)
          .then((result) => {
            this.writeLine({ jsonrpc: '2.0', id: reqId, result });
          })
          .catch((err: unknown) => {
            const message = err instanceof Error ? err.message : 'Server request failed';
            this.writeLine({
              jsonrpc: '2.0',
              id: reqId,
              error: { code: -32000, message },
            });
          });
      } else {
        this.writeLine({
          jsonrpc: '2.0',
          id: reqId,
          error: { code: -32601, message: `Unhandled server request: ${method}` },
        });
      }
      return;
    }

    if (!hasId && hasMethod) {
      this.emit('notification', {
        method: msg.method as string,
        params: (msg.params as Record<string, unknown>) ?? {},
      });
    }
  }

  private writeLine(payload: unknown): void {
    if (!this.proc || !this.proc.stdin.writable) {
      throw new Error('Codex app-server transport is not connected.');
    }
    this.proc.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  async request<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> {
    if (!this.proc) this.start();
    const id = this.nextId++;

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Codex app-server request timed out after ${this.requestTimeoutMs}ms (${method})`));
      }, this.requestTimeoutMs);

      this.pending.set(id, {
        resolve: (val) => resolve(val as T),
        reject,
        timer,
      });

      try {
        this.writeLine({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  notify(method: string, params?: Record<string, unknown>): void {
    if (!this.proc) this.start();
    this.writeLine({ jsonrpc: '2.0', method, params });
  }

  async close(): Promise<void> {
    if (!this.proc) return;
    const child = this.proc;
    this.proc = null;
    child.kill('SIGTERM');
    await new Promise<void>((resolve) => {
      const forceTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
        resolve();
      }, 2000);
      child.once('exit', () => {
        clearTimeout(forceTimer);
        resolve();
      });
    });
  }
}
