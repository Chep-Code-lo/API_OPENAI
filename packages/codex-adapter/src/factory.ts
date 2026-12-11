import type { AppConfig } from "@nexus/config";
import { AppServerCodexAdapter } from "./app-server-adapter.js";
import { MockCodexAdapter } from "./mock-adapter.js";
import type { CodexAdapter } from "./types.js";

export function createCodexAdapter(config: AppConfig): CodexAdapter {
  if (config.NODE_ENV === "production" || config.CODEX_MODE === "app-server") {
    return new AppServerCodexAdapter(
      config.CODEX_BIN_PATH,
      config.CODEX_REQUEST_TIMEOUT_MS,
      config,
    );
  }
  return new MockCodexAdapter();
}
