import { afterEach, describe, expect, it, vi } from 'vitest';
import { HttpPortalClient } from '../src/portal.js';

afterEach(() => vi.unstubAllGlobals());

describe('HttpPortalClient.getPatientsByIds', () => {
  it('uses one ?ids= batch call within care-portal limits and maps missing ids to null', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      urls.push(url);
      return new Response(JSON.stringify({ items: [{ id: 'a', code: 'P01' }], total: 1, limit: 200, offset: 0 }), { status: 200 });
    }));
    const client = new HttpPortalClient(async () => 'http://portal:8000');
    const res = await client.getPatientsByIds(['a', 'b'], {});
    expect(urls).toHaveLength(1);
    const u = new URL(urls[0]);
    expect(u.searchParams.get('ids')).toBe('a,b');
    expect(Number(u.searchParams.get('limit'))).toBeLessThanOrEqual(200);
    expect(res.map((p) => p?.code ?? null)).toEqual(['P01', null]);
  });
});
