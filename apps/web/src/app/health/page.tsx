'use client';

import { useQuery } from '@tanstack/react-query';
import { DashboardShell } from '@/components/dashboard-shell';
import { StatusBadge } from '@/components/status-badge';
import { apiFetch } from '@/lib/api';

export default function HealthPage() {
  const { data, refetch } = useQuery({
    queryKey: ['ready'],
    queryFn: () =>
      apiFetch<{
        status: string;
        timestamp: string;
        checks: { database: string; redis: string; codexAdapterMode: string; codexCircuitBreaker: string };
      }>('/ready'),
    refetchInterval: 10_000,
  });

  return (
    <DashboardShell>
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-xl font-semibold tracking-tight">System Health</h1>
            <p className="text-sm text-[var(--muted-fg)]">Live readiness probes for core infrastructure.</p>
          </div>
          <button
            onClick={() => refetch()}
            className="rounded-md border border-[var(--border)] px-3 py-1.5 text-xs hover:bg-[var(--muted)]"
          >
            Refresh
          </button>
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-5 space-y-3 text-sm">
          <div className="flex justify-between py-2 border-b border-[var(--border)]">
            <span>Overall Gateway Status</span>
            <StatusBadge status={data?.status === 'ready' ? 'AVAILABLE' : 'ERROR'} />
          </div>
          <div className="flex justify-between py-2 border-b border-[var(--border)]">
            <span>PostgreSQL Database</span>
            <StatusBadge status={data?.checks.database === 'up' ? 'AVAILABLE' : 'ERROR'} />
          </div>
          <div className="flex justify-between py-2 border-b border-[var(--border)]">
            <span>Redis Queue Broker</span>
            <StatusBadge status={data?.checks.redis === 'up' ? 'AVAILABLE' : 'ERROR'} />
          </div>
          <div className="flex justify-between py-2 border-b border-[var(--border)]">
            <span>Codex Adapter Mode</span>
            <span className="font-mono text-xs">{data?.checks.codexAdapterMode ?? '—'}</span>
          </div>
          <div className="flex justify-between py-2">
            <span>Codex Circuit Breaker</span>
            <span className="font-mono text-xs">{data?.checks.codexCircuitBreaker ?? '—'}</span>
          </div>
        </div>
      </div>
    </DashboardShell>
  );
}
