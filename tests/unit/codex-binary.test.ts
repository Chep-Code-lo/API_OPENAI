import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { resolveCodexBinary } from '../../packages/config/src/codex-binary.js';
describe('Gateway Codex binary selection', () => {
  it('resolves the official pinned binary and can launch it without a shell wrapper', () => {
    const binary = resolveCodexBinary('bundled');
    expect(existsSync(binary)).toBe(true);
    expect(execFileSync(binary, ['--version'], { encoding: 'utf8' }).trim()).toBe('codex-cli 0.166.0');
  });
  it('preserves explicit binaries and existing PATH configurations', () => {
    expect(resolveCodexBinary('codex')).toBe('codex');
    expect(resolveCodexBinary('C:/custom/codex.exe')).toBe('C:/custom/codex.exe');
  });
});
