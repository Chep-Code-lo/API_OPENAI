"use client";

import { useQuery } from "@tanstack/react-query";
import dynamic from "next/dynamic";
const ExecutionChart = dynamic(() => import("@/components/execution-chart"), {
  ssr: false,
  loading: () => <div className="h-56" />,
});
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  KeyRound,
  Zap,
} from "lucide-react";
import { DashboardShell } from "@/components/dashboard-shell";
import { StatusBadge } from "@/components/status-badge";
import { apiFetch } from "@/lib/api";

interface AccountSummary {
  id: string;
  label: string;
  status: string;
  subscriptionPlan: string;
  lastSuccessAt: string | null;
}

export default function OverviewPage() {
  const { data: accountsData } = useQuery({
    queryKey: ["accounts"],
    queryFn: () =>
      apiFetch<{ accounts: AccountSummary[]; codexMode: string }>(
        "/api/v1/accounts",
      ),
  });

  const { data: usageData } = useQuery({
    queryKey: ["usage"],
    queryFn: () =>
      apiFetch<{
        summary: {
          totalTurns: number;
          completedTurns: number;
          failedTurns: number;
          averageLatencyMs: number;
        };
      }>("/api/v1/usage"),
  });

  const { data: jobsData } = useQuery({
    queryKey: ["jobs"],
    queryFn: () =>
      apiFetch<{
        jobs: Array<{ id: string; status: string; createdAt: string }>;
      }>("/api/v1/jobs"),
  });

  const { data: readyData } = useQuery({
    queryKey: ["ready"],
    queryFn: () =>
      apiFetch<{
        status: string;
        checks: {
          database: string;
          redis: string;
          codexAdapterMode: string;
          codexCircuitBreaker: string;
        };
      }>("/ready"),
  });

  const accounts = accountsData?.accounts ?? [];
  const connectedCount = accounts.filter(
    (a) => a.status === "CONNECTED" || a.status === "AVAILABLE",
  ).length;
  const availableCount = accounts.filter(
    (a) => a.status === "AVAILABLE",
  ).length;
  const rateLimitedCount = accounts.filter(
    (a) => a.status === "RATE_LIMITED",
  ).length;

  const jobs = jobsData?.jobs ?? [];
  const activeCount = jobs.filter(
    (j) => j.status === "ACTIVE" || j.status === "QUEUED",
  ).length;

  const summary = usageData?.summary ?? {
    totalTurns: 0,
    completedTurns: 0,
    failedTurns: 0,
    averageLatencyMs: 0,
  };

  const chartData = [
    { name: "Completed", count: summary.completedTurns },
    { name: "Active/Queued", count: activeCount },
    { name: "Failed", count: summary.failedTurns },
  ];

  const stats = [
    { label: "Connected Accounts", value: connectedCount, icon: KeyRound },
    { label: "Available Accounts", value: availableCount, icon: CheckCircle2 },
    { label: "Rate-Limited", value: rateLimitedCount, icon: AlertTriangle },
    { label: "Active Requests", value: activeCount, icon: Zap },
    {
      label: "Completed Requests",
      value: summary.completedTurns,
      icon: Activity,
    },
    {
      label: "Avg Latency",
      value: `${summary.averageLatencyMs} ms`,
      icon: Clock,
    },
  ];

  return (
    <DashboardShell>
      <div className="space-y-6">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">
            Gateway Overview
          </h1>
          <p className="text-sm text-[var(--muted-fg)]">
            Real-time operational telemetry for authorized ChatGPT accounts and
            Codex App Server sessions.
          </p>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-3 gap-4">
          {stats.map((s) => {
            const Icon = s.icon;
            return (
              <div
                key={s.label}
                className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-4 flex items-center justify-between"
              >
                <div>
                  <div className="text-xs text-[var(--muted-fg)]">
                    {s.label}
                  </div>
                  <div className="text-2xl font-semibold mt-1">{s.value}</div>
                </div>
                <Icon className="h-5 w-5 text-indigo-500" />
              </div>
            );
          })}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-5 space-y-4">
            <h2 className="text-sm font-semibold">
              Request Execution Breakdown
            </h2>
            <ExecutionChart data={chartData} />
          </div>

          <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-5 space-y-4">
            <h2 className="text-sm font-semibold">System Health</h2>
            <div className="space-y-2.5 text-sm">
              <div className="flex items-center justify-between py-1.5 border-b border-[var(--border)]">
                <span className="text-[var(--muted-fg)]">
                  Database (PostgreSQL)
                </span>
                <StatusBadge
                  status={
                    readyData?.checks.database === "up" ? "AVAILABLE" : "ERROR"
                  }
                />
              </div>
              <div className="flex items-center justify-between py-1.5 border-b border-[var(--border)]">
                <span className="text-[var(--muted-fg)]">
                  Queue Broker (Redis)
                </span>
                <StatusBadge
                  status={
                    readyData?.checks.redis === "up" ? "AVAILABLE" : "ERROR"
                  }
                />
              </div>
              <div className="flex items-center justify-between py-1.5 border-b border-[var(--border)]">
                <span className="text-[var(--muted-fg)]">
                  Codex Adapter Mode
                </span>
                <span className="font-mono text-xs">
                  {readyData?.checks.codexAdapterMode ?? "unknown"}
                </span>
              </div>
              <div className="flex items-center justify-between py-1.5">
                <span className="text-[var(--muted-fg)]">Circuit Breaker</span>
                <span className="font-mono text-xs">
                  {readyData?.checks.codexCircuitBreaker ?? "unknown"}
                </span>
              </div>
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-5 space-y-4">
          <h2 className="text-sm font-semibold">Account Health Overview</h2>
          {accounts.length === 0 ? (
            <p className="text-sm text-[var(--muted-fg)]">
              No ChatGPT accounts connected yet. Go to Accounts to authorize
              your first account.
            </p>
          ) : (
            <div className="divide-y divide-[var(--border)]">
              {accounts.map((acc) => (
                <div
                  key={acc.id}
                  className="py-3 flex items-center justify-between text-sm"
                >
                  <div>
                    <div className="font-medium">{acc.label}</div>
                    <div className="text-xs text-[var(--muted-fg)]">
                      Plan: {acc.subscriptionPlan}
                    </div>
                  </div>
                  <StatusBadge status={acc.status} />
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </DashboardShell>
  );
}
