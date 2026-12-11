import type { Repo } from '../repo/types.js';
import type { PubSub } from '../pubsub.js';
import { mapAlert, mapSnapshot, type StreamLike, type TelemetryClientLike, type RawAlert, type RawVitalsSnapshot } from '../telemetry.js';
import { log } from '../logger.js';

export interface FeedDeps {
  client: TelemetryClientLike;
  repo: Repo;
  pubsub: PubSub;
  minBackoffMs?: number;
  maxBackoffMs?: number;
}

/**
 * Consumes telemetry's server streams and maintains the read model:
 * - SubscribeAlerts from the persisted event_seq cursor (replay, then live). New alert id -> ALERT_RAISED, otherwise ALERT_UPDATED.
 * - SubscribeVitals -> latest snapshot + 1 h history, VITALS_UPDATED, BED_UPDATED when the risk level changes.
 * Reconnects with exponential backoff (min..max) on error or end.
 */
export class TelemetryFeed {
  private stopped = false;
  private alertStream?: StreamLike<RawAlert>;
  private vitalsStream?: StreamLike<RawVitalsSnapshot>;
  private alertBackoff: number;
  private vitalsBackoff: number;
  private chain: Promise<void> = Promise.resolve();
  private timers = new Set<NodeJS.Timeout>();

  constructor(private deps: FeedDeps) {
    this.alertBackoff = this.min;
    this.vitalsBackoff = this.min;
  }

  private get min() { return this.deps.minBackoffMs ?? 1000; }
  private get max() { return this.deps.maxBackoffMs ?? 10_000; }

  async start() {
    this.stopped = false;
    await this.openAlerts();
    await this.openVitals();
  }

  stop() {
    this.stopped = true;
    for (const t of this.timers) clearTimeout(t);
    this.alertStream?.cancel();
    this.vitalsStream?.cancel();
  }

  private later(fn: () => void, ms: number) {
    const t = setTimeout(() => { this.timers.delete(t); fn(); }, ms);
    this.timers.add(t);
  }

  private async refreshClient() {
    try { await this.deps.client.refresh?.(); } catch (e) { log('warn', 'telemetry address refresh failed', { err: String(e) }); }
  }

  private async openAlerts() {
    if (this.stopped) return;
    await this.refreshClient();
    if (this.stopped) return;
    const since = await this.deps.repo.getCursor('alerts');
    const stream = this.deps.client.subscribeAlerts({ since_event_seq: String(since) });
    this.alertStream = stream;
    let failed = false;
    const reconnect = (why: string) => {
      if (failed || this.stopped) return;
      failed = true;
      log('warn', 'alert stream closed, reconnecting', { why, backoffMs: this.alertBackoff });
      const wait = this.alertBackoff;
      this.alertBackoff = Math.min(this.alertBackoff * 2, this.max);
      // let in-flight events persist the cursor before reconnecting
      this.later(() => { this.chain.then(() => this.openAlerts()); }, wait);
    };
    stream.on('data', (raw: RawAlert) => {
      this.alertBackoff = this.min;
      this.chain = this.chain.then(() => this.handleAlert(raw)).catch((e) => log('error', 'alert handling failed', { err: String(e) }));
    });
    stream.on('error', (e: Error) => reconnect(e.message));
    stream.on('end', () => reconnect('end'));
  }

  private async handleAlert(raw: RawAlert) {
    const { repo, pubsub } = this.deps;
    const adm = await repo.activeAdmissionForPatient(raw.patient_id);
    const { isNew, alert } = await repo.upsertAlert(mapAlert(raw, adm?.wardId ?? null));
    pubsub.publish(isNew ? 'ALERT_RAISED' : 'ALERT_UPDATED', alert);
    const seq = Number(raw.event_seq);
    if (seq > (await repo.getCursor('alerts'))) await repo.setCursor('alerts', seq);
  }

  private async openVitals() {
    if (this.stopped) return;
    await this.refreshClient();
    if (this.stopped) return;
    const stream = this.deps.client.subscribeVitals({ patient_ids: [] });
    this.vitalsStream = stream;
    let failed = false;
    const reconnect = () => {
      if (failed || this.stopped) return;
      failed = true;
      const wait = this.vitalsBackoff;
      this.vitalsBackoff = Math.min(this.vitalsBackoff * 2, this.max);
      this.later(() => { void this.openVitals(); }, wait);
    };
    stream.on('data', (raw: RawVitalsSnapshot) => {
      this.vitalsBackoff = this.min;
      this.handleVitals(raw).catch((e) => log('error', 'vitals handling failed', { err: String(e) }));
    });
    stream.on('error', reconnect);
    stream.on('end', reconnect);
  }

  private async handleVitals(raw: RawVitalsSnapshot) {
    const snap = mapSnapshot(raw);
    if (!snap) return;
    const { repo, pubsub } = this.deps;
    const prev = await repo.latestVitals(snap.patientId);
    await repo.upsertVitals(snap);
    pubsub.publish('VITALS_UPDATED', snap);
    if (prev?.news2Risk !== snap.news2Risk) {
      const adm = await repo.activeAdmissionForPatient(snap.patientId);
      if (adm) {
        const bed = (await repo.listBeds(adm.wardId)).find((b) => b.number === adm.bedNumber);
        if (bed) pubsub.publish('BED_UPDATED', bed);
      }
    }
  }
}
