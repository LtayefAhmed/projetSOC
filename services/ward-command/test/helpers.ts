import { vi } from 'vitest';
import { graphql } from 'graphql';
import { buildExecutableSchema } from '../src/schema.js';
import { MemoryRepo } from '../src/repo/memory.js';
import { createContext } from '../src/context.js';
import { PubSub } from '../src/pubsub.js';
import type { PatientProfile, User, VitalSnapshot } from '../src/domain.js';
import type { PortalClient } from '../src/portal.js';
import type { TelemetryClientLike, RawAlert } from '../src/telemetry.js';

export const PIDS = Array.from({ length: 12 }, (_, i) => `a0000000-0000-4000-8000-0000000000${String(i + 1).padStart(2, '0')}`);

export function profile(id: string, pathology: PatientProfile['pathology'] = 'HEART_FAILURE'): PatientProfile {
  const n = PIDS.indexOf(id) + 1;
  return {
    id, code: `P${String(n).padStart(2, '0')}`, firstName: `First${n}`, lastName: `Last${n}`, birthDate: '1950-01-01',
    pathology, codeAPCI: null, matriculeAssure: '10000000-00', phone: null, address: null,
  };
}

export function fakePortal(pathologies: Record<string, PatientProfile['pathology']> = {}) {
  const portal: PortalClient = {
    getPatientsByIds: vi.fn(async (ids: readonly string[]) => ids.map((id) => profile(id, pathologies[id] ?? 'HEART_FAILURE'))),
    getMedicationPlan: vi.fn(async () => [{ id: 'm1', drug: 'Furosemide', dose: '40 mg', times: ['08:00'] }]),
    getAdherence: vi.fn(async () => ({ windowDays: 7, expected: 7, taken: 6, rate: 0.857 })),
    getInterventions: vi.fn(async () => []),
  };
  return portal;
}

export function fakeTelemetry() {
  const acked: RawAlert[] = [];
  const telemetry: TelemetryClientLike = {
    subscribeAlerts: vi.fn(),
    subscribeVitals: vi.fn(),
    acknowledgeAlert: vi.fn(async ({ alert_id, user_id }) => {
      const a: RawAlert = {
        alert_id: String(alert_id), patient_id: PIDS[0], device_id: 'd1', type: 'NEWS2_HIGH', status: 'ACKNOWLEDGED',
        raised_at: { seconds: '1700000000', nanos: 0 }, news2: { total: 8, risk: 'HIGH', breakdown: {} }, detail: '',
        fall_movement_after: false, acknowledged_by: user_id, event_seq: '99',
      };
      acked.push(a);
      return a;
    }),
    decommissionDevice: vi.fn(async ({ device_id }: { device_id: string }) => ({ device_id, status: 'DECOMMISSIONED' })),
  } as unknown as TelemetryClientLike;
  return { telemetry, acked };
}

export function snapshot(patientId: string, news2Total: number, risk: VitalSnapshot['news2Risk'], atMs = Date.now()): VitalSnapshot {
  return {
    patientId, deviceId: `dev-${patientId}`, at: new Date(atMs).toISOString(), heartRate: 80, respRate: 16, spo2: 97,
    onOxygen: false, systolicBp: 125, temperature: 36.8, consciousness: 'ALERT', glucose: null,
    news2Total, news2Risk: risk, news2Breakdown: { pulse: 0 },
  };
}

export async function seededRepo(admitted = 8) {
  const repo = new MemoryRepo();
  await repo.ensureWard({ id: 'ward-cardio', name: 'HAD Cardiology', capacity: 8 });
  await repo.ensureWard({ id: 'ward-pneumo', name: 'HAD Pulmonology', capacity: 8 });
  for (let i = 0; i < admitted; i++) {
    await repo.admit({ patientId: PIDS[i], wardId: i < 4 ? 'ward-cardio' : 'ward-pneumo', deviceId: `dev-${PIDS[i]}`, workflowId: `seed-${i}` });
  }
  return repo;
}

export function user(...roles: string[]): User {
  return { id: `${roles[0]}1`, roles, patientId: null };
}

export async function run(opts: {
  query: string; variables?: Record<string, unknown>; user: User | null; repo: MemoryRepo;
  portal?: PortalClient; telemetry?: TelemetryClientLike; pubsub?: PubSub;
}) {
  const schema = buildExecutableSchema();
  const contextValue = createContext({
    user: opts.user, repo: opts.repo, portal: opts.portal ?? fakePortal(), telemetry: opts.telemetry ?? fakeTelemetry().telemetry,
    pubsub: opts.pubsub ?? new PubSub(), authHeaders: {},
  });
  return graphql({ schema, source: opts.query, variableValues: opts.variables, contextValue });
}
