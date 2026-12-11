'use client';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DashboardShell } from '@/components/dashboard-shell';
import { apiFetch } from '@/lib/api';

interface Token { id: string; name: string; prefix: string; scopes: string[]; expiresAt: string; revokedAt: string | null }

export default function McpPage() {
  const client = useQueryClient();
  const [name, setName] = useState('Codex quản lý Gateway');
  const [days, setDays] = useState('7');
  const [accountsWrite, setAccountsWrite] = useState(false);
  const [keysWrite, setKeysWrite] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const { data, error: loadError } = useQuery({ queryKey: ['mcp-tokens'], queryFn: () => apiFetch<{ tokens: Token[]; mcpUrl: string }>('/api/v1/mcp/tokens') });
  const create = useMutation({
    mutationFn: () => apiFetch<{ secret: string }>('/api/v1/mcp/tokens', { method: 'POST', body: JSON.stringify({ name, expiresInDays: Number(days), scopes: ['read', ...(accountsWrite ? ['accounts:write'] : []), ...(keysWrite ? ['keys:write'] : [])] }) }),
    onSuccess: result => { setSecret(result.secret); setError(''); setNotice(''); void client.invalidateQueries({ queryKey: ['mcp-tokens'] }); },
    onError: failure => setError(failure.message),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/mcp/tokens/${id}`, { method: 'DELETE' }),
    onSuccess: () => { setError(''); void client.invalidateQueries({ queryKey: ['mcp-tokens'] }); },
    onError: failure => setError(failure.message),
  });
  const copy = async (value: string) => {
    try { await navigator.clipboard.writeText(value); setNotice('Đã sao chép.'); }
    catch { setNotice('Chọn nội dung rồi nhấn Ctrl+C.'); }
  };
  const url = data?.mcpUrl ?? '';
  const config = `[mcp_servers.nexus_management]\nurl = ${JSON.stringify(url)}\nbearer_token_env_var = "NEXUS_MCP_TOKEN"\ntool_timeout_sec = 120`;
  const command = `$env:NEXUS_MCP_TOKEN = '${secret ?? '<MCP_TOKEN_VUA_TAO>'}'\ncodex`;
  const box = 'rounded-xl border border-[var(--border)] bg-[var(--card)] p-5 space-y-4';
  const input = 'w-full rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm';
  const button = 'rounded-md border border-[var(--border)] px-3 py-2 text-sm hover:bg-[var(--muted)] disabled:opacity-50';
  return <DashboardShell><div className="space-y-6">
    <div><h1 className="text-xl font-semibold">MCP quản lý Gateway</h1><p className="mt-1 text-sm text-[var(--muted-fg)]">Quản lý tài khoản, quota và API key từ Codex. Gateway tiếp tục cung cấp model qua cấu hình provider hiện có.</p></div>
    {(error || loadError) && <p role="alert" className="text-sm text-red-500">{error || loadError?.message}</p>}
    {notice && <p role="status" className="text-sm text-indigo-500">{notice}</p>}
    <section className={box}><h2 className="font-semibold">Địa chỉ MCP</h2><div className="flex gap-2"><input className={input + ' font-mono'} aria-label="MCP URL" readOnly value={url} onFocus={event => event.currentTarget.select()} /><button className={button} disabled={!url} onClick={() => copy(url)}>Copy</button></div><p className="text-xs text-[var(--muted-fg)]">Khi host trên server, dùng tên miền hoặc IP server trong API_URL. Kết nối qua Internet cần HTTPS.</p></section>
    <section className={box}><h2 className="font-semibold">Tạo token MCP</h2>
      <form className="space-y-4" onSubmit={event => { event.preventDefault(); create.mutate(); }}>
        <div className="grid gap-4 sm:grid-cols-2"><label className="text-xs space-y-1">Tên token<input className={input} required maxLength={100} value={name} onChange={event => setName(event.target.value)} /></label><label className="text-xs space-y-1">Hạn dùng<select className={input} value={days} onChange={event => setDays(event.target.value)}><option value="1">1 ngày</option><option value="7">7 ngày</option><option value="30">30 ngày</option><option value="90">90 ngày</option></select></label></div>
        <div className="space-y-2 text-sm"><p>Quyền đọc trạng thái, quota, model và metadata key luôn được bật.</p><label className="flex items-center gap-2"><input type="checkbox" checked={accountsWrite} onChange={event => setAccountsWrite(event.target.checked)} />Cho phép thêm, đổi tên và bật/tắt tài khoản</label><label className="flex items-center gap-2"><input type="checkbox" checked={keysWrite} onChange={event => setKeysWrite(event.target.checked)} />Cho phép tạo, đổi quyền và thu hồi API key</label></div>
        <button className={button + ' bg-indigo-600 text-white hover:bg-indigo-500'} disabled={!name.trim() || create.isPending || Boolean(secret)}>{create.isPending ? 'Đang tạo…' : 'Tạo token MCP'}</button>
      </form>
      {secret && <div className="rounded-md border border-amber-500/30 bg-amber-500/10 p-4 space-y-3"><p className="text-sm">Token chỉ hiển thị đầy đủ lần này. Lưu vào biến môi trường trên máy dùng Codex.</p><input className={input + ' font-mono'} aria-label="Token MCP mới" readOnly value={secret} onFocus={event => event.currentTarget.select()} /><div className="flex gap-2"><button className={button} onClick={() => copy(secret)}>Sao chép token</button><button className={button} onClick={() => setSecret(null)}>Đã lưu, ẩn token</button></div></div>}
    </section>
    <section className={box}><h2 className="font-semibold">Kết nối Codex CLI / VS Code</h2><p className="text-sm">Thêm đoạn này vào cuối <code>~/.codex/config.toml</code>. Giữ phần <code>model_provider</code> và <code>model_providers.nexus</code> đang dùng.</p><pre className="overflow-x-auto rounded-md bg-[var(--bg)] p-4 font-mono text-xs">{config}</pre><button className={button} disabled={!url} onClick={() => copy(config)}>Copy cấu hình MCP</button><pre className="overflow-x-auto rounded-md bg-[var(--bg)] p-4 font-mono text-xs">{command}</pre><button className={button} onClick={() => copy(command)}>Copy lệnh PowerShell</button><p className="text-sm text-[var(--muted-fg)]">VS Code cần được mở từ terminal đã đặt biến môi trường. Khởi động lại Codex/extension rồi dùng <code>/mcp</code> để kiểm tra kết nối.</p><p className="text-sm">Ví dụ: “Liệt kê quota tài khoản trong Nexus”, “Đổi key này sang tự động chọn tài khoản”, “Tạo key cho hai tài khoản này”.</p><p className="text-xs text-[var(--muted-fg)]">MCP không trả API key, access token hay mã đăng nhập. Key mới tạo qua MCP được nhận một lần trên trang quản trị trong 10 phút. Đăng nhập ChatGPT được người dùng hoàn tất trên trang Accounts.</p></section>
    <section className={box}><h2 className="font-semibold">Token đã tạo</h2><div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr><th className="p-2">Tên</th><th className="p-2">Quyền</th><th className="p-2">Hạn dùng</th><th className="p-2">Trạng thái</th><th /></tr></thead><tbody>{data?.tokens.map(token => <tr key={token.id} className="border-t border-[var(--border)]"><td className="p-2">{token.name}<div className="font-mono text-xs text-[var(--muted-fg)]">{token.prefix}…</div></td><td className="p-2 text-xs">{token.scopes.join(', ')}</td><td className="p-2 text-xs">{new Date(token.expiresAt).toLocaleString()}</td><td className="p-2">{token.revokedAt ? 'Đã thu hồi' : new Date(token.expiresAt) <= new Date() ? 'Hết hạn' : 'Hoạt động'}</td><td className="p-2">{!token.revokedAt && <button className={button + ' text-red-500'} disabled={revoke.isPending} onClick={() => revoke.mutate(token.id)}>Thu hồi</button>}</td></tr>)}{data?.tokens.length === 0 && <tr><td colSpan={5} className="p-6 text-center text-[var(--muted-fg)]">Chưa có token MCP.</td></tr>}</tbody></table></div></section>
  </div></DashboardShell>;
}
