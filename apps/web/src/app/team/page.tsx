'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DashboardShell } from '@/components/dashboard-shell';
import { apiFetch } from '@/lib/api';

export default function TeamPage() {
  const queryClient = useQueryClient();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'ADMIN' | 'MEMBER' | 'VIEWER'>('MEMBER');
  const [error, setError] = useState<string | null>(null);

  const { data } = useQuery({
    queryKey: ['team'],
    queryFn: () =>
      apiFetch<{
        team: {
          id: string;
          name: string;
          members: Array<{ id: string; role: string; user: { id: string; name: string; email: string } }>;
          invitations: Array<{ id: string; email: string; role: string; expiresAt: string }>;
        } | null;
      }>('/api/v1/team'),
  });

  const inviteMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/v1/team/invitations', {
        method: 'POST',
        body: JSON.stringify({ email, role }),
      }),
    onSuccess: () => {
      setEmail('');
      setError(null);
      queryClient.invalidateQueries({ queryKey: ['team'] });
    },
    onError: (err) => setError(err instanceof Error ? err.message : 'Invitation failed.'),
  });

  const team = data?.team;

  return (
    <DashboardShell>
      <div className="space-y-6">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Team & Access Control</h1>
          <p className="text-sm text-[var(--muted-fg)]">
            Manage workspace members and role-based permissions (OWNER, ADMIN, MEMBER, VIEWER).
          </p>
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-5 space-y-4">
          <h2 className="text-sm font-semibold">Invite Team Member</h2>
          {error && <div className="text-xs text-red-500">{error}</div>}
          <div className="flex flex-col sm:flex-row gap-3">
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="colleague@company.com"
              className="flex-1 rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm"
            />
            <select
              value={role}
              onChange={(e) => setRole(e.target.value as 'ADMIN' | 'MEMBER' | 'VIEWER')}
              className="rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm"
            >
              <option value="ADMIN">ADMIN</option>
              <option value="MEMBER">MEMBER</option>
              <option value="VIEWER">VIEWER</option>
            </select>
            <button
              onClick={() => inviteMutation.mutate()}
              disabled={!email.trim() || inviteMutation.isPending}
              className="rounded-md bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-4 py-2 text-sm font-medium text-white"
            >
              Send Invite
            </button>
          </div>
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-x-auto">
          <div className="px-4 py-3 border-b border-[var(--border)] text-sm font-semibold">
            Members ({team?.members.length ?? 0})
          </div>
          <table className="w-full text-sm text-left">
            <thead className="border-b border-[var(--border)] text-xs text-[var(--muted-fg)]">
              <tr>
                <th className="px-4 py-2.5 font-medium">Name</th>
                <th className="px-4 py-2.5 font-medium">Email</th>
                <th className="px-4 py-2.5 font-medium">Role</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {(team?.members ?? []).map((m) => (
                <tr key={m.id}>
                  <td className="px-4 py-2.5 font-medium">{m.user.name}</td>
                  <td className="px-4 py-2.5 text-[var(--muted-fg)]">{m.user.email}</td>
                  <td className="px-4 py-2.5 font-mono text-xs">{m.role}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </DashboardShell>
  );
}
