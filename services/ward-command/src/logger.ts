import { AsyncLocalStorage } from 'node:async_hooks';

export const requestContext = new AsyncLocalStorage<{ requestId: string }>();

type Level = 'debug' | 'info' | 'warn' | 'error';
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const MIN = ORDER[(process.env.LOG_LEVEL as Level) ?? 'info'] ?? 20;

/** One JSON object per line: ts, level, service, request_id, msg (+ extra fields). */
export function log(level: Level, msg: string, extra: Record<string, unknown> = {}) {
  if (ORDER[level] < MIN || process.env.VITEST) return;
  const line = { ts: new Date().toISOString(), level, service: 'ward-command', request_id: requestContext.getStore()?.requestId ?? null, msg, ...extra };
  (level === 'error' ? process.stderr : process.stdout).write(JSON.stringify(line) + '\n');
}
