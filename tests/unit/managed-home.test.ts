import { describe, expect, it } from 'vitest';
import { relative, resolve } from 'node:path';
import { managedCodexHome } from '../../apps/api/src/services/managed-home.js';

describe('Managed credential path containment', () => {
  it('accepts only a connection UUID inside the configured credential parent', () => {
    const id = '00000000-0000-4000-8000-000000000001';
    const target = managedCodexHome('./workspaces', id);
    expect(relative(resolve('./workspaces/.codex-accounts'), target)).toBe(id);
    for (const value of ['../..', '../../.env', 'C:\\Windows', '', '.', id + '/..']) expect(() => managedCodexHome('./workspaces', value)).toThrow();
  });
});
