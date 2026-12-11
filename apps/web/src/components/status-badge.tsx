'use client';

import { cn } from '@nexus/ui';

const STATUS_STYLES: Record<string, string> = {
  AVAILABLE: 'bg-emerald-500/10 text-emerald-500 border-emerald-500/20',
  CONNECTED: 'bg-indigo-500/10 text-indigo-400 border-indigo-500/20',
  COMPLETED: 'bg-emerald-500/10 text-emerald-500 border-emerald-500/20',
  RATE_LIMITED: 'bg-amber-500/10 text-amber-500 border-amber-500/20',
  PAUSED_RATE_LIMIT: 'bg-amber-500/10 text-amber-500 border-amber-500/20',
  REAUTH_REQUIRED: 'bg-orange-500/10 text-orange-500 border-orange-500/20',
  ERROR: 'bg-red-500/10 text-red-500 border-red-500/20',
  FAILED: 'bg-red-500/10 text-red-500 border-red-500/20',
  DISCONNECTED: 'bg-zinc-500/10 text-zinc-400 border-zinc-500/20',
  DISABLED: 'bg-zinc-500/10 text-zinc-400 border-zinc-500/20',
  CANCELLED: 'bg-zinc-500/10 text-zinc-400 border-zinc-500/20',
  INTERRUPTED: 'bg-zinc-500/10 text-zinc-400 border-zinc-500/20',
  STREAMING: 'bg-indigo-500/10 text-indigo-400 border-indigo-500/20',
  QUEUED: 'bg-blue-500/10 text-blue-400 border-blue-500/20',
  ACTIVE: 'bg-indigo-500/10 text-indigo-400 border-indigo-500/20',
  UNKNOWN: 'bg-zinc-500/10 text-zinc-400 border-zinc-500/20',
};

export function StatusBadge({ status }: { status: string }) {
  const style = STATUS_STYLES[status] ?? STATUS_STYLES.UNKNOWN;
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium tracking-tight',
        style,
      )}
    >
      {status}
    </span>
  );
}
