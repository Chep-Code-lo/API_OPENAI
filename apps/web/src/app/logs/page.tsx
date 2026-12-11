'use client';

import { useQuery } from '@tanstack/react-query';
import { DashboardShell } from '@/components/dashboard-shell';
import { apiFetch } from '@/lib/api';

export default function LogsPage() {
  const { data: reqData } = useQuery({
    queryKey: ['request-logs'],
    queryFn: () =>
      apiFetch<{
        requests: Array<{
          id: string;
          requestId: string;
          method: string;
          path: string;
          statusCode: number;
          durationMs: number;
          createdAt: string;
        }>;
      }>('/api/v1/requests'),
  });

  const { data: auditData } = useQuery({
    queryKey: ['audit-logs'],
    queryFn: () =>
      apiFetch<{
        logs: Array<{
          id: string;
          action: string;
          targetType: string;
          targetId: string | null;
          createdAt: string;
        }>;
      }>('/api/v1/logs'),
  });

  return (
    <DashboardShell>
      <div className="space-y-6">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Request & Audit Logs</h1>
          <p className="text-sm text-[var(--muted-fg)]">
            Redacted API telemetry and security audit trail. Credentials and tokens are never logged.
          </p>
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-x-auto">
          <div className="px-4 py-3 border-b border-[var(--border)] text-sm font-semibold">Recent API Requests</div>
          <table className="w-full text-sm text-left">
            <thead className="border-b border-[var(--border)] text-xs text-[var(--muted-fg)]">
              <tr>
                <th className="px-4 py-2.5 font-medium">Method</th>
                <th className="px-4 py-2.5 font-medium">Path</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
                <th className="px-4 py-2.5 font-medium">Duration</th>
                <th className="px-4 py-2.5 font-medium">Time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {(reqData?.requests ?? []).map((r) => (
                <tr key={r.id}>
                  <td className="px-4 py-2 font-mono text-xs">{r.method}</td>
                  <td className="px-4 py-2 font-mono text-xs">{r.path}</td>
                  <td className="px-4 py-2 font-mono text-xs">{r.statusCode}</td>
                  <td className="px-4 py-2 text-xs">{r.durationMs} ms</td>
                  <td className="px-4 py-2 text-xs text-[var(--muted-fg)]">
                    {new Date(r.createdAt).toLocaleString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-x-auto">
          <div className="px-4 py-3 border-b border-[var(--border)] text-sm font-semibold">Security Audit Events</div>
          <table className="w-full text-sm text-left">
            <thead className="border-b border-[var(--border)] text-xs text-[var(--muted-fg)]">
              <tr>
                <th className="px-4 py-2.5 font-medium">Action</th>
                <th className="px-4 py-2.5 font-medium">Target</th>
                <th className="px-4 py-2.5 font-medium">Time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {(auditData?.logs ?? []).map((l) => (
                <tr key={l.id}>
                  <td className="px-4 py-2 font-mono text-xs">{l.action}</td>
                  <td className="px-4 py-2 text-xs text-[var(--muted-fg)]">
                    {l.targetType} {l.targetId ? `(${l.targetId.slice(0, 8)}...)` : ''}
                  </td>
                  <td className="px-4 py-2 text-xs text-[var(--muted-fg)]">
                    {new Date(l.createdAt).toLocaleString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </DashboardShell>
  );
}
