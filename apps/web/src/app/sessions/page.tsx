'use client';

import { useQuery } from '@tanstack/react-query';
import { DashboardShell } from '@/components/dashboard-shell';
import { StatusBadge } from '@/components/status-badge';
import { apiFetch } from '@/lib/api';

export default function SessionsPage() {
  const { data, isLoading } = useQuery({
    queryKey: ['threads'],
    queryFn: () =>
      apiFetch<{
        threads: Array<{
          id: string;
          title: string;
          workspacePath: string;
          defaultModelId: string | null;
          updatedAt: string;
          account: { label: string; status: string };
          _count: { turns: number };
        }>;
      }>('/api/v1/threads'),
  });

  const threads = data?.threads ?? [];

  return (
    <DashboardShell>
      <div className="space-y-6">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Codex Sessions</h1>
          <p className="text-sm text-[var(--muted-fg)]">Persistent Codex App Server threads and isolated workspaces.</p>
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="border-b border-[var(--border)] text-xs text-[var(--muted-fg)]">
              <tr>
                <th className="px-4 py-3 font-medium">Title</th>
                <th className="px-4 py-3 font-medium">Account</th>
                <th className="px-4 py-3 font-medium">Model</th>
                <th className="px-4 py-3 font-medium">Turns</th>
                <th className="px-4 py-3 font-medium">Workspace</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {isLoading ? (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-[var(--muted-fg)]">
                    Loading sessions...
                  </td>
                </tr>
              ) : threads.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-[var(--muted-fg)]">
                    No Codex sessions created yet.
                  </td>
                </tr>
              ) : (
                threads.map((t) => (
                  <tr key={t.id}>
                    <td className="px-4 py-3 font-medium">{t.title}</td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <span>{t.account.label}</span>
                        <StatusBadge status={t.account.status} />
                      </div>
                    </td>
                    <td className="px-4 py-3 font-mono text-xs">{t.defaultModelId ?? 'default'}</td>
                    <td className="px-4 py-3">{t._count.turns}</td>
                    <td className="px-4 py-3 font-mono text-xs text-[var(--muted-fg)]">{t.workspacePath}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </DashboardShell>
  );
}
