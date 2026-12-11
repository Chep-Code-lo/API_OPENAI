"use client";

import Link from "next/link";
import { useManagementIdentity } from "@/components/providers";
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, KeyRound, Plus, RefreshCw } from "lucide-react";
import { DashboardShell } from "@/components/dashboard-shell";
import { apiFetch } from "@/lib/api";

interface ApiKeyView {
  id: string;
  name: string;
  prefix: string;
  accountId: string;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
  account: { label: string; status: string };
  allowedAccounts: {
    accountId: string;
    account: { label: string; status: string };
  }[];
  routingMode: "manual" | "auto";
}
interface Account {
  id: string;
  ownerId: string;
  label: string;
  status: string;
  disabled: boolean;
}

export default function ApiKeysPage() {
  const client = useQueryClient();
  const [name, setName] = useState("Codex CLI");
  const [accountId, setAccountId] = useState("");
  const [accountIds, setAccountIds] = useState<string[]>([]);
  const [routingAccountId, setRoutingAccountId] = useState("");
  const [routingMode, setRoutingMode] = useState<"manual" | "auto">("manual");
  const [revealId, setRevealId] = useState<string | null>(null);
  const [editing, setEditing] = useState<{
    id: string;
    name: string;
    accountId: string;
    accountIds: string[];
    routingMode: "manual" | "auto";
  } | null>(null);
  const [days, setDays] = useState("30");
  const [secret, setSecret] = useState<string | null>(null);
  const [model, setModel] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    setRevealId(new URL(window.location.href).searchParams.get("reveal"));
  }, []);
  const reveal = useMutation({
    mutationFn: () =>
      apiFetch<{ key: string }>(`/api/v1/api-keys/${revealId}/reveal`, {
        method: "POST",
      }),
    onSuccess: (result) => {
      setSecret(result.key);
      setRevealId(null);
      setError("");
      window.history.replaceState(null, "", "/api-keys");
    },
    onError: (failure) => setError(failure.message),
  });
  const { data, error: listError } = useQuery({
    queryKey: ["api-keys"],
    queryFn: () =>
      apiFetch<{ keys: ApiKeyView[]; baseUrl: string }>("/api/v1/api-keys"),
  });
  const me = useManagementIdentity();
  const { data: accountData } = useQuery({
    queryKey: ["accounts", "api-keys"],
    queryFn: () => apiFetch<{ accounts: Account[] }>("/api/v1/accounts"),
  });
  const accounts =
    accountData?.accounts.filter(
      (account) =>
        account.ownerId === me?.user.id &&
        !account.disabled &&
        ["CONNECTED", "AVAILABLE"].includes(account.status),
    ) ?? [];
  useEffect(() => {
    if (!accountId && accounts.length) {
      setAccountId(accounts[0]!.id);
      setAccountIds([accounts[0]!.id]);
    }
  }, [accountId, accounts]);
  const configAccountId = routingAccountId || accountId;
  const { data: modelData } = useQuery({
    queryKey: ["key-models", configAccountId],
    enabled: Boolean(configAccountId),
    queryFn: () =>
      apiFetch<{ models: { modelId: string }[] }>(
        `/api/v1/models?accountId=${configAccountId}`,
      ),
  });
  useEffect(() => {
    setModel(modelData?.models[0]?.modelId ?? "");
  }, [modelData]);
  const create = useMutation({
    mutationFn: () =>
      apiFetch<{ key: string }>("/api/v1/api-keys", {
        method: "POST",
        body: JSON.stringify({
          name,
          accountId,
          accountIds,
          routingMode,
          expiresInDays: days ? Number(days) : null,
        }),
      }),
    onSuccess: (result) => {
      setSecret(result.key);
      setError("");
      setNotice("");
      void client.invalidateQueries({ queryKey: ["api-keys"] });
    },
    onError: (failure) => setError(failure.message),
  });
  const updateAccounts = useMutation({
    mutationFn: () =>
      apiFetch(`/api/v1/api-keys/${editing!.id}/accounts`, {
        method: "PATCH",
        body: JSON.stringify({
          accountId: editing!.accountId,
          accountIds: editing!.accountIds,
          routingMode: editing!.routingMode,
        }),
      }),
    onSuccess: () => {
      setEditing(null);
      setError("");
      setNotice("Đã cập nhật tài khoản. API key hiện tại giữ nguyên.");
      void client.invalidateQueries({ queryKey: ["api-keys"] });
    },
    onError: (failure) => setError(failure.message),
  });
  const revoke = useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/api/v1/api-keys/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      setError("");
      void client.invalidateQueries({ queryKey: ["api-keys"] });
    },
    onError: (failure) => setError(failure.message),
  });
  const sync = useMutation({
    mutationFn: () =>
      apiFetch(`/api/v1/accounts/${configAccountId}/test`, { method: "POST" }),
    onSuccess: () => {
      setError("");
      void client.invalidateQueries({
        queryKey: ["key-models", configAccountId],
      });
    },
    onError: (failure) => setError(failure.message),
  });
  const copy = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setNotice(`Đã sao chép ${label}.`);
    } catch {
      setNotice("Chọn nội dung cần sao chép rồi nhấn Ctrl+C.");
    }
  };
  const baseUrl = data?.baseUrl ?? "";
  const config = `model_provider = "nexus"\nmodel = ${JSON.stringify(model || "<MODEL_ID>")}\nweb_search = "disabled"\n\n[model_providers.nexus]\nname = "Nexus Codex Gateway"\nbase_url = ${JSON.stringify(baseUrl)}\nwire_api = "responses"\nenv_key = "NEXUS_API_KEY"\nrequires_openai_auth = false\nsupports_websockets = false${routingAccountId ? `\nhttp_headers = { "X-Nexus-Account-Id" = ${JSON.stringify(routingAccountId)} }` : ""}`;
  const command = `$env:NEXUS_API_KEY = '${secret ?? "<API_KEY_VUA_TAO>"}'\ncodex`;
  const box =
    "rounded-xl border border-[var(--border)] bg-[var(--card)] p-5 space-y-4";
  const input =
    "w-full rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm outline-none focus:border-indigo-500";
  const button =
    "inline-flex items-center justify-center gap-2 rounded-md border border-[var(--border)] px-3 py-2 text-sm hover:bg-[var(--muted)] disabled:opacity-50";

  return (
    <DashboardShell>
      <div className="space-y-6">
        <div>
          <h1 className="text-xl font-semibold flex items-center gap-2">
            <KeyRound className="h-5 w-5" />
            API Keys
          </h1>
          <p className="mt-1 text-sm text-[var(--muted-fg)]">
            Tạo key và lấy Base URL để kết nối Codex CLI / VS Code với tài khoản
            ChatGPT của bạn.
          </p>
        </div>
        {(error || listError) && (
          <p
            role="alert"
            className="rounded-md border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-500"
          >
            {error || listError?.message}
          </p>
        )}
        {notice && (
          <p role="status" className="text-sm text-indigo-500">
            {notice}
          </p>
        )}
        {revealId && (
          <section className={box}>
            <h2 className="font-semibold">Nhận key đã tạo qua MCP</h2>
            <p className="text-sm">
              Chỉ chủ key đang đăng nhập có thể nhận key này, một lần trong 10
              phút sau khi tạo.
            </p>
            <button
              className={button}
              disabled={reveal.isPending}
              onClick={() => reveal.mutate()}
            >
              Hiện key để lưu
            </button>
          </section>
        )}
        <section className={box}>
          <h2 className="font-semibold">Base URL</h2>
          <div className="flex gap-2">
            <input
              aria-label="Base URL"
              className={input + " font-mono"}
              readOnly
              value={baseUrl}
              onFocus={(event) => event.currentTarget.select()}
            />
            <button
              className={button}
              disabled={!baseUrl}
              onClick={() => copy(baseUrl, "Base URL")}
            >
              <Copy className="h-4 w-4" />
              Copy
            </button>
          </div>
          <p className="text-xs text-[var(--muted-fg)]">
            Dùng URL này ở mục base_url. Máy khác cần địa chỉ IP hoặc tên miền
            truy cập được của máy chủ; localhost chỉ hoạt động trên máy chạy dự
            án. URL công khai được cấu hình bằng API_URL trong .env.
          </p>
        </section>
        <section className={box}>
          <h2 className="font-semibold">Tạo API key</h2>
          {!accounts.length && (
            <p className="text-sm text-[var(--muted-fg)]">
              Bạn cần{" "}
              <Link href="/accounts" className="text-indigo-500 underline">
                kết nối tài khoản ChatGPT
              </Link>{" "}
              trước khi tạo key.
            </p>
          )}
          <form
            onSubmit={(event) => {
              event.preventDefault();
              create.mutate();
            }}
            className="grid gap-4 sm:grid-cols-3"
          >
            <fieldset
              className="sm:col-span-3 rounded-md border border-[var(--border)] p-3 space-y-2"
              disabled={Boolean(secret)}
            >
              <legend className="px-1 text-xs font-medium">
                Các tài khoản dùng chung key
              </legend>
              {accounts.map((account) => (
                <label
                  key={account.id}
                  className="flex items-center gap-2 text-sm"
                >
                  <input
                    type="checkbox"
                    checked={accountIds.includes(account.id)}
                    onChange={(event) => {
                      const next = event.target.checked
                        ? [...accountIds, account.id]
                        : accountIds.filter((id) => id !== account.id);
                      setAccountIds(next);
                      if (next.length && !next.includes(accountId))
                        setAccountId(next[0]!);
                    }}
                  />
                  {account.label}
                </label>
              ))}
              <p className="text-xs text-[var(--muted-fg)]">
                Chọn một hoặc nhiều tài khoản của bạn. Header X-Nexus-Account-Id
                luôn cố định yêu cầu vào tài khoản được chỉ định.
              </p>
            </fieldset>
            <label className="space-y-1 text-xs">
              Tên key
              <input
                className={input}
                required
                maxLength={100}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <label className="space-y-1 text-xs">
              Tài khoản mặc định
              <select
                className={input}
                required
                disabled={Boolean(secret)}
                value={accountId}
                onChange={(event) => setAccountId(event.target.value)}
              >
                <option value="">Chọn tài khoản</option>
                {accounts
                  .filter((account) => accountIds.includes(account.id))
                  .map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.label}
                    </option>
                  ))}
              </select>
            </label>
            <label className="space-y-1 text-xs sm:col-span-3">
              Chọn tài khoản
              <select
                className={input}
                disabled={Boolean(secret)}
                value={routingMode}
                onChange={(event) =>
                  setRoutingMode(event.target.value as "manual" | "auto")
                }
              >
                <option value="manual">
                  Thủ công — dùng tài khoản mặc định hoặc header
                </option>
                <option value="auto">
                  Tự động — chọn tài khoản khả dụng, failover lỗi tạm thời trước
                  khi có nội dung
                </option>
              </select>
            </label>
            <label className="space-y-1 text-xs">
              Hạn dùng
              <select
                className={input}
                value={days}
                onChange={(event) => setDays(event.target.value)}
              >
                <option value="7">7 ngày</option>
                <option value="30">30 ngày</option>
                <option value="90">90 ngày</option>
                <option value="">Không hết hạn</option>
              </select>
            </label>
            <button
              type="submit"
              disabled={
                !accountIds.includes(accountId) ||
                !name.trim() ||
                create.isPending ||
                Boolean(secret) ||
                me?.user.role === "VIEWER"
              }
              className={
                button +
                " sm:col-span-3 bg-indigo-600 text-white hover:bg-indigo-500"
              }
            >
              <Plus className="h-4 w-4" />
              {create.isPending ? "Đang tạo…" : "Tạo key"}
            </button>
          </form>
          {secret && (
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 space-y-3">
              <p className="text-sm font-medium">
                Key chỉ hiển thị đầy đủ lần này. Sao chép và lưu lại trước khi
                đóng.
              </p>
              <input
                aria-label="API key mới"
                readOnly
                value={secret}
                className={input + " font-mono"}
                onFocus={(event) => event.currentTarget.select()}
              />
              <div className="flex gap-2">
                <button
                  className={button}
                  onClick={() => copy(secret, "API key")}
                >
                  <Copy className="h-4 w-4" />
                  Sao chép key
                </button>
                <button
                  className={button}
                  onClick={() => {
                    setSecret(null);
                    setNotice("");
                  }}
                >
                  Đã lưu, ẩn key
                </button>
              </div>
            </div>
          )}
        </section>
        <section className={box}>
          <h2 className="font-semibold">Kết nối Codex CLI / VS Code</h2>
          <label className="block space-y-1 text-xs">
            Tài khoản trong config (phải được cấp cho key bạn dùng)
            <select
              className={input}
              value={routingAccountId}
              onChange={(event) => setRoutingAccountId(event.target.value)}
            >
              <option value="">Dùng tài khoản mặc định của key</option>
              {accounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.label}
                </option>
              ))}
            </select>
          </label>
          <p className="text-xs text-[var(--muted-fg)]">
            Chọn tài khoản ở trên sẽ thêm header và giữ yêu cầu trên tài khoản
            đó. Để dùng chế độ tự động của key, chọn “Dùng tài khoản mặc định
            của key” và không gửi header. Failover chỉ áp dụng lỗi tạm thời
            trước nội dung; lỗi quota được trả về để tôn trọng giới hạn.
          </p>
          <div className="flex items-end gap-2">
            <label className="flex-1 space-y-1 text-xs">
              Model ID
              <input
                className={input}
                list="key-models"
                placeholder="Chọn model của tài khoản"
                value={model}
                onChange={(event) => setModel(event.target.value)}
              />
            </label>
            <datalist id="key-models">
              {modelData?.models.map((item) => (
                <option key={item.modelId} value={item.modelId} />
              ))}
            </datalist>
            <button
              className={button}
              disabled={!configAccountId || sync.isPending}
              onClick={() => sync.mutate()}
            >
              <RefreshCw className="h-4 w-4" />
              {sync.isPending ? "Đang tải…" : "Tải model"}
            </button>
          </div>
          <p className="text-sm text-[var(--muted-fg)]">
            Thêm cấu hình sau vào <code>~/.codex/config.toml</code> (Windows:{" "}
            <code>%USERPROFILE%\.codex\config.toml</code>). Chọn model từ tài
            khoản gắn với key. Cấu hình dùng Responses API qua HTTP.
          </p>
          <pre className="overflow-x-auto rounded-md bg-[var(--bg)] p-4 text-xs font-mono">
            {config}
          </pre>
          <button
            className={button}
            disabled={!baseUrl || !model}
            onClick={() => copy(config, "config.toml")}
          >
            <Copy className="h-4 w-4" />
            Copy config.toml
          </button>
          <p className="text-sm text-[var(--muted-fg)]">
            Trong PowerShell, đặt biến môi trường rồi chạy Codex. Đối với VS
            Code, đóng các cửa sổ VS Code và mở bằng <code>code .</code> từ
            terminal đã đặt biến.
          </p>
          <pre className="overflow-x-auto rounded-md bg-[var(--bg)] p-4 text-xs font-mono">
            {command}
          </pre>
          <button
            className={button}
            onClick={() => copy(command, "lệnh PowerShell")}
          >
            <Copy className="h-4 w-4" />
            Copy lệnh PowerShell
          </button>
          <p className="text-xs text-[var(--muted-fg)]">
            Key cấp quyền gọi model của tài khoản đã chọn. Các công cụ
            function/custom được chuyển về client để thực thi. Với tài khoản
            ChatGPT qua App Server: web search tích hợp, ảnh, âm thanh,
            WebSocket và compact chưa được hỗ trợ; previous_response_id lưu tối
            đa 15 phút trong bộ nhớ. Với Native Provider: Responses, ảnh/file,
            tool events và compact được chuyển nguyên tới upstream; khả năng
            thực tế phụ thuộc provider/model. Mẫu mặc định dùng HTTP; chỉ bật
            supports_websockets hoặc web_search sau khi kiểm chứng upstream. Âm
            thanh/realtime chưa triển khai.
          </p>
        </section>
        <section className={box}>
          <h2 className="font-semibold">Key đã tạo</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="text-xs text-[var(--muted-fg)]">
                  <th className="p-2">Tên / Key</th>
                  <th className="p-2">Tài khoản</th>
                  <th className="p-2">Hạn dùng</th>
                  <th className="p-2">Dùng gần nhất</th>
                  <th className="p-2">Trạng thái</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data?.keys.map((key) => {
                  const expired = Boolean(
                    key.expiresAt && new Date(key.expiresAt) <= new Date(),
                  );
                  return (
                    <tr
                      key={key.id}
                      className="border-t border-[var(--border)]"
                    >
                      <td className="p-2">
                        <div>{key.name}</div>
                        <code className="text-xs text-[var(--muted-fg)]">
                          {key.prefix}…
                        </code>
                      </td>
                      <td className="p-2 space-y-1">
                        {key.allowedAccounts.map((grant) => (
                          <div key={grant.accountId} className="text-xs">
                            {grant.account.label}
                            {grant.accountId === key.accountId
                              ? " (mặc định)"
                              : ""}
                          </div>
                        ))}
                        <div className="text-xs text-[var(--muted-fg)]">
                          {key.routingMode === "auto" ? "Tự động" : "Thủ công"}
                        </div>
                        {!key.revokedAt && me?.user.role !== "VIEWER" && (
                          <button
                            className="text-xs text-indigo-500 underline"
                            onClick={() => {
                              setError("");
                              setEditing({
                                id: key.id,
                                name: key.name,
                                accountId: key.accountId,
                                accountIds: key.allowedAccounts.map(
                                  (grant) => grant.accountId,
                                ),
                                routingMode: key.routingMode,
                              });
                            }}
                          >
                            Sửa tài khoản
                          </button>
                        )}
                      </td>
                      <td className="p-2 text-xs">
                        {key.expiresAt
                          ? new Date(key.expiresAt).toLocaleString()
                          : "Không hết hạn"}
                      </td>
                      <td className="p-2 text-xs">
                        {key.lastUsedAt
                          ? new Date(key.lastUsedAt).toLocaleString()
                          : "Chưa dùng"}
                      </td>
                      <td className="p-2">
                        {key.revokedAt
                          ? "Đã thu hồi"
                          : expired
                            ? "Hết hạn"
                            : "Hoạt động"}
                      </td>
                      <td className="p-2">
                        {!key.revokedAt && (
                          <button
                            className={button + " text-red-500"}
                            disabled={revoke.isPending}
                            onClick={() => revoke.mutate(key.id)}
                          >
                            Thu hồi
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {data?.keys.length === 0 && (
                  <tr>
                    <td
                      colSpan={6}
                      className="p-6 text-center text-[var(--muted-fg)]"
                    >
                      Chưa có API key.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
        {editing && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
            <section
              className={box + " w-full max-w-lg max-h-[85vh] overflow-y-auto"}
            >
              <h2 className="font-semibold">
                Tài khoản của key: {editing.name}
              </h2>
              {error && (
                <p role="alert" className="text-sm text-red-500">
                  {error}
                </p>
              )}
              {(
                accountData?.accounts.filter(
                  (account) => account.ownerId === me?.user.id,
                ) ?? []
              ).map((account) => {
                const selected = editing.accountIds.includes(account.id);
                const available =
                  !account.disabled &&
                  ["CONNECTED", "AVAILABLE"].includes(account.status);
                return (
                  <label
                    key={account.id}
                    className="flex items-center gap-2 text-sm"
                  >
                    <input
                      type="checkbox"
                      checked={selected}
                      disabled={!available && !selected}
                      onChange={(event) => {
                        const next = event.target.checked
                          ? [...editing.accountIds, account.id]
                          : editing.accountIds.filter(
                              (id) => id !== account.id,
                            );
                        setEditing({
                          ...editing,
                          accountIds: next,
                          accountId: next.includes(editing.accountId)
                            ? editing.accountId
                            : (next[0] ?? ""),
                        });
                      }}
                    />
                    {account.label}
                    {!available ? ` (${account.status})` : ""}
                  </label>
                );
              })}
              <label className="block space-y-1 text-xs">
                Tài khoản mặc định
                <select
                  className={input}
                  value={editing.accountId}
                  onChange={(event) =>
                    setEditing({ ...editing, accountId: event.target.value })
                  }
                >
                  <option value="">Chọn tài khoản</option>
                  {accountData?.accounts
                    .filter((account) =>
                      editing.accountIds.includes(account.id),
                    )
                    .map((account) => (
                      <option key={account.id} value={account.id}>
                        {account.label}
                      </option>
                    ))}
                </select>
              </label>
              <label className="block space-y-1 text-xs">
                Chế độ chọn tài khoản
                <select
                  className={input}
                  value={editing.routingMode}
                  onChange={(event) =>
                    setEditing({
                      ...editing,
                      routingMode: event.target.value as "manual" | "auto",
                    })
                  }
                >
                  <option value="manual">Thủ công</option>
                  <option value="auto">
                    Tự động + failover lỗi tạm thời trước nội dung
                  </option>
                </select>
              </label>
              <div className="flex gap-2">
                <button
                  className={button}
                  disabled={
                    !editing.accountIds.includes(editing.accountId) ||
                    updateAccounts.isPending
                  }
                  onClick={() => updateAccounts.mutate()}
                >
                  Lưu tài khoản
                </button>
                <button
                  className={button}
                  disabled={updateAccounts.isPending}
                  onClick={() => {
                    setEditing(null);
                    setError("");
                  }}
                >
                  Hủy
                </button>
              </div>
            </section>
          </div>
        )}
      </div>
    </DashboardShell>
  );
}
