'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { DashboardShell } from '@/components/dashboard-shell';
import { StatusBadge } from '@/components/status-badge';
import { apiFetch } from '@/lib/api';

export default function SessionsPage() {
  const { data, isLoading } = useQuery({
    queryKey: ['threads'],
    queryFn: () =>
      apiFetch<{
        threads: Array<{
          id: string;
          title: string;
          workspacePath: string;
          defaultModelId: string | null;
          updatedAt: string;
          account: { label: string; status: string };
          _count: { turns: number };
        }>;
      }>('/api/v1/threads'),
  });

  const [offset,setOffset]=useState(0);
  const [selected,setSelected]=useState('');
  const checkpoints=useQuery({queryKey:['recovery',offset],queryFn:()=>apiFetch<{items:Array<{id:string;session:string;version:number;accountId:string|null;model:string|null;routing:string;transport:string|null;status:string;createdAt:string}>}>('/api/v1/recovery/checkpoints?offset='+offset)});
  const context=useQuery({queryKey:['recovery-context',selected],enabled:!!selected,queryFn:()=>apiFetch<{notice:string;history:Array<{version:number;fragments:Array<{kind:string;text:string}>;tools:Record<string,string>;retries:number;contentAvailable:boolean;errorCode?:string;diagnostics?:{provider:string;affinity:string;transport:string;history?:string;firstTextDeltaMs?:number;upstreamCode?:string}}>}>('/api/v1/recovery/checkpoints/'+selected+'/context')});
  const threads = data?.threads ?? [];

  return (
    <DashboardShell>
      <div className="space-y-6">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Codex Sessions</h1>
          <p className="text-sm text-[var(--muted-fg)]">Persistent Codex App Server threads and isolated workspaces.</p>
        </div>

        <section className="space-y-3 rounded-xl border border-[var(--border)] bg-[var(--card)] p-4">
          <h2 className="font-semibold">Recovery checkpoints</h2>
          {checkpoints.isError && <p>Unable to load checkpoints.</p>}
          {checkpoints.data?.items.length===0 && <p>No retained checkpoints.</p>}
          {checkpoints.data?.items.map(row=><button key={row.id} className="block w-full rounded border border-[var(--border)] p-3 text-left text-sm" onClick={()=>setSelected(row.id)}>
            <strong>{row.status.replaceAll('_',' ')}</strong> · {row.model ?? 'Model unknown'} · {new Date(row.createdAt).toLocaleString()}
            <small className="block break-all">Session {row.session.slice(0,12)} · v{row.version} · {row.routing} · {row.transport ?? 'Before dispatch'} · Account {row.accountId ?? 'unverified'}</small>
          </button>)}
          <div className="flex gap-4"><button disabled={!offset} onClick={()=>setOffset(offset-25)}>Previous</button><button disabled={checkpoints.data?.items.length!==25} onClick={()=>setOffset(offset+25)}>Next</button></div>
          {context.isError && <p>Checkpoint unavailable.</p>}
          {context.data && <div><p>{context.data.notice}</p>{context.data.history.map(v=><div className="mt-3" key={v.version}>
            <small>v{v.version} · {v.retries} recovery attempts</small>
            {v.diagnostics && <p className="text-xs">Provider {v.diagnostics.provider} · {v.diagnostics.transport.toUpperCase()} · {v.diagnostics.affinity}
              {v.diagnostics.history && <> · history {v.diagnostics.history}</>}
              {v.diagnostics.firstTextDeltaMs != null && <> · first text {v.diagnostics.firstTextDeltaMs} ms</>}
              {v.diagnostics.upstreamCode && <> · {v.diagnostics.upstreamCode}</>}</p>}
            {v.errorCode && <p className="text-xs">{v.errorCode}</p>}
            {!v.contentAvailable && <p>Metadata only (store=false).</p>}
            {v.fragments.map((f,i)=><p className="whitespace-pre-wrap break-words" key={i}><b>{f.kind}</b> {f.text}</p>)}
            {Object.entries(v.tools).map(([id,state])=><p key={id}>Client tool {id.slice(0,12)} · {state}</p>)}
          </div>)}</div>}
        </section>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="border-b border-[var(--border)] text-xs text-[var(--muted-fg)]">
              <tr>
                <th className="px-4 py-3 font-medium">Title</th>
                <th className="px-4 py-3 font-medium">Account</th>
                <th className="px-4 py-3 font-medium">Model</th>
                <th className="px-4 py-3 font-medium">Turns</th>
                <th className="px-4 py-3 font-medium">Workspace</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {isLoading ? (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-[var(--muted-fg)]">
                    Loading sessions...
                  </td>
                </tr>
              ) : threads.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-[var(--muted-fg)]">
                    No Codex sessions created yet.
                  </td>
                </tr>
              ) : (
                threads.map((t) => (
                  <tr key={t.id}>
                    <td className="px-4 py-3 font-medium">{t.title}</td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <span>{t.account.label}</span>
                        <StatusBadge status={t.account.status} />
                      </div>
                    </td>
                    <td className="px-4 py-3 font-mono text-xs">{t.defaultModelId ?? 'default'}</td>
                    <td className="px-4 py-3">{t._count.turns}</td>
                    <td className="px-4 py-3 font-mono text-xs text-[var(--muted-fg)]">{t.workspacePath}</td>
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
