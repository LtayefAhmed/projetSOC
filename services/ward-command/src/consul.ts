import os from 'node:os';
import { log } from './logger.js';

const CONSUL = process.env.CONSUL_HTTP_ADDR ?? 'http://consul:8500';

/** Self-register in Consul in the background (retry every 5 s, never throws). */
/** First non-internal IPv4 of this container: Consul DNS then answers A/SRV directly (no CNAME to Docker DNS), which Kong needs. */
function containerIp(): string {
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs ?? []) if (a.family === 'IPv4' && !a.internal) return a.address;
  }
  return os.hostname();
}

export function registerInBackground(name: string, port: number, tag: string) {
  const hostname = os.hostname();
  const host = containerIp();
  const body = {
    Name: name, ID: `${name}-${hostname}`, Address: host, Port: port, Tags: [tag],
    Check: { HTTP: `http://${host}:${port}/health`, Interval: '5s', Timeout: '2s', DeregisterCriticalServiceAfter: '1m' },
  };
  const attempt = async () => {
    try {
      const res = await fetch(`${CONSUL}/v1/agent/service/register`, { method: 'PUT', body: JSON.stringify(body), signal: AbortSignal.timeout(2000) });
      if (!res.ok) throw new Error(`consul ${res.status}`);
      log('info', 'registered in consul', { name, id: body.ID });
    } catch (e) {
      log('warn', 'consul registration failed, retrying in 5s', { err: String(e) });
      setTimeout(attempt, 5000).unref();
    }
  };
  void attempt();
  const deregister = () => fetch(`${CONSUL}/v1/agent/service/deregister/${body.ID}`, { method: 'PUT', signal: AbortSignal.timeout(1000) }).catch(() => undefined);
  return deregister;
}

const cache = new Map<string, { at: number; value: string }>();

/** Healthy instance "host:port" from Consul (10 s cache), falling back to the Docker DNS name. */
export async function resolve(name: string, defaultPort: number): Promise<string> {
  const hit = cache.get(name);
  if (hit && Date.now() - hit.at < 10_000) return hit.value;
  try {
    const res = await fetch(`${CONSUL}/v1/health/service/${name}?passing=true`, { signal: AbortSignal.timeout(1000) });
    const entries = (await res.json()) as { Service: { Address: string; Port: number } }[];
    if (entries.length) {
      const e = entries[Math.floor(Math.random() * entries.length)].Service;
      const value = `${e.Address}:${e.Port}`;
      cache.set(name, { at: Date.now(), value });
      return value;
    }
  } catch { /* fall back */ }
  return `${name}:${defaultPort}`;
}
