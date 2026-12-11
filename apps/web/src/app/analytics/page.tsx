'use client';

import { useQuery } from '@tanstack/react-query';
import { DashboardShell } from '@/components/dashboard-shell';
import { apiFetch } from '@/lib/api';

export default function AnalyticsPage() {
  const { data } = useQuery({
    queryKey: ['usage'],
    queryFn: () =>
      apiFetch<{
        summary: {
          totalTurns: number;
          completedTurns: number;
          failedTurns: number;
          averageLatencyMs: number;
        };
        snapshots: Array<{
          id: string;
          requestsCount: number;
          quotaPercentUsed: number | null;
          providerStatusNote: string | null;
          capturedAt: string;
          account: { label: string; subscriptionPlan: string };
        }>;
      }>('/api/v1/usage'),
  });

  const snapshots = data?.snapshots ?? [];

  return (
    <DashboardShell>
      <div className="space-y-6">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Usage Analytics</h1>
          <p className="text-sm text-[var(--muted-fg)]">
            Official usage snapshots. Where OpenAI preview endpoints do not expose exact percentages, status is
            reported as UNAVAILABLE.
          </p>
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="border-b border-[var(--border)] text-xs text-[var(--muted-fg)]">
              <tr>
                <th className="px-4 py-3 font-medium">Account</th>
                <th className="px-4 py-3 font-medium">Plan</th>
                <th className="px-4 py-3 font-medium">Quota Used</th>
                <th className="px-4 py-3 font-medium">Provider Note</th>
                <th className="px-4 py-3 font-medium">Captured</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {snapshots.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-[var(--muted-fg)]">
                    No usage snapshots recorded yet.
                  </td>
                </tr>
              ) : (
                snapshots.map((s) => (
                  <tr key={s.id}>
                    <td className="px-4 py-3 font-medium">{s.account.label}</td>
                    <td className="px-4 py-3 font-mono text-xs">{s.account.subscriptionPlan}</td>
                    <td className="px-4 py-3 font-mono text-xs">
                      {s.quotaPercentUsed !== null ? `${s.quotaPercentUsed}%` : 'UNAVAILABLE'}
                    </td>
                    <td className="px-4 py-3 text-xs text-[var(--muted-fg)]">{s.providerStatusNote ?? 'UNKNOWN'}</td>
                    <td className="px-4 py-3 text-xs text-[var(--muted-fg)]">
                      {new Date(s.capturedAt).toLocaleString()}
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
