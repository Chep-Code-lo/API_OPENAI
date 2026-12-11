'use client';

import { useQuery } from '@tanstack/react-query';
import { DashboardShell } from '@/components/dashboard-shell';
import { apiFetch } from '@/lib/api';

export default function AnalyticsPage() {
  const { data } = useQuery({
    queryKey: ['usage'],
    queryFn: () =>
      apiFetch<{
        tokens: { inputTokens: number | null; outputTokens: number | null; totalTokens: number | null; cachedInputTokens: number | null; reasoningTokens: number | null; measuredRequests: number; note: string };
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

        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          {([['Input', data?.tokens?.inputTokens], ['Output', data?.tokens?.outputTokens], ['Total', data?.tokens?.totalTokens], ['Cached input', data?.tokens?.cachedInputTokens], ['Reasoning', data?.tokens?.reasoningTokens]] as const).map(([label, value]) => <div key={label} className="rounded border border-[var(--border)] p-4"><div className="text-xs text-[var(--muted-fg)]">{label}</div><div className="text-lg font-semibold">{value == null ? 'UNAVAILABLE' : value.toLocaleString()}</div></div>)}
        </div>
        <p className="text-xs text-[var(--muted-fg)]">{data?.tokens?.measuredRequests ?? 0} requests with provider-reported usage. Cached tokens are included in input; reasoning tokens are included in output. Missing values are not estimated. Historical requests cannot be backfilled.</p>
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
