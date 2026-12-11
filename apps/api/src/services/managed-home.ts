import { relative, resolve } from 'node:path';

export function managedCodexHome(workspaceRoot: string, connectionId: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(connectionId)) throw new Error('Invalid managed connection id.');
  const parent = resolve(workspaceRoot, '.codex-accounts');
  const target = resolve(parent, connectionId);
  if (relative(parent, target) !== connectionId) throw new Error('Managed credential path escaped its account directory.');
  return target;
}
