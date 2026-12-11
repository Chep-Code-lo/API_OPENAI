'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  BarChart3,
  Bot,
  Cpu,
  FileText,
  KeyRound,
  LayoutDashboard,
  ListChecks,
  LogOut,
  Menu,
  Moon,
  Plug,
  Settings,
  Sun,
  Terminal,
  Users,
  X,
} from 'lucide-react';
import { useState } from 'react';
import { cn } from '@nexus/ui';
import { apiFetch } from '@/lib/api';
import { useTheme } from './providers';

const NAV_ITEMS = [
  { href: '/', label: 'Overview', icon: LayoutDashboard },
  { href: '/accounts', label: 'Accounts', icon: KeyRound },
  { href: '/api-keys', label: 'API Keys', icon: KeyRound },
  { href: '/providers', label: 'Native Providers', icon: Cpu },
  { href: '/mcp-management', label: 'MCP Management', icon: Plug },
  { href: '/sessions', label: 'Codex Sessions', icon: Terminal },
  { href: '/models', label: 'Models', icon: Cpu },
  { href: '/playground', label: 'Playground', icon: Bot },
  { href: '/queue', label: 'Request Queue', icon: ListChecks },
  { href: '/analytics', label: 'Usage Analytics', icon: BarChart3 },
  { href: '/logs', label: 'Request Logs', icon: FileText },
  { href: '/team', label: 'Team', icon: Users },
  { href: '/settings', label: 'Settings', icon: Settings },
  { href: '/health', label: 'System Health', icon: Activity },
];

export function DashboardShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { theme, toggleTheme } = useTheme();
  const [mobileOpen, setMobileOpen] = useState(false);

  const { data: meData, isLoading } = useQuery({
    queryKey: ['auth-me'],
    queryFn: () => apiFetch<{ user: { id: string; name: string; email: string; role: string } }>('/api/v1/auth/me'),
    retry: false,
  });

  if (!isLoading && !meData?.user) {
    router.replace('/login');
    return null;
  }

  const handleLogout = async () => {
    await apiFetch('/api/v1/auth/logout', { method: 'POST' }).catch(() => {});
    queryClient.clear();
    router.replace('/login');
  };

  return (
    <div className="min-h-screen flex bg-[var(--bg)] text-[var(--fg)]">
      {/* Desktop Sidebar */}
      <aside className="hidden md:flex md:w-64 md:flex-col border-r border-[var(--border)] bg-[var(--card)]">
        <div className="h-14 flex items-center gap-2.5 px-5 border-b border-[var(--border)]">
          <div className="h-7 w-7 rounded-md bg-indigo-600 flex items-center justify-center text-white font-semibold text-sm">
            N
          </div>
          <div className="leading-tight">
            <div className="text-sm font-semibold tracking-tight">Nexus Codex</div>
            <div className="text-[11px] text-[var(--muted-fg)]">Gateway Console</div>
          </div>
        </div>

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = pathname === item.href;
            return (
              <Link
                key={item.href}
                href={item.href}
                className={cn(
                  'flex items-center gap-2.5 px-3 py-2 rounded-md text-sm transition-colors',
                  active
                    ? 'bg-indigo-600/10 text-indigo-500 font-medium'
                    : 'text-[var(--muted-fg)] hover:text-[var(--fg)] hover:bg-[var(--muted)]',
                )}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>

        <div className="p-3 border-t border-[var(--border)] space-y-2">
          {meData?.user && (
            <div className="px-2 py-1.5 rounded-md bg-[var(--muted)]">
              <div className="text-xs font-medium truncate">{meData.user.name}</div>
              <div className="text-[11px] text-[var(--muted-fg)] truncate">
                {meData.user.email} · {meData.user.role}
              </div>
            </div>
          )}
          <div className="flex items-center gap-2">
            <button
              onClick={toggleTheme}
              className="flex-1 flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-md border border-[var(--border)] text-xs hover:bg-[var(--muted)] transition-colors"
              aria-label="Toggle theme"
            >
              {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
              <span>{theme === 'dark' ? 'Light' : 'Dark'}</span>
            </button>
            <button
              onClick={handleLogout}
              className="flex-1 flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-md border border-[var(--border)] text-xs text-red-500 hover:bg-red-500/10 transition-colors"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Sign out</span>
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile Header + Drawer */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="md:hidden h-14 flex items-center justify-between px-4 border-b border-[var(--border)] bg-[var(--card)]">
          <div className="flex items-center gap-2">
            <div className="h-6 w-6 rounded bg-indigo-600 flex items-center justify-center text-white text-xs font-semibold">
              N
            </div>
            <span className="text-sm font-semibold">Nexus Codex Gateway</span>
          </div>
          <button
            onClick={() => setMobileOpen(!mobileOpen)}
            className="p-2 rounded-md border border-[var(--border)]"
            aria-label="Toggle menu"
          >
            {mobileOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
          </button>
        </header>

        {mobileOpen && (
          <div className="md:hidden border-b border-[var(--border)] bg-[var(--card)] p-3 space-y-1">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={() => setMobileOpen(false)}
                  className="flex items-center gap-2.5 px-3 py-2 rounded-md text-sm hover:bg-[var(--muted)]"
                >
                  <Icon className="h-4 w-4" />
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </div>
        )}

        <main className="flex-1 p-4 md:p-8 max-w-7xl w-full mx-auto">{children}</main>
      </div>
    </div>
  );
}

