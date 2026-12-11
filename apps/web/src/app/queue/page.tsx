"use client";

import { useQuery } from "@tanstack/react-query";
import { DashboardShell } from "@/components/dashboard-shell";
import { StatusBadge } from "@/components/status-badge";
import { apiFetch } from "@/lib/api";

export default function QueuePage() {
  const { data, isLoading } = useQuery({
    queryKey: ["jobs"],
    queryFn: () =>
      apiFetch<{
        jobs: Array<{
          id: string;
          queueName: string;
          status: string;
          attempts: number;
          lastError: string | null;
          createdAt: string;
          account: { label: string };
        }>;
      }>("/api/v1/jobs"),
    refetchInterval: (query) =>
      query.state.data?.jobs.some((job) =>
        ["ACTIVE", "QUEUED"].includes(job.status),
      )
        ? 5000
        : false,
    refetchIntervalInBackground: false,
  });

  const jobs = data?.jobs ?? [];

  return (
    <DashboardShell>
      <div className="space-y-6">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">
            Request Queue
          </h1>
          <p className="text-sm text-[var(--muted-fg)]">
            Recent execution status. New requests run directly with bounded
            concurrency.
          </p>
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="border-b border-[var(--border)] text-xs text-[var(--muted-fg)]">
              <tr>
                <th className="px-4 py-3 font-medium">Job ID</th>
                <th className="px-4 py-3 font-medium">Account</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium">Attempts</th>
                <th className="px-4 py-3 font-medium">Last Error</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {isLoading ? (
                <tr>
                  <td
                    colSpan={5}
                    className="px-4 py-8 text-center text-[var(--muted-fg)]"
                  >
                    Loading queue...
                  </td>
                </tr>
              ) : jobs.length === 0 ? (
                <tr>
                  <td
                    colSpan={5}
                    className="px-4 py-8 text-center text-[var(--muted-fg)]"
                  >
                    Queue is empty.
                  </td>
                </tr>
              ) : (
                jobs.map((j) => (
                  <tr key={j.id}>
                    <td className="px-4 py-3 font-mono text-xs">
                      {j.id.slice(0, 8)}...
                    </td>
                    <td className="px-4 py-3">{j.account.label}</td>
                    <td className="px-4 py-3">
                      <StatusBadge status={j.status} />
                    </td>
                    <td className="px-4 py-3">{j.attempts}</td>
                    <td className="px-4 py-3 text-xs text-red-400">
                      {j.lastError ?? "—"}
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
