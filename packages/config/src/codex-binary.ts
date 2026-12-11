import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { existsSync } from "node:fs";

// Resolve the official, repository-pinned CLI without changing the user's global install.
export function resolveCodexBinary(
  configured: string,
  from = import.meta.url,
): string {
  if (configured !== "bundled") return configured;
  const targets: Record<string, string> = {
    "win32-x64": "x86_64-pc-windows-msvc",
    "win32-arm64": "aarch64-pc-windows-msvc",
    "linux-x64": "x86_64-unknown-linux-musl",
    "linux-arm64": "aarch64-unknown-linux-musl",
    "darwin-x64": "x86_64-apple-darwin",
    "darwin-arm64": "aarch64-apple-darwin",
  };
  const platform = `${process.platform}-${process.arch}`;
  const target = targets[platform];
  if (!target)
    throw new Error(
      `Bundled Codex is not available for ${platform}; configure CODEX_BIN_PATH explicitly.`,
    );
  const require = createRequire(from);
  const packageRequire = createRequire(
    require.resolve("@openai/codex/package.json"),
  );
  const platformRoot = dirname(
    packageRequire.resolve(`@openai/codex-${platform}/package.json`),
  );
  const binary = join(
    platformRoot,
    "vendor",
    target,
    "bin",
    process.platform === "win32" ? "codex.exe" : "codex",
  );
  if (!existsSync(binary))
    throw new Error(
      "Bundled Codex binary is missing. Run pnpm install with optional dependencies enabled.",
    );
  return binary;
}
