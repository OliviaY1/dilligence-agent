import { getToken } from "@clerk/react";
import { apiUrl } from "@higgs/api";

// Prefixes /api paths with the deployed backend's host (VITE_API_URL), if any.
export { apiUrl };

/**
 * fetch(apiUrl(path)) as the signed-in consultant. The backend is on another
 * domain, so the Clerk session token goes in the Authorization header, not a cookie.
 */
export async function authFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  const token = await getToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  return fetch(apiUrl(path), { ...init, headers });
}

/** Calls onData with each `data:` line of a Server-Sent Events reply until the stream ends. */
export async function readEvents(res: Response, onData: (data: string) => void): Promise<void> {
  if (!res.body) return;
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    const events = (buf += value).split("\n\n");
    buf = events.pop() ?? "";
    for (const ev of events)
      for (const line of ev.split("\n")) if (line.startsWith("data: ")) onData(line.slice(6));
  }
}

/**
 * Read a JSON reply from the backend (repo root `npm run dev`, reached through
 * the dashboard's /api proxy). An empty or non-JSON reply means the backend did
 * not answer — it is not running, crashed, or was restarting — so say that
 * instead of a bare "Unexpected end of JSON input".
 */
export async function readBackendJson<T>(res: Response): Promise<T> {
  const text = await res.text();
  if (!text.trim()) {
    throw new Error(
      `The backend sent no reply (HTTP ${res.status}). Check that \`npm run dev\` is running at the repo root and look at its terminal for errors; if it just restarted, try again.`,
    );
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(
      `The backend sent a reply that is not JSON (HTTP ${res.status}): ${text.slice(0, 200)}`,
    );
  }
}
