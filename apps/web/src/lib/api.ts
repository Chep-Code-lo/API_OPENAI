export const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? "";

export interface ApiError {
  code: string;
  message: string;
  requestId?: string;
  retryable?: boolean;
  suggestedAction?: string;
}

export async function apiFetch<T>(
  path: string,
  init?: RequestInit,
): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    credentials: "include",
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...(init?.headers ?? {}),
    },
  });

  if (!res.ok) {
    let payload: ApiError = {
      code: "HTTP_ERROR",
      message: `Request failed with status ${res.status}`,
    };
    try {
      payload = (await res.json()) as ApiError;
    } catch {
      // ignore non-json error
    }
    const err = new Error(payload.message) as Error & {
      apiError?: ApiError;
      status?: number;
    };
    err.apiError = payload;
    err.status = res.status;
    throw err;
  }

  return (await res.json()) as T;
}
