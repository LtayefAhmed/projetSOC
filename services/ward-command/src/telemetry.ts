import path from 'node:path';
import fs from 'node:fs';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import type { Alert, RiskLevel, VitalSnapshot } from './domain.js';

/** Raw proto shapes as produced by proto-loader with { keepCase, longs: String, enums: String, defaults }. */
export interface RawTimestamp { seconds: string; nanos: number }
export interface RawNews2 { total: number; risk: string; breakdown: Record<string, number> }
export interface RawAlert {
  alert_id: string; patient_id: string; device_id: string; type: string; status: 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED' | string;
  raised_at: RawTimestamp | null; news2: RawNews2 | null; detail: string; fall_movement_after: boolean; acknowledged_by: string; event_seq: string;
}
export interface RawSample {
  device_id: string; ts: RawTimestamp | null; heart_rate: number; resp_rate: number; spo2: number; on_oxygen: boolean;
  systolic_bp: number; temperature: number; consciousness: string; glucose_g_l?: number | null;
}
export interface RawVitalsSnapshot { patient_id: string; device_id: string; sample: RawSample | null; news2: RawNews2 | null }

export interface StreamLike<T> {
  on(event: 'data', cb: (v: T) => void): unknown;
  on(event: 'error', cb: (e: Error) => void): unknown;
  on(event: 'end', cb: () => void): unknown;
  cancel(): void;
}

export interface TelemetryClientLike {
  subscribeAlerts(req: { since_event_seq: string }): StreamLike<RawAlert>;
  subscribeVitals(req: { patient_ids: string[] }): StreamLike<RawVitalsSnapshot>;
  acknowledgeAlert(req: { alert_id: string; user_id: string }): Promise<RawAlert>;
  decommissionDevice(req: { device_id: string }): Promise<unknown>;
  /** Re-resolve the service address (Consul) and reconnect if it moved. Optional for fakes. */
  refresh?(): Promise<void>;
}

export const tsToIso = (t: RawTimestamp | null | undefined) =>
  t ? new Date(Number(t.seconds) * 1000 + Math.floor((t.nanos ?? 0) / 1e6)).toISOString() : new Date().toISOString();

const RISKS: RiskLevel[] = ['LOW', 'LOW_MEDIUM', 'MEDIUM', 'HIGH'];
export const toRisk = (r: string | undefined): RiskLevel => (RISKS.includes(r as RiskLevel) ? (r as RiskLevel) : 'UNKNOWN');

export function mapAlert(a: RawAlert, wardId: string | null): Alert {
  return {
    id: String(a.alert_id), patientId: a.patient_id, deviceId: a.device_id, type: a.type,
    status: (['OPEN', 'ACKNOWLEDGED', 'RESOLVED'].includes(a.status) ? a.status : 'OPEN') as Alert['status'],
    raisedAt: tsToIso(a.raised_at), news2Total: a.news2 ? a.news2.total : null, detail: a.detail ?? '',
    acknowledgedBy: a.acknowledged_by || null, escalationLevel: 0, wardId,
  };
}

export function mapSnapshot(v: RawVitalsSnapshot): VitalSnapshot | null {
  if (!v.sample) return null;
  const s = v.sample;
  return {
    patientId: v.patient_id, deviceId: v.device_id, at: tsToIso(s.ts), heartRate: s.heart_rate, respRate: s.resp_rate, spo2: s.spo2,
    onOxygen: !!s.on_oxygen, systolicBp: s.systolic_bp, temperature: s.temperature, consciousness: s.consciousness || 'ALERT',
    glucose: s.glucose_g_l ?? null, news2Total: v.news2?.total ?? 0, news2Risk: toRisk(v.news2?.risk), news2Breakdown: v.news2?.breakdown ?? {},
  };
}

function findProto(): string {
  const candidates = [
    process.env.TELEMETRY_PROTO,
    '/contracts/proto/telemetry/v1/telemetry.proto',
    path.resolve(process.cwd(), '../../contracts/proto/telemetry/v1/telemetry.proto'),
  ].filter(Boolean) as string[];
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) throw new Error('telemetry.proto not found');
  return found;
}

/** grpc-js implementation. Follows the address Consul reports: `refresh()` runs before every stream (re)connect
 * and every unary call, so a recreated telemetry container is picked up without restarting ward-command. */
export class GrpcTelemetryClient implements TelemetryClientLike {
  private client: any;
  private readonly Service: any;
  target = '';

  constructor(private readonly resolveTarget: () => Promise<string>) {
    const def = protoLoader.loadSync(findProto(), { keepCase: true, longs: String, enums: String, defaults: true, oneofs: true });
    const pkg = grpc.loadPackageDefinition(def) as any;
    this.Service = pkg.hadconnect.telemetry.v1.TelemetryService;
  }

  async refresh() {
    const t = await this.resolveTarget();
    if (t === this.target && this.client) return;
    this.client?.close();
    this.client = new this.Service(t, grpc.credentials.createInsecure());
    this.target = t;
  }

  close() { this.client?.close(); }

  subscribeAlerts(req: { since_event_seq: string }) { return this.client.SubscribeAlerts(req) as StreamLike<RawAlert>; }
  subscribeVitals(req: { patient_ids: string[] }) { return this.client.SubscribeVitals(req) as StreamLike<RawVitalsSnapshot>; }

  private unary<T>(method: string, req: unknown, requestId?: string): Promise<T> {
    const md = new grpc.Metadata();
    if (requestId) md.set('x-request-id', requestId);
    return this.refresh().then(() => new Promise<T>((resolve, reject) =>
      this.client[method](req, md, { deadline: Date.now() + 3000 }, (err: Error | null, res: T) => (err ? reject(err) : resolve(res)))));
  }

  acknowledgeAlert(req: { alert_id: string; user_id: string }, requestId?: string): Promise<RawAlert> {
    return this.unary<RawAlert>('AcknowledgeAlert', req, requestId);
  }

  decommissionDevice(req: { device_id: string }, requestId?: string): Promise<unknown> {
    return this.unary('DecommissionDevice', req, requestId);
  }
}
