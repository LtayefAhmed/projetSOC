import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { TelemetryFeed } from '../src/feeds/telemetryFeed.js';
import { MemoryRepo } from '../src/repo/memory.js';
import { PubSub } from '../src/pubsub.js';
import type { RawAlert, TelemetryClientLike } from '../src/telemetry.js';
import { PIDS } from './helpers.js';

class FakeStream extends EventEmitter {
  cancelled = false;
  cancel() { this.cancelled = true; }
}

function raw(alertId: number, seq: number, status: RawAlert['status'] = 'OPEN'): RawAlert {
  return {
    alert_id: String(alertId), patient_id: PIDS[0], device_id: 'd1', type: 'NEWS2_HIGH', status,
    raised_at: { seconds: '1700000000', nanos: 0 }, news2: { total: 8, risk: 'HIGH', breakdown: { pulse: 3 } },
    detail: 'NEWS2 8', fall_movement_after: false, acknowledged_by: status === 'ACKNOWLEDGED' ? 'nurse1' : '', event_seq: String(seq),
  };
}

const tick = () => new Promise((r) => setTimeout(r, 5));

describe('TelemetryFeed', () => {
  it('upserts alerts, publishes raised vs updated, and persists the cursor', async () => {
    const repo = new MemoryRepo();
    const pubsub = new PubSub();
    const topics: string[] = [];
    pubsub.onPublish = (t) => topics.push(t);
    const streams: FakeStream[] = [];
    const client = {
      subscribeAlerts: vi.fn(() => { const s = new FakeStream(); streams.push(s); return s; }),
      subscribeVitals: vi.fn(() => new FakeStream()),
      acknowledgeAlert: vi.fn(),
    } as unknown as TelemetryClientLike;
    const feed = new TelemetryFeed({ client, repo, pubsub, minBackoffMs: 1, maxBackoffMs: 5 });
    await feed.start();
    streams[0].emit('data', raw(1, 1));
    streams[0].emit('data', raw(1, 2, 'ACKNOWLEDGED'));
    await tick();
    expect(topics.filter((t) => t === 'ALERT_RAISED')).toHaveLength(1);
    expect(topics.filter((t) => t === 'ALERT_UPDATED')).toHaveLength(1);
    expect((await repo.getAlert('1'))!.status).toBe('ACKNOWLEDGED');
    expect(await repo.getCursor('alerts')).toBe(2);
    feed.stop();
  });

  it('reconnects with since_event_seq = last persisted cursor after an error', async () => {
    const repo = new MemoryRepo();
    const streams: FakeStream[] = [];
    const client = {
      subscribeAlerts: vi.fn(() => { const s = new FakeStream(); streams.push(s); return s; }),
      subscribeVitals: vi.fn(() => new FakeStream()),
      acknowledgeAlert: vi.fn(),
    } as unknown as TelemetryClientLike;
    const feed = new TelemetryFeed({ client, repo, pubsub: new PubSub(), minBackoffMs: 1, maxBackoffMs: 5 });
    await feed.start();
    streams[0].emit('data', raw(3, 7));
    await tick();
    streams[0].emit('error', new Error('UNAVAILABLE'));
    await new Promise((r) => setTimeout(r, 30));
    expect(client.subscribeAlerts).toHaveBeenCalledTimes(2);
    expect((client.subscribeAlerts as any).mock.calls[1][0]).toEqual({ since_event_seq: '7' });
    feed.stop();
  });

  it('re-resolves the telemetry address before every (re)connect', async () => {
    const repo = new MemoryRepo();
    const streams: FakeStream[] = [];
    const client = {
      refresh: vi.fn(async () => undefined),
      subscribeAlerts: vi.fn(() => { const s = new FakeStream(); streams.push(s); return s; }),
      subscribeVitals: vi.fn(() => new FakeStream()),
      acknowledgeAlert: vi.fn(),
    } as unknown as TelemetryClientLike & { refresh: ReturnType<typeof vi.fn> };
    const feed = new TelemetryFeed({ client, repo, pubsub: new PubSub(), minBackoffMs: 1, maxBackoffMs: 5 });
    await feed.start();
    await tick();
    const before = client.refresh.mock.calls.length;
    streams[0].emit('error', new Error('UNAVAILABLE'));   // telemetry container recreated with a new address
    await new Promise((r) => setTimeout(r, 30));
    expect(client.subscribeAlerts).toHaveBeenCalledTimes(2);
    expect(client.refresh.mock.calls.length).toBeGreaterThan(before);
    feed.stop();
  });

  it('stores vitals snapshots and publishes vitals updates', async () => {
    const repo = new MemoryRepo();
    const pubsub = new PubSub();
    const topics: string[] = [];
    pubsub.onPublish = (t) => topics.push(t);
    const vitals = new FakeStream();
    const client = {
      subscribeAlerts: vi.fn(() => new FakeStream()),
      subscribeVitals: vi.fn(() => vitals),
      acknowledgeAlert: vi.fn(),
    } as unknown as TelemetryClientLike;
    const feed = new TelemetryFeed({ client, repo, pubsub, minBackoffMs: 1, maxBackoffMs: 5 });
    await feed.start();
    vitals.emit('data', {
      patient_id: PIDS[0], device_id: 'd1',
      sample: { device_id: 'd1', ts: { seconds: '1700000000', nanos: 0 }, heart_rate: 120, resp_rate: 24, spo2: 92, on_oxygen: false, systolic_bp: 98, temperature: 38.5, consciousness: 'ALERT', glucose_g_l: undefined },
      news2: { total: 9, risk: 'HIGH', breakdown: { pulse: 2 } },
    });
    await tick();
    const v = await repo.latestVitals(PIDS[0]);
    expect(v?.news2Total).toBe(9);
    expect(v?.news2Risk).toBe('HIGH');
    expect(topics).toContain('VITALS_UPDATED');
    feed.stop();
  });
});
