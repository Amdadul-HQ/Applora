/** fetch with a timeout that returns parsed JSON or throws with the response body. */
export async function fetchJson<T = unknown>(url: string, init: RequestInit = {}, timeoutMs = 20_000): Promise<T> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}: ${text.slice(0, 300)}`);
  return (text ? JSON.parse(text) : {}) as T;
}
