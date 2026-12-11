import { lazy } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { useQuery } from '@tanstack/react-query';
import { Stage } from '../three/Stage';
import type { RelayStation } from '../three/SagaRelay';
import { apiFetch } from '../api';
import { ProtocolBadge } from './ProtocolBadge';
import { ErrorNote } from './ui';
import { dateTime, humanize } from '../format';

export type Step = {
  name: string; protocol: string; status: string; startedAt: string | null; finishedAt: string | null;
  error: string | null; compensated: boolean; detail: unknown;
};
export type Workflow = {
  id: string; type: string; status: string; patientId: string | null; alertId: number | null;
  context: Record<string, unknown>; correlationId: string | null; createdAt: string; updatedAt: string; steps: Step[];
};

const ADMISSION_PLAN: [string, string][] = [
  ['load_patient_profile', 'REST'], ['verify_apci_eligibility', 'SOAP'], ['request_prior_authorization', 'SOAP'],
  ['book_home_visit_and_equipment', 'REST'], ['provision_device', 'gRPC'], ['admit_to_virtual_bed', 'GraphQL'],
];

const SagaRelay = lazy(() => import('../three/SagaRelay').then((m) => ({ default: m.SagaRelay })));
const SHORT: Record<string, string> = {
  load_patient_profile: 'Profile', verify_apci_eligibility: 'Eligibility', request_prior_authorization: 'Authorisation',
  book_home_visit_and_equipment: 'Visit and kit', provision_device: 'Device', admit_to_virtual_bed: 'Virtual bed',
};
function stations(wf: Workflow): RelayStation[] {
  return ADMISSION_PLAN.map(([name, protocol]) => {
    const s = wf.steps.find((x) => x.name === name);
    const state: RelayStation['state'] = !s ? 'pending' : s.compensated ? 'compensated'
      : s.status === 'RUNNING' ? 'running' : s.status === 'DONE' ? 'done' : 'failed';
    return { key: name, protocol, short: SHORT[name], state };
  });
}

const LABEL: Record<string, string> = {
  load_patient_profile: 'Load patient profile from the care portal',
  verify_apci_eligibility: 'Check CNAM chronic-disease (APCI) eligibility',
  request_prior_authorization: 'Request CNAM prior authorisation',
  book_home_visit_and_equipment: 'Book the first nurse visit and equipment deliveries',
  provision_device: 'Provision the home monitoring device',
  admit_to_virtual_bed: 'Assign a virtual bed on the ward',
  receive_alert: 'Receive the alert from telemetry',
  get_latest_vitals: 'Read the latest vital signs',
  absorb_repeat_alert: 'Repeat alert absorbed into this escalation',
  superseded_by_alert: 'Superseded by a more severe alert',
  L2_book_urgent_care: 'Level 2: book an urgent home visit',
  L3_emergency_transport_authorization: 'Level 3: CNAM emergency transport cover',
  L3_dispatch_ambulance: 'Level 3: dispatch the ambulance',
  L1_intervention_sheet: 'Level 1: publish the intervention sheet to the ward',
  L2_intervention_sheet: 'Level 2: update the intervention sheet',
  L3_intervention_sheet: 'Level 3: update the intervention sheet',
  alert_acknowledged: 'Alert acknowledged by staff',
  alert_resolved: 'Alert resolved',
};
const label = (n: string) => LABEL[n] ?? humanize(n);

export const WF_STATUS: Record<string, string> = {
  RUNNING: 'Running', COMPLETED: 'Completed', REJECTED: 'Rejected by CNAM', COMPENSATED: 'Rolled back', FAILED: 'Failed',
};

const REASON: Record<string, string> = {
  DROITS_EXPIRES: "the patient's insurance rights have expired", NON_ELIGIBLE: 'the patient is not eligible',
};
function readableError(e: string) {
  const m = /^BusinessRejection: (.*)$/.exec(e);
  return m ? `CNAM refused: ${REASON[m[1]] ?? m[1].toLowerCase().replace(/_/g, ' ')}` : e;
}

function duration(s: Step) {
  if (!s.startedAt || !s.finishedAt) return '';
  const ms = +new Date(s.finishedAt) - +new Date(s.startedAt);
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

function summary(detail: unknown): string | null {
  if (!detail || typeof detail !== 'object') return null;
  const d = detail as Record<string, unknown>;
  const parts: string[] = [];
  if ('eligible' in d) parts.push(d.eligible ? 'eligible' : 'not eligible');
  if (d.tauxPriseEnCharge != null) parts.push(`${d.tauxPriseEnCharge}% coverage`);
  if (d.numeroAccord) parts.push(`authorisation ${d.numeroAccord}`);
  if (d.statut) parts.push(String(d.statut).toLowerCase());
  if (d.tauxApplique != null) parts.push(`rate ${d.tauxApplique}%`);
  if (d.montantPrisEnCharge) parts.push(`${Number(d.montantPrisEnCharge).toFixed(3)} TND covered`);
  if (d.device_id || d.deviceId) parts.push(`device ${String(d.device_id ?? d.deviceId).slice(0, 8)}`);
  if (d.bedNumber != null) parts.push(`bed ${d.bedNumber}`);
  if (d.code && d.pathology) parts.push(`${d.code}, ${humanize(String(d.pathology).toLowerCase())}`);
  if (d.type && d.status) parts.push(`${humanize(String(d.type).toLowerCase())} ${String(d.status).toLowerCase()}`);
  if (d.news2Total != null && d.risk) parts.push(`NEWS2 ${d.news2Total}`);
  return parts.length ? parts.join(', ') : null;
}

const MARK: Record<string, { sym: string; cls: string; text: string }> = {
  DONE: { sym: '✓', cls: 'bg-ink text-white', text: 'Done' },
  FAILED: { sym: '✕', cls: 'bg-risk-high text-white', text: 'Failed' },
  REJECTED: { sym: '✕', cls: 'bg-risk-high text-white', text: 'Rejected' },
  RUNNING: { sym: '…', cls: 'border-2 border-ink text-ink', text: 'Running' },
  PENDING: { sym: '', cls: 'border-2 border-rule', text: 'Not started' },
};

export function SagaTimeline({ id }: { id: string }) {
  const calm = useReducedMotion();
  const q = useQuery({
    queryKey: ['workflow', id],
    queryFn: () => apiFetch<Workflow>(`/api/v1/workflows/${id}`),
    refetchInterval: (query) => (query.state.data?.status === 'RUNNING' ? 1000 : false),
  });
  if (q.error) return <ErrorNote error={q.error} />;
  const wf = q.data;
  if (!wf) return <p className="text-muted">Loading the workflow…</p>;

  const started = new Set(wf.steps.map((s) => s.name));
  const pending = wf.type === 'AdmissionHAD' && wf.status === 'RUNNING'
    ? ADMISSION_PLAN.filter(([n]) => !started.has(n)) : [];
  const rows: (Step & { pending?: boolean })[] = [
    ...wf.steps,
    ...pending.map(([name, protocol]) => ({ name, protocol, status: 'PENDING', startedAt: null, finishedAt: null, error: null, compensated: false, detail: null, pending: true })),
  ];

  return (
    <div>
      <div className="flex flex-wrap items-baseline gap-x-4 mb-3">
        <h3 className="text-lg font-bold">{WF_STATUS[wf.status] ?? wf.status}</h3>
        <span className="text-sm text-muted">{wf.type === 'AdmissionHAD' ? 'Admission' : 'Deterioration escalation'} {wf.id}, started {dateTime(wf.createdAt)}</span>
        {wf.correlationId && <span className="text-xs text-muted">Request ID {wf.correlationId}</span>}
      </div>
      {wf.type === 'AdmissionHAD' && (
        <div className="mb-4 rounded-xl overflow-hidden bg-night">
          <Stage className="h-[170px] sm:h-[210px] w-full bg-night">
            <SagaRelay stations={stations(wf)} className="h-[170px] sm:h-[210px] w-full" />
          </Stage>
          <p className="px-4 py-2 text-xs text-white/60 border-t border-white/10">
            Each pylon is one call to another service, coloured by its protocol. The light moves forward as steps succeed
            {wf.status === 'COMPENSATED' ? ' and ran back through the steps that were rolled back.' : '.'}
          </p>
        </div>
      )}
      <ol className="relative">
        {rows.map((s, i) => {
          const m = MARK[s.status] ?? MARK.DONE;
          const sum = summary(s.detail);
          return (
            <motion.li key={`${s.name}-${i}`} className="grid grid-cols-[2rem_1fr] gap-3 pb-4 relative"
              initial={calm ? false : { opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }}
              transition={{ delay: Math.min(i, 8) * 0.05, duration: 0.35, ease: 'easeOut' }}>
              {i < rows.length - 1 && <span className="absolute left-[0.95rem] top-8 bottom-0 w-px bg-rule" aria-hidden />}
              <span className={`w-8 h-8 grid place-items-center font-bold rounded-full ${m.cls}`} aria-label={m.text}>{m.sym || i + 1}</span>
              <div className={s.pending ? 'text-muted' : ''}>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <ProtocolBadge protocol={s.protocol} />
                  <span className="font-bold">{label(s.name)}</span>
                  {s.compensated && <span className="text-sm border border-ink px-1.5">Rolled back</span>}
                  <span className="num text-sm text-muted ml-auto">{duration(s)}</span>
                </div>
                {sum && <p className="text-sm mt-0.5">{sum}</p>}
                {s.error && <p className="text-sm mt-0.5 text-risk-high">{readableError(s.error)}</p>}
                {s.detail != null && (
                  <details className="text-xs mt-1">
                    <summary className="cursor-pointer text-muted">Response</summary>
                    <pre className="mt-1 p-2 bg-ground overflow-x-auto">{JSON.stringify(s.detail, null, 2)}</pre>
                  </details>
                )}
              </div>
            </motion.li>
          );
        })}
      </ol>
    </div>
  );
}
