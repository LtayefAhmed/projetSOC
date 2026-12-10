import { authHeaders } from './auth';
import { config } from './config';

export class ApiError extends Error {
  constructor(public status: number, public title: string, public detail: string, public requestId?: string) {
    super(detail || title);
  }
}

/** fetch against the gateway with auth + a fresh X-Request-ID; parses problem+json errors into ApiError. */
export async function apiFetch<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
  const requestId = crypto.randomUUID();
  const headers = new Headers(init.headers);
  for (const [k, v] of Object.entries(authHeaders())) headers.set(k, v);
  headers.set('X-Request-ID', requestId);
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  let res: Response;
  try {
    res = await fetch(`${config.apiUrl}${path}`, { ...init, headers });
  } catch {
    throw new ApiError(0, 'Gateway unreachable', `Could not reach the API gateway at ${config.apiUrl}.`, requestId);
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  const body = text ? safeJson(text) : undefined;
  if (!res.ok) {
    const p = (body ?? {}) as { title?: string; detail?: unknown; message?: string };
    const detail = typeof p.detail === 'string' ? p.detail : p.message ?? text.slice(0, 200);
    throw new ApiError(res.status, p.title ?? res.statusText, detail, res.headers.get('X-Request-ID') ?? requestId);
  }
  return body as T;
}

function safeJson(t: string): unknown {
  try { return JSON.parse(t); } catch { return t; }
}

export const postJson = <T,>(path: string, body: unknown, extra: HeadersInit = {}) =>
  apiFetch<T>(path, { method: 'POST', body: JSON.stringify(body), headers: extra });

export type Page<T> = { items: T[]; total: number; limit: number; offset: number };
