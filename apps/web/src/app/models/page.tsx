'use client';

import { useQuery } from '@tanstack/react-query';
import { DashboardShell } from '@/components/dashboard-shell';
import { StatusBadge } from '@/components/status-badge';
import { apiFetch } from '@/lib/api';

export default function ModelsPage() {
  const { data, isLoading } = useQuery({
    queryKey: ['models'],
    queryFn: () =>
      apiFetch<{
        models: Array<{
          id: string;
          modelId: string;
          displayName: string;
          discoveredAt: string;
          account: { label: string; subscriptionPlan: string; status: string };
        }>;
      }>('/api/v1/models'),
  });

  const models = data?.models ?? [];

  return (
    <DashboardShell>
      <div className="space-y-6">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Available Models</h1>
          <p className="text-sm text-[var(--muted-fg)]">
            Models dynamically discovered via Codex App Server <code className="font-mono">model/list</code>.
          </p>
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="border-b border-[var(--border)] text-xs text-[var(--muted-fg)]">
              <tr>
                <th className="px-4 py-3 font-medium">Model ID</th>
                <th className="px-4 py-3 font-medium">Display Name</th>
                <th className="px-4 py-3 font-medium">Account</th>
                <th className="px-4 py-3 font-medium">Plan</th>
                <th className="px-4 py-3 font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {isLoading ? (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-[var(--muted-fg)]">
                    Loading models...
                  </td>
                </tr>
              ) : models.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-[var(--muted-fg)]">
                    No models discovered yet. Run Test Connection on an account.
                  </td>
                </tr>
              ) : (
                models.map((m) => (
                  <tr key={m.id}>
                    <td className="px-4 py-3 font-mono text-xs">{m.modelId}</td>
                    <td className="px-4 py-3">{m.displayName}</td>
                    <td className="px-4 py-3">{m.account.label}</td>
                    <td className="px-4 py-3 font-mono text-xs">{m.account.subscriptionPlan}</td>
                    <td className="px-4 py-3">
                      <StatusBadge status={m.account.status} />
                    </td>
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
