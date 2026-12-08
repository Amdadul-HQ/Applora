export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

type Options = { method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; body?: unknown; form?: FormData };

const PUBLIC_PAGES = ["/", "/login", "/register", "/forgot-password", "/reset-password"];

/** The session ended (expired, or signed out in another tab): go to login and come back to this exact page afterwards. */
function sendToLogin() {
  if (typeof window === "undefined" || PUBLIC_PAGES.includes(window.location.pathname)) return;
  const here = window.location.pathname + window.location.search;
  window.location.assign(`/login?next=${encodeURIComponent(here)}`);
}

/** Calls the backend through the same-origin /api proxy. */
export async function api<T = unknown>(path: string, opts: Options = {}): Promise<T> {
  const headers: Record<string, string> = { "x-requested-with": "Applora" };
  let body: BodyInit | undefined;
  if (opts.form) body = opts.form;
  else if (opts.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(opts.body);
  }
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method: opts.method ?? (body ? "POST" : "GET"),
      headers,
      body,
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    throw new ApiError(0, "network", "Can't reach Applora. Check your internet connection and try again.");
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith("/auth/")) sendToLogin();
    const fallback =
      res.status >= 500
        ? "Applora is having trouble right now. Try again in a moment."
        : `That didn't work (error ${res.status}). Try again.`;
    throw new ApiError(res.status, data?.error?.code ?? "error", data?.error?.message ?? fallback);
  }
  return data as T;
}

export const fetcher = <T>(path: string) => api<T>(path);

export const errorMessage = (err: unknown) => (err instanceof Error ? err.message : "Something went wrong.");

/** Sends a browser crash to the server's error log (shown on the admin page). Never throws. */
export function reportClientError(error: Error & { digest?: string }) {
  if (typeof window === "undefined") return;
  void fetch("/api/client-errors", {
    method: "POST",
    headers: { "content-type": "application/json", "x-requested-with": "Applora" },
    credentials: "same-origin",
    body: JSON.stringify({
      message: String(error.message || "Unknown error").slice(0, 2000),
      stack: error.stack?.slice(0, 8000),
      path: window.location.pathname,
      digest: error.digest,
    }),
  }).catch(() => undefined);
}
