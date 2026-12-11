'use client';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DashboardShell } from '@/components/dashboard-shell';
import { apiFetch } from '@/lib/api';

type Provider = { id: string; accountId: string; name: string; baseUrl: string; disabled: boolean; health: unknown };
export default function ProvidersPage() {
  const client = useQueryClient();
  const [name, setName] = useState('OpenAI API');
  const [baseUrl, setBaseUrl] = useState('https://api.openai.com/v1');
  const [apiKey, setApiKey] = useState('');
  const [modelCatalogPath, setModelCatalogPath] = useState('');
  const [rotation, setRotation] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const { data, error: loadError } = useQuery({ queryKey: ['providers'], queryFn: () => apiFetch<{ providers: Provider[] }>('/api/v1/providers') });
  const refresh = () => { void client.invalidateQueries({ queryKey: ['providers'] }); void client.invalidateQueries({ queryKey: ['accounts'] }); };
  const create = useMutation({ mutationFn: () => apiFetch('/api/v1/providers', { method: 'POST', body: JSON.stringify({ name, baseUrl, apiKey, ...(modelCatalogPath ? { modelCatalogPath } : {}) }) }), onSuccess: () => { setApiKey(''); setError(''); setNotice('Đã lưu provider. Vào API Keys để cấp key Gateway cho tài khoản API này.'); refresh(); }, onError: e => setError(e.message) });
  const update = useMutation({ mutationFn: ({ id, ...body }: { id: string; disabled?: boolean; apiKey?: string }) => apiFetch(`/api/v1/providers/${id}`, { method: 'PATCH', body: JSON.stringify(body) }), onSuccess: () => { setRotation({}); setError(''); refresh(); }, onError: e => setError(e.message) });
  const health = useMutation({ mutationFn: (id: string) => apiFetch(`/api/v1/providers/${id}/health`, { method: 'POST' }), onSuccess: refresh, onError: e => setError(e.message) });
  const box = 'rounded-xl border border-[var(--border)] bg-[var(--card)] p-5 space-y-3';
  const input = 'w-full rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm';
  const button = 'rounded-md border border-[var(--border)] px-3 py-2 text-sm disabled:opacity-50';
  return <DashboardShell><div className="space-y-6"><h1 className="text-2xl font-semibold">Native Providers</h1>
    {(error || loadError) && <p role="alert" className="text-red-400">{error || loadError?.message}</p>}{notice && <p role="status">{notice}</p>}
    <section className={box}><h2 className="font-semibold">Thêm tài khoản API chính thức</h2><p className="text-sm">Responses được chuyển trực tiếp tới upstream. API key này thuộc tài khoản API; đăng nhập ChatGPT hiện tại tiếp tục qua App Server.</p>
      <label className="block text-sm">Tên<input className={input} value={name} onChange={e => setName(e.target.value)} /></label>
      <label className="block text-sm">API Base URL<input className={input} value={baseUrl} onChange={e => setBaseUrl(e.target.value)} /></label>
      <label className="block text-sm">Codex catalog path (tùy chọn, chỉ khi upstream cung cấp)<input className={input} value={modelCatalogPath} onChange={e => setModelCatalogPath(e.target.value)} placeholder="models/catalog" /></label><label className="block text-sm">Upstream API key<input type="password" autoComplete="off" className={input} value={apiKey} onChange={e => setApiKey(e.target.value)} /></label>
      <button className={button} disabled={!apiKey || !name || create.isPending} onClick={() => create.mutate()}>Lưu provider</button><p className="text-xs">URL phải thuộc danh sách HTTPS do quản trị viên cấu hình. Secret được mã hóa và không trả qua MCP.</p>
    </section>
    <p className="text-sm">Chỉ kết quả kiểm thử trực tiếp mới xác nhận khả năng của từng model. HTTP 200 từ kiểm tra kết nối không xác nhận ảnh, search, reasoning hay compaction. Âm thanh/realtime chưa triển khai.</p>
    {data?.providers.map(provider => <section className={box} key={provider.id}><h2 className="font-semibold">{provider.name} — {provider.disabled ? 'Disabled' : 'Enabled'}</h2><p className="text-sm break-all">{provider.baseUrl}</p><p className="text-xs">Account ID: {provider.accountId}</p>
      <pre className="text-xs whitespace-pre-wrap">{JSON.stringify(provider.health, null, 2)}</pre><div className="flex gap-2"><button className={button} disabled={health.isPending} onClick={() => health.mutate(provider.id)}>Kiểm tra kết nối</button><button className={button} disabled={update.isPending} onClick={() => update.mutate({ id: provider.id, disabled: !provider.disabled })}>{provider.disabled ? 'Bật' : 'Tắt'}</button></div>
      <label className="block text-sm">Thay upstream API key<input type="password" autoComplete="off" className={input} value={rotation[provider.id] ?? ''} onChange={e => setRotation({ ...rotation, [provider.id]: e.target.value })} /></label><button className={button} disabled={!rotation[provider.id] || update.isPending} onClick={() => update.mutate({ id: provider.id, apiKey: rotation[provider.id] })}>Cập nhật credential</button>
    </section>)}
  </div></DashboardShell>;
}

