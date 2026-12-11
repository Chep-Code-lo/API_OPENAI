"use client";

import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { apiFetch } from "@/lib/api";
import { createContext, useContext, useEffect, useState } from "react";

type Theme = "dark" | "light";

const ThemeContext = createContext<{ theme: Theme; toggleTheme: () => void }>({
  theme: "dark",
  toggleTheme: () => {},
});

export function useTheme() {
  return useContext(ThemeContext);
}

export function Providers({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 30_000,
            gcTime: 300_000,
            refetchOnWindowFocus: false,
            retry: (count, error) =>
              count < 1 &&
              ![401, 403].includes(
                (error as Error & { status?: number }).status ?? 0,
              ),
          },
        },
      }),
  );

  const [theme, setTheme] = useState<Theme>("dark");

  useEffect(() => {
    const saved =
      (localStorage.getItem("nexus-theme") as Theme | null) ?? "dark";
    setTheme(saved);
    document.documentElement.classList.toggle("dark", saved === "dark");
  }, []);

  const toggleTheme = () => {
    setTheme((prev) => {
      const next = prev === "dark" ? "light" : "dark";
      localStorage.setItem("nexus-theme", next);
      document.documentElement.classList.toggle("dark", next === "dark");
      return next;
    });
  };

  return (
    <ThemeContext.Provider value={{ theme, toggleTheme }}>
      <QueryClientProvider client={queryClient}>
        <ManagementGate>{children}</ManagementGate>
      </QueryClientProvider>
    </ThemeContext.Provider>
  );
}

interface ManagementIdentity {
  user: { id: string; name: string; email: string; role: string };
  mode: string;
}
const IdentityContext = createContext<ManagementIdentity | null>(null);
export function useManagementIdentity() {
  return useContext(IdentityContext);
}
function ManagementGate({ children }: { children: React.ReactNode }) {
  const identity = useQuery({
    queryKey: ["auth-me"],
    queryFn: () => apiFetch<ManagementIdentity>("/api/v1/auth/me"),
    retry: false,
    staleTime: 60_000,
  });
  if (identity.isPending)
    return <main className="p-8">Verifying management access…</main>;
  if (!identity.data)
    return (
      <main className="p-8 space-y-3">
        <h1 className="text-xl font-semibold">Management access unavailable</h1>
        <p>
          Open the Dashboard through Cloudflare Access. For local development,
          connect directly through localhost. An existing active Owner must be
          configured.
        </p>
        <button
          onClick={() => void identity.refetch()}
          className="border rounded px-3 py-2"
        >
          Retry
        </button>
      </main>
    );
  return (
    <IdentityContext.Provider value={identity.data}>
      {children}
    </IdentityContext.Provider>
  );
}
