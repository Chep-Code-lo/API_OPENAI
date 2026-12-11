"use client";

import Link from "next/link";
import { AccountQuota } from "@/components/account-quota";
import { useEffect, useState, useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  Unplug,
  X,
} from "lucide-react";
import { DashboardShell } from "@/components/dashboard-shell";
import { StatusBadge } from "@/components/status-badge";
import { apiFetch } from "@/lib/api";

interface Account {
  id: string;
  label: string;
  displayName: string;
  maskedEmail: string;
  subscriptionPlan: string;
  status: string;
  lastAuthAt: string | null;
  lastSuccessAt: string | null;
  rateLimitResetAt: string | null;
  lastErrorMessage: string | null;
  owner?: { id: string; name: string; email: string };
  cooldownUntil?: string | null;
  quotaCheckedAt?: string | null;
  quotaSnapshot?: {
    resetCredits?: { availableCount: number; credits: Array<{ id: string; resetType: string; status: string; expiresAt: number | null; title: string | null }> | null };
    available: boolean;
    note: string;
    windows: Array<{
      name: string;
      usedPercent: number;
      resetsAt: string | null;
      windowMinutes?: number | null;
    }>;
  } | null;
}

interface LoginStatus {
  loginId: string;
  status: "pending" | "completed" | "failed" | "cancelled";
  authorizeUrl?: string;
  verificationUrl?: string;
  userCode?: string;
  accountId?: string;
  error?: string;
}

export default function AccountsPage() {
  const queryClient = useQueryClient();
  const resetKeys = useRef(new Map<string, string>());
  const resetMutation = useMutation({
    mutationFn: async ({ account, creditId }: { account: Account; creditId?: string }) => {
      const key = account.id + ':' + (creditId ?? 'next');
      const idempotencyKey = resetKeys.current.get(key) ?? crypto.randomUUID();
      resetKeys.current.set(key, idempotencyKey);
      const result = await apiFetch<{ outcome: string }>(`/api/v1/accounts/${account.id}/reset-credit`, { method: 'POST', body: JSON.stringify({ confirmed: true, idempotencyKey, creditId }) });
      resetKeys.current.delete(key);
      return result;
    },
    onSuccess: result => {
      const messages: Record<string,string> = { reset: 'Đã sử dụng 1 lượt reset. Quota được lấy lại từ provider.', alreadyRedeemed: 'Yêu cầu này đã được thực hiện trước đó; không dùng thêm lượt.', nothingToReset: 'Provider cho biết chưa có giới hạn đủ điều kiện reset.', noCredit: 'Tài khoản không còn lượt reset khả dụng.' };
      setActionError(messages[result.outcome] ?? `Kết quả provider: ${result.outcome}`);
      void queryClient.invalidateQueries({ queryKey: ['accounts'] });
      void queryClient.invalidateQueries({ queryKey: ['account-detail'] });
    },
    onError: error => setActionError(`${error.message} Nếu chưa rõ kết quả, hãy cập nhật quota trước; retry cùng nút trong trang này dùng lại mã yêu cầu cũ.`),
  });
  const useReset = (account: Account, creditId?: string) => {
    if (!window.confirm(`Dùng 1 lượt reset đã được cấp cho tài khoản "${account.label}"? Provider quyết định cửa sổ đủ điều kiện và thời điểm reset mới. Lượt đã dùng không thể hoàn tác. Đây không phải mua thêm lượt.`)) return;
    resetMutation.mutate({ account, creditId });
  };
  const [now, setNow] = useState(Date.now());
  const [refreshingQuotas, setRefreshingQuotas] = useState(false);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(timer); }, []);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search), 250);
    return () => clearTimeout(timer);
  }, [search]);
  const [statusFilter, setStatusFilter] = useState("");
  const [showAdd, setShowAdd] = useState(false);
  const [label, setLabel] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [login, setLogin] = useState<LoginStatus | null>(null);
  const [copyFeedback, setCopyFeedback] = useState<string | null>(null);

  useEffect(() => setCopyFeedback(null), [login?.loginId]);

  const copyLoginLink = async () => {
    const url = login?.authorizeUrl ?? login?.verificationUrl;
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopyFeedback("Đã sao chép link đăng nhập.");
    } catch {
      setCopyFeedback(
        "Bấm vào ô link để chọn toàn bộ, sau đó nhấn Ctrl+C để sao chép.",
      );
    }
  };

  useEffect(() => {
    const loginId =
      new URL(window.location.href).searchParams.get("loginId") ??
      sessionStorage.getItem("nexus-codex-login");
    if (loginId) {
      setLogin({ loginId, status: "pending" });
      setShowAdd(true);
    }
  }, []);

  const loginQuery = useQuery({
    queryKey: ["codex-login", login?.loginId],
    queryFn: () =>
      apiFetch<LoginStatus>(`/api/v1/accounts/login/${login!.loginId}`),
    enabled: Boolean(login?.loginId && login.status === "pending"),
    refetchInterval: (query) =>
      query.state.data?.status && query.state.data.status !== "pending"
        ? false
        : 2000,
    retry: false,
  });

  useEffect(() => {
    if (!loginQuery.data) return;
    setLogin(loginQuery.data);
    if (loginQuery.data.status === "completed") {
      sessionStorage.removeItem("nexus-codex-login");
      setShowAdd(false);
      setLogin(null);
      setLabel("");
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: ["accounts"] });
    }
  }, [loginQuery.data, queryClient]);

  useEffect(() => {
    if (loginQuery.error) {
      sessionStorage.removeItem("nexus-codex-login");
      setActionError(loginQuery.error.message);
      setLogin(null);
    }
  }, [loginQuery.error]);

  const { data, isLoading } = useQuery({
    queryKey: ["accounts", debouncedSearch, statusFilter],
    queryFn: () => {
      const params = new URLSearchParams();
      if (debouncedSearch) params.set("search", debouncedSearch);
      if (statusFilter) params.set("status", statusFilter);
      return apiFetch<{
        accounts: Account[];
        siwcConfigured: boolean;
        codexMode: string;
        codexLoginAvailable: boolean;
      }>(`/api/v1/accounts?${params.toString()}`);
    },
  });

  const { data: detailData } = useQuery({
    queryKey: ["account-detail", selectedId],
    queryFn: () =>
      apiFetch<{
        account: Account & {
          models: Array<{ id: string; modelId: string; displayName: string }>;
          usageSnapshots: Array<{
            id: string;
            providerStatusNote: string | null;
            capturedAt: string;
          }>;
        };
      }>(`/api/v1/accounts/${selectedId}`),
    enabled: Boolean(selectedId),
  });

  const connectMutation = useMutation({
    mutationFn: (mode: "siwc" | "dev_mock" | "codex") =>
      apiFetch<Partial<LoginStatus> & { mode: string }>(
        "/api/v1/accounts/connect",
        {
          method: "POST",
          body: JSON.stringify({
            label: label.trim(),
            mode,
            loginType: "browser",
          }),
        },
      ),
    onSuccess: (res) => {
      setActionError(null);
      if (res.mode === "codex" && res.loginId) {
        const pending = {
          ...res,
          loginId: res.loginId,
          status: "pending" as const,
        };
        setLogin(pending);
        sessionStorage.setItem("nexus-codex-login", res.loginId);
        return;
      }
      if (res.authorizeUrl) {
        window.location.href = res.authorizeUrl;
        return;
      }
      setShowAdd(false);
      setLabel("");
      queryClient.invalidateQueries({ queryKey: ["accounts"] });
    },
    onError: (err) =>
      setActionError(
        err instanceof Error ? err.message : "Failed to connect account.",
      ),
  });

  const cancelLogin = useMutation({
    mutationFn: async () => {
      if (login?.status === "pending")
        await apiFetch(`/api/v1/accounts/login/${login.loginId}`, {
          method: "DELETE",
        });
    },
    onSuccess: () => {
      sessionStorage.removeItem("nexus-codex-login");
      setLogin(null);
      setShowAdd(false);
      setActionError(null);
    },
    onError: (error) => setActionError(error.message),
  });

  const testMutation = useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/api/v1/accounts/${id}/test`, { method: "POST" }),
    onSuccess: () => {
      setActionError(null);
      queryClient.invalidateQueries({ queryKey: ["accounts"] });
      if (selectedId)
        queryClient.invalidateQueries({
          queryKey: ["account-detail", selectedId],
        });
    },
    onError: (err) =>
      setActionError(
        err instanceof Error ? err.message : "Connection test failed.",
      ),
  });
  const quotaMutation = useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/api/v1/accounts/${id}/quota`, { method: "POST" }),
    onSuccess: () => {
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: ["accounts"] });
      void queryClient.invalidateQueries({
        queryKey: ["account-detail", selectedId],
      });
    },
    onError: (error) => setActionError(error.message),
  });

  const disconnectMutation = useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/api/v1/accounts/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      setActionError(null);
      queryClient.invalidateQueries({ queryKey: ["accounts"] });
    },
  });

  const accounts = data?.accounts ?? [];
  const refreshAllQuotas = async () => {
    if (refreshingQuotas) return;
    setRefreshingQuotas(true); setActionError(null);
    const eligible = accounts.filter(account => !['DISCONNECTED', 'DISABLED', 'REAUTH_REQUIRED'].includes(account.status));
    let failures = 0;
    try {
      for (let offset = 0; offset < eligible.length; offset += 2) {
        const results = await Promise.allSettled(eligible.slice(offset, offset + 2).map(account => apiFetch(`/api/v1/accounts/${account.id}/quota`, { method: 'POST' })));
        failures += results.filter(result => result.status === 'rejected').length;
      }
      await queryClient.invalidateQueries({ queryKey: ['accounts'] });
      await queryClient.invalidateQueries({ queryKey: ['account-detail'] });
      if (failures) setActionError(`${failures} tài khoản chưa cập nhật được quota. Dữ liệu cũ được giữ nguyên; kiểm tra kết nối hoặc cập nhật từng tài khoản.`);
    } finally { setRefreshingQuotas(false); setNow(Date.now()); }
  };

  return (
    <DashboardShell wide>
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h1 className="text-xl font-semibold tracking-tight">
              ChatGPT Accounts
            </h1>
            <p className="text-sm text-[var(--muted-fg)]">
              Manage authorized Sign in with ChatGPT connections. Each account
              belongs strictly to its owner.
            </p>
          </div>
          <button
            onClick={() => setShowAdd(true)}
            className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 hover:bg-indigo-500 px-3.5 py-2 text-sm font-medium text-white transition-colors"
          >
            <Plus className="h-4 w-4" />
            <span>Add Account</span>
          </button>
        </div>

        {actionError && (
          <div className="rounded-md border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-sm text-red-500 flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <span>{actionError}</span>
          </div>
        )}

        <div className="space-y-2">
          <button onClick={() => void refreshAllQuotas()} disabled={refreshingQuotas} className="rounded border border-[var(--border)] px-3 py-2 text-sm disabled:opacity-50">{refreshingQuotas ? 'Đang cập nhật quota…' : 'Cập nhật quota tất cả tài khoản'}</button>
          <p className="text-xs text-[var(--muted-fg)]">Quota do provider cung cấp. Còn % không phải số lượt tin nhắn; số lượt và số lần reset còn lại không được suy ra nếu provider không công bố. Đến hạn reset cần cập nhật để xác nhận quota mới.</p>
        </div>
        <div className="flex flex-col sm:flex-row gap-3">
          <div className="relative flex-1">
            <Search className="h-4 w-4 absolute left-3 top-2.5 text-[var(--muted-fg)]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by label, display name, or masked email..."
              className="w-full rounded-md border border-[var(--border)] bg-[var(--card)] pl-9 pr-3 py-2 text-sm outline-none focus:border-indigo-500"
            />
          </div>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded-md border border-[var(--border)] bg-[var(--card)] px-3 py-2 text-sm outline-none"
          >
            <option value="">All Statuses</option>
            <option value="AVAILABLE">AVAILABLE</option>
            <option value="CONNECTED">CONNECTED</option>
            <option value="RATE_LIMITED">RATE_LIMITED</option>
            <option value="REAUTH_REQUIRED">REAUTH_REQUIRED</option>
            <option value="DISCONNECTED">DISCONNECTED</option>
            <option value="ERROR">ERROR</option>
          </select>
        </div>

        <div className="space-y-4 min-w-0">
          {isLoading ? <div className="rounded-2xl border border-[var(--border)] bg-[var(--card)] p-10 text-center text-[var(--muted-fg)]">Đang tải tài khoản…</div> : accounts.length === 0 ? <div className="rounded-2xl border border-[var(--border)] bg-[var(--card)] p-10 text-center text-[var(--muted-fg)]">Chưa có tài khoản phù hợp.</div> : accounts.map(acc => (
            <article key={acc.id} className="min-w-0 rounded-2xl border border-[var(--border)] bg-[var(--card)] overflow-hidden">
              <div className="flex flex-col gap-4 p-4 sm:p-5 lg:flex-row lg:items-center lg:justify-between">
                <div className="flex min-w-0 items-start gap-3">
                  <div aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-500/10 text-indigo-400 font-semibold">{acc.label.slice(0,1).toUpperCase()}</div>
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2"><button onClick={() => setSelectedId(acc.id)} className="font-semibold text-base hover:text-indigo-400 break-all text-left">{acc.label}</button><span className="rounded-md bg-[var(--muted)] px-2 py-0.5 text-[10px] font-semibold tracking-wide">{acc.subscriptionPlan}</span><StatusBadge status={acc.status} /></div>
                    <p className="break-all text-xs text-[var(--muted-fg)]" title={acc.displayName}>{acc.displayName}</p>
                    {acc.maskedEmail !== acc.displayName && <p className="break-all text-xs text-[var(--muted-fg)]">{acc.maskedEmail}</p>}
                  </div>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <button onClick={() => quotaMutation.mutate(acc.id)} disabled={quotaMutation.isPending || refreshingQuotas} className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"><RefreshCw className="h-3.5 w-3.5" />Cập nhật quota</button>
                  <button onClick={() => setSelectedId(acc.id)} className="rounded-lg border border-[var(--border)] px-3 py-2 text-xs hover:bg-[var(--muted)]">Chi tiết</button>
                  <button onClick={() => testMutation.mutate(acc.id)} disabled={testMutation.isPending} className="rounded-lg border border-[var(--border)] px-3 py-2 text-xs hover:bg-[var(--muted)] disabled:opacity-50">Đồng bộ model</button>
                  <button onClick={() => disconnectMutation.mutate(acc.id)} aria-label={`Ngắt kết nối ${acc.label}`} title="Ngắt kết nối" className="rounded-lg border border-red-500/20 p-2 text-red-400 hover:bg-red-500/10"><Unplug className="h-3.5 w-3.5" /></button>
                </div>
              </div>
              <div className="grid min-w-0 grid-cols-1 gap-3 px-4 pb-4 sm:grid-cols-2 sm:px-5 sm:pb-5 xl:grid-cols-3">
                <section className="min-w-0 rounded-xl border border-[var(--border)] bg-[var(--bg)] p-4"><AccountQuota windows={acc.quotaSnapshot?.available ? acc.quotaSnapshot.windows : []} minutes={300} now={now} /></section>
                <section className="min-w-0 rounded-xl border border-[var(--border)] bg-[var(--bg)] p-4"><AccountQuota windows={acc.quotaSnapshot?.available ? acc.quotaSnapshot.windows : []} minutes={10080} now={now} /></section>
                <section className="min-w-0 rounded-xl border border-[var(--border)] bg-[var(--bg)] p-4 sm:col-span-2 xl:col-span-1">
                  <h3 className="text-xs font-medium text-[var(--muted-fg)] mb-3">Lượt đặt lại giới hạn</h3>
                  <div className="break-words text-xs">                      {acc.quotaSnapshot?.resetCredits ? <div className="space-y-2"><div>Có sẵn: {acc.quotaSnapshot.resetCredits.availableCount}</div>
                        {acc.quotaSnapshot.resetCredits.credits?.filter(credit => credit.status === 'available').map(credit => <div key={credit.id} className="border border-[var(--border)] rounded p-2 space-y-1"><div>{credit.title ?? 'Lượt reset do OpenAI cấp'}</div><div>{credit.expiresAt ? `Hết hạn: ${new Date(credit.expiresAt*1000).toLocaleString()}` : 'Chưa có hạn dùng từ provider'}</div><button disabled={resetMutation.isPending || (credit.expiresAt != null && credit.expiresAt*1000 <= now)} onClick={() => useReset(acc, credit.id)} className="inline-flex rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-3 py-2 font-medium text-indigo-400 hover:bg-indigo-500/20 disabled:opacity-50">Dùng lượt đặt lại</button></div>)}
                        {acc.quotaSnapshot.resetCredits.availableCount > 0 && (!acc.quotaSnapshot.resetCredits.credits || !acc.quotaSnapshot.resetCredits.credits.some(credit => credit.status === 'available')) && <button disabled={resetMutation.isPending} onClick={() => useReset(acc)} className="inline-flex rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-3 py-2 font-medium text-indigo-400 hover:bg-indigo-500/20 disabled:opacity-50">Dùng lượt đặt lại kế tiếp</button>}
                      </div> : 'Provider/App Server chưa cung cấp dữ liệu — hãy cập nhật quota'}</div>
                </section>
              </div>
              <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] bg-[var(--muted)]/20 px-4 py-2.5 text-[11px] text-[var(--muted-fg)] sm:px-5">
                <span>Cập nhật: {acc.quotaCheckedAt ? new Date(acc.quotaCheckedAt).toLocaleString('vi-VN', { hour12: false }) : 'Chưa có dữ liệu'}{acc.quotaCheckedAt && now-new Date(acc.quotaCheckedAt).getTime()>300000 ? ' · Dữ liệu hơn 5 phút trước' : ''}</span>
                <span>Thành công gần nhất: {acc.lastSuccessAt ? new Date(acc.lastSuccessAt).toLocaleString('vi-VN', { hour12: false }) : 'Chưa có'}</span>
              </footer>
            </article>
          ))}
        </div>
      </div>

      {/* Add Account Dialog */}
      {showAdd && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-xl border border-[var(--border)] bg-[var(--card)] p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold">
                Connect ChatGPT Account
              </h2>
              <button
                onClick={() => cancelLogin.mutate()}
                disabled={connectMutation.isPending || cancelLogin.isPending}
                className="p-1 rounded hover:bg-[var(--muted)]"
                aria-label="Close and cancel login"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {actionError && (
              <p role="alert" className="text-sm text-red-500">
                {actionError}
              </p>
            )}
            {login ? (
              <div className="space-y-3 text-sm">
                {login.status === "pending" ? (
                  <>
                    <p>
                      Mở trang OpenAI để đăng nhập tài khoản ChatGPT bạn muốn
                      thêm. Khi hoàn tất, quay lại đây; tài khoản sẽ được lưu tự
                      động.
                    </p>
                    {(login.authorizeUrl || login.verificationUrl) && (
                      <div className="space-y-2">
                        <label
                          htmlFor="chatgpt-login-url"
                          className="text-xs font-medium"
                        >
                          Link đăng nhập OpenAI
                        </label>
                        <textarea
                          id="chatgpt-login-url"
                          readOnly
                          rows={3}
                          value={
                            login.authorizeUrl ?? login.verificationUrl ?? ""
                          }
                          onFocus={(event) => event.currentTarget.select()}
                          className="w-full resize-none rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-2 font-mono text-xs outline-none focus:border-indigo-500"
                        />
                        <button
                          type="button"
                          onClick={copyLoginLink}
                          className="w-full rounded-md border border-[var(--border)] px-3 py-2 font-medium hover:bg-[var(--muted)]"
                        >
                          Sao chép link đăng nhập
                        </button>
                        {copyFeedback && (
                          <p
                            role="status"
                            className="text-xs text-[var(--muted-fg)]"
                          >
                            {copyFeedback}
                          </p>
                        )}
                        <a
                          href={login.authorizeUrl ?? login.verificationUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="block rounded-md bg-indigo-600 px-3 py-2 text-center text-white"
                        >
                          Mở trang đăng nhập OpenAI
                        </a>
                      </div>
                    )}
                    <p className="text-xs text-[var(--muted-fg)]">
                      {login.userCode
                        ? "Đây là phiên đăng nhập bằng mã đã tạo trước đó. Hãy Hủy / Đóng rồi chọn Đăng nhập bằng link để tạo phiên trình duyệt mới."
                        : "Đang chờ OpenAI xác nhận đăng nhập. Link trình duyệt dùng callback localhost: mở trên máy chạy Gateway; trên VPS cần OAuth có redirect URI đã đăng ký hoặc SSH forwarding tới callback của Codex. Xác minh bổ sung do OpenAI yêu cầu vẫn được giữ nguyên."}
                    </p>
                  </>
                ) : (
                  <p role="alert" className="text-red-500">
                    {login.error ??
                      "Phiên đăng nhập đã kết thúc. Đóng cửa sổ này rồi thử lại."}
                  </p>
                )}
                <button
                  onClick={() => cancelLogin.mutate()}
                  disabled={cancelLogin.isPending}
                  className="w-full rounded border border-[var(--border)] px-3 py-2"
                >
                  Hủy / Đóng
                </button>
              </div>
            ) : (
              <>
                <div className="space-y-1.5">
                  <label className="text-xs font-medium">Account Label</label>
                  <input
                    type="text"
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    placeholder="e.g. Personal ChatGPT Pro"
                    className="w-full rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm outline-none focus:border-indigo-500"
                  />
                </div>
                <div className="space-y-2 pt-2">
                  {data?.codexLoginAvailable && (
                    <>
                      <button
                        onClick={() => connectMutation.mutate("codex")}
                        disabled={!label.trim() || connectMutation.isPending}
                        className="w-full rounded-md bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-3 py-2 text-sm font-medium text-white"
                      >
                        {connectMutation.isPending
                          ? "Đang tạo link đăng nhập…"
                          : "Đăng nhập bằng link OpenAI"}
                      </button>
                      <p className="text-xs text-[var(--muted-fg)]">
                        Mỗi lần thêm tài khoản có một phiên đăng nhập riêng. Bạn
                        xác nhận tài khoản trực tiếp trên OpenAI.
                      </p>
                    </>
                  )}
                  {data?.siwcConfigured && (
                    <button
                      onClick={() => connectMutation.mutate("siwc")}
                      disabled={
                        !label.trim() ||
                        connectMutation.isPending ||
                        !data?.siwcConfigured
                      }
                      className="w-full rounded-md bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-3 py-2 text-sm font-medium text-white"
                    >
                      Sign in with ChatGPT (Official OAuth)
                    </button>
                  )}
                  {!data?.siwcConfigured && !data?.codexLoginAvailable && (
                    <div className="rounded-md border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-amber-500 space-y-1.5">
                      <p>Live SIWC OAuth is not configured yet.</p>
                      <Link
                        href="/settings"
                        className="inline-block font-medium underline hover:text-amber-400"
                      >
                        Configure Sign in with ChatGPT OAuth in Settings →
                      </Link>
                    </div>
                  )}
                  {data?.codexMode === "mock" && (
                    <button
                      onClick={() => connectMutation.mutate("dev_mock")}
                      disabled={!label.trim() || connectMutation.isPending}
                      className="w-full rounded-md border border-[var(--border)] hover:bg-[var(--muted)] disabled:opacity-50 px-3 py-2 text-sm font-medium"
                    >
                      Connect Dev Mock Account (Dev/Test Only)
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Account Detail Drawer */}
      {selectedId && detailData?.account && (
        <div className="fixed inset-y-0 right-0 z-50 w-full max-w-md border-l border-[var(--border)] bg-[var(--card)] p-6 overflow-y-auto space-y-5 shadow-2xl">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold">
              {detailData.account.label}
            </h2>
            <button
              onClick={() => setSelectedId(null)}
              className="p-1 rounded hover:bg-[var(--muted)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="space-y-2 text-sm">
            <div className="flex justify-between">
              <span className="text-[var(--muted-fg)]">Status</span>
              <StatusBadge status={detailData.account.status} />
            </div>
            <div className="flex justify-between">
              <span className="text-[var(--muted-fg)]">Subscription Plan</span>
              <span className="font-mono text-xs">
                {detailData.account.subscriptionPlan}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-[var(--muted-fg)]">Masked Email</span>
              <span>{detailData.account.maskedEmail}</span>
            </div>
            {detailData.account.rateLimitResetAt && (
              <div className="flex justify-between text-amber-500">
                <span>Rate Limit Reset</span>
                <span className="text-xs">
                  {new Date(
                    detailData.account.rateLimitResetAt,
                  ).toLocaleString()}
                </span>
              </div>
            )}
          </div>
          <div className="space-y-2">
            <h3 className="text-xs font-semibold uppercase text-[var(--muted-fg)]">
              Quota & Rate Limits
            </h3>
            {detailData.account.quotaSnapshot?.available ? (
              <AccountQuota windows={detailData.account.quotaSnapshot.windows} now={now} />
            ) : (
              <p className="text-xs text-[var(--muted-fg)]">
                {detailData.account.quotaSnapshot?.note ??
                  "Chưa có dữ liệu quota từ nhà cung cấp."}
              </p>
            )}
            <p className="text-xs text-[var(--muted-fg)]">
              Cập nhật:{" "}
              {detailData.account.quotaCheckedAt
                ? new Date(detailData.account.quotaCheckedAt).toLocaleString()
                : "Chưa kiểm tra"}
            </p>
            {detailData.account.cooldownUntil &&
              new Date(detailData.account.cooldownUntil) > new Date() && (
                <p className="text-xs text-amber-500">
                  Tạm nghỉ do lỗi kết nối đến{" "}
                  {new Date(detailData.account.cooldownUntil).toLocaleString()}
                </p>
              )}
            <button
              onClick={() => quotaMutation.mutate(detailData.account.id)}
              disabled={quotaMutation.isPending}
              className="rounded border border-[var(--border)] px-3 py-2 text-xs disabled:opacity-50"
            >
              {quotaMutation.isPending ? "Đang tải…" : "Cập nhật quota"}
            </button>
          </div>
          <div className="space-y-2">
            <h3 className="text-xs font-semibold uppercase text-[var(--muted-fg)]">
              Available Models
            </h3>
            {detailData.account.models.length === 0 ? (
              <p className="text-xs text-[var(--muted-fg)]">
                Run Test Connection to discover models.
              </p>
            ) : (
              <div className="space-y-1">
                {detailData.account.models.map((m) => (
                  <div
                    key={m.id}
                    className="rounded border border-[var(--border)] px-3 py-1.5 text-xs font-mono"
                  >
                    {m.modelId}
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="space-y-2">
            <h3 className="text-xs font-semibold uppercase text-[var(--muted-fg)]">
              Usage Snapshots
            </h3>
            {detailData.account.usageSnapshots.length === 0 ? (
              <p className="text-xs text-[var(--muted-fg)]">UNAVAILABLE</p>
            ) : (
              detailData.account.usageSnapshots.map((u) => (
                <div
                  key={u.id}
                  className="rounded border border-[var(--border)] p-2.5 text-xs space-y-1"
                >
                  <div className="text-[var(--muted-fg)]">
                    {new Date(u.capturedAt).toLocaleString()}
                  </div>
                  <div>{u.providerStatusNote ?? "UNKNOWN"}</div>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </DashboardShell>
  );
}
