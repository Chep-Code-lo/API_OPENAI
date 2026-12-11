'use client';

import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, KeyRound, ShieldAlert } from 'lucide-react';
import { DashboardShell } from '@/components/dashboard-shell';
import { apiFetch } from '@/lib/api';

interface SettingsResponse {
  settings: {
    environment: string;
    codexMode: string;
    liveSiwcEnabled: boolean;
    maxConcurrentPerUser: number;
    requestTimeoutMs: number;
    logRetentionDays: number;
    siwc?: {
      enabled: boolean;
      clientId: string;
      redirectUri: string;
      scopes: string;
      authorizeUrl: string;
      isConfigured: boolean;
    };
  };
}

export default function SettingsPage() {
  const queryClient = useQueryClient();

  const { data: settingsData } = useQuery({
    queryKey: ['settings'],
    queryFn: () => apiFetch<SettingsResponse>('/api/v1/settings'),
  });

  const { data: sessionsData } = useQuery({
    queryKey: ['auth-sessions'],
    queryFn: () =>
      apiFetch<{
        sessions: Array<{ id: string; ipAddress: string | null; userAgent: string | null; createdAt: string }>;
        currentSessionId?: string;
      }>('/api/v1/auth/sessions'),
  });

  const [siwcEnabled, setSiwcEnabled] = useState(false);
  const [siwcClientId, setSiwcClientId] = useState('');
  const [siwcRedirectUri, setSiwcRedirectUri] = useState('http://localhost:4000/api/v1/accounts/oauth/callback');
  const [siwcScopes, setSiwcScopes] = useState(
    'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct',
  );
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    const siwc = settingsData?.settings.siwc;
    if (siwc) {
      setSiwcEnabled(siwc.enabled);
      setSiwcClientId(siwc.clientId);
      setSiwcRedirectUri(siwc.redirectUri);
      setSiwcScopes(siwc.scopes);
    }
  }, [settingsData]);

  const saveSiwcMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/v1/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          siwc: {
            enabled: siwcEnabled,
            clientId: siwcClientId,
            redirectUri: siwcRedirectUri,
            scopes: siwcScopes,
          },
        }),
      }),
    onSuccess: () => {
      setSaveError(null);
      setSaveMessage('Sign in with ChatGPT OAuth settings saved.');
      queryClient.invalidateQueries({ queryKey: ['settings'] });
      queryClient.invalidateQueries({ queryKey: ['accounts'] });
    },
    onError: (err) => {
      setSaveMessage(null);
      setSaveError(err instanceof Error ? err.message : 'Failed to save SIWC OAuth settings.');
    },
  });

  const revokeMutation = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/auth/sessions/${id}`, { method: 'DELETE' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['auth-sessions'] }),
  });

  const s = settingsData?.settings;

  return (
    <DashboardShell>
      <div className="space-y-6">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Gateway Settings</h1>
          <p className="text-sm text-[var(--muted-fg)]">
            Configure Sign in with ChatGPT OAuth, runtime parameters, and active application sessions.
          </p>
        </div>

        {/* Sign in with ChatGPT OAuth Setup */}
        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-indigo-500" />
              <h2 className="text-sm font-semibold">Sign in with ChatGPT (SIWC OAuth) Setup</h2>
            </div>
            <span
              className={`rounded-md border px-2 py-0.5 text-xs font-medium ${
                s?.liveSiwcEnabled
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-500'
                  : 'border-amber-500/30 bg-amber-500/10 text-amber-500'
              }`}
            >
              {s?.liveSiwcEnabled ? 'CONFIGURED' : 'NOT CONFIGURED'}
            </span>
          </div>

          <p className="text-xs text-[var(--muted-fg)]">
            Configure your OpenAI OAuth application credentials here after signing into the admin console. No server
            restart required.
          </p>

          {saveMessage && (
            <div className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-500 flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>{saveMessage}</span>
            </div>
          )}

          {saveError && (
            <div className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-500 flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 shrink-0" />
              <span>{saveError}</span>
            </div>
          )}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              saveSiwcMutation.mutate();
            }}
            className="space-y-4"
          >
            <label className="flex items-center gap-2.5 text-sm cursor-pointer">
              <input
                type="checkbox"
                checked={siwcEnabled}
                onChange={(e) => setSiwcEnabled(e.target.checked)}
                className="h-4 w-4 rounded border-[var(--border)] accent-indigo-600"
              />
              <span>Enable Live Sign in with ChatGPT OAuth</span>
            </label>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="text-xs font-medium">SIWC Client ID</label>
                <input
                  type="text"
                  value={siwcClientId}
                  onChange={(e) => setSiwcClientId(e.target.value)}
                  placeholder="oaiapp_..."
                  className="w-full rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm font-mono outline-none focus:border-indigo-500"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium">OAuth Redirect URI</label>
                <input
                  type="url"
                  required
                  value={siwcRedirectUri}
                  onChange={(e) => setSiwcRedirectUri(e.target.value)}
                  className="w-full rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm font-mono outline-none focus:border-indigo-500"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium">OAuth Scopes</label>
              <input
                type="text"
                required
                value={siwcScopes}
                onChange={(e) => setSiwcScopes(e.target.value)}
                className="w-full rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-xs font-mono outline-none focus:border-indigo-500"
              />
            </div>

            <button
              type="submit"
              disabled={saveSiwcMutation.isPending}
              className="rounded-md bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-4 py-2 text-sm font-medium text-white transition-colors"
            >
              {saveSiwcMutation.isPending ? 'Saving...' : 'Save OAuth Settings'}
            </button>
          </form>
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-5 space-y-3 text-sm">
          <h2 className="font-semibold">Runtime Configuration</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div className="rounded border border-[var(--border)] p-3">
              <div className="text-[var(--muted-fg)]">Environment</div>
              <div className="font-mono mt-1">{s?.environment ?? '—'}</div>
            </div>
            <div className="rounded border border-[var(--border)] p-3">
              <div className="text-[var(--muted-fg)]">Codex Adapter Mode</div>
              <div className="font-mono mt-1">{s?.codexMode ?? '—'}</div>
            </div>
            <div className="rounded border border-[var(--border)] p-3">
              <div className="text-[var(--muted-fg)]">Live SIWC OAuth</div>
              <div className="font-mono mt-1">{s?.liveSiwcEnabled ? 'ENABLED' : 'DISABLED'}</div>
            </div>
            <div className="rounded border border-[var(--border)] p-3">
              <div className="text-[var(--muted-fg)]">Max Concurrent / User</div>
              <div className="font-mono mt-1">{s?.maxConcurrentPerUser ?? '—'}</div>
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-x-auto">
          <div className="px-4 py-3 border-b border-[var(--border)] text-sm font-semibold">Active Sessions</div>
          <table className="w-full text-sm text-left">
            <thead className="border-b border-[var(--border)] text-xs text-[var(--muted-fg)]">
              <tr>
                <th className="px-4 py-2.5 font-medium">IP Address</th>
                <th className="px-4 py-2.5 font-medium">User Agent</th>
                <th className="px-4 py-2.5 font-medium">Created</th>
                <th className="px-4 py-2.5 font-medium text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {(sessionsData?.sessions ?? []).map((sess) => (
                <tr key={sess.id}>
                  <td className="px-4 py-2.5 font-mono text-xs">{sess.ipAddress ?? 'unknown'}</td>
                  <td className="px-4 py-2.5 text-xs truncate max-w-xs">{sess.userAgent ?? 'unknown'}</td>
                  <td className="px-4 py-2.5 text-xs text-[var(--muted-fg)]">
                    {new Date(sess.createdAt).toLocaleString()}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    {sess.id === sessionsData?.currentSessionId ? (
                      <span className="text-xs text-indigo-400">Current</span>
                    ) : (
                      <button
                        onClick={() => revokeMutation.mutate(sess.id)}
                        className="text-xs text-red-500 hover:underline"
                      >
                        Revoke
                      </button>
                    )}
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
