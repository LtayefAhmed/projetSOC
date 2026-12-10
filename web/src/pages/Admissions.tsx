import { useState } from 'react';
import { useQuery as useGql } from '@apollo/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch, type Page } from '../api';
import { AdmissionWizard, type PortalPatient } from '../components/AdmissionWizard';
import { SagaTimeline, WF_STATUS, type Workflow } from '../components/SagaTimeline';
import { ErrorNote, Panel } from '../components/ui';
import { ADMITTED } from '../gql';
import { dateTime } from '../format';

export function WorkflowList({ items, selected, onSelect, nameOf }: {
  items: Workflow[]; selected: string | null; onSelect: (id: string) => void; nameOf: (pid: string | null) => string;
}) {
  if (items.length === 0) return <p className="px-4 py-6 text-muted">Nothing has run yet.</p>;
  return (
    <ul className="divide-y divide-rule">
      {items.map((w) => (
        <li key={w.id}>
          <button onClick={() => onSelect(w.id)} aria-current={w.id === selected}
            className={`w-full text-left px-4 py-2 flex justify-between gap-3 hover:bg-hover ${w.id === selected ? 'bg-hover border-l-4 border-ink' : 'border-l-4 border-transparent'}`}>
            <span>
              <span className="font-bold">{nameOf(w.patientId)}</span>
              <span className="block text-xs text-muted">{dateTime(w.createdAt)}, {w.steps.length} steps</span>
            </span>
            <span className={`text-sm ${w.status === 'RUNNING' ? 'font-bold' : 'text-muted'}`}>{WF_STATUS[w.status] ?? w.status}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function usePatientNames() {
  const q = useQuery({ queryKey: ['portal-patients'], queryFn: () => apiFetch<Page<PortalPatient>>('/api/v1/patients?limit=200') });
  const byId = new Map((q.data?.items ?? []).map((p) => [p.id, p]));
  const nameOf = (pid: string | null) => {
    const p = pid ? byId.get(pid) : undefined;
    return p ? `${p.code}, ${p.firstName} ${p.lastName}` : pid ? pid.slice(0, 8) : 'Unknown patient';
  };
  return { patients: q.data?.items ?? [], byId, nameOf, error: q.error };
}

export default function Admissions() {
  const qc = useQueryClient();
  const [selected, setSelected] = useState<string | null>(null);
  const { patients, nameOf, error } = usePatientNames();
  const admitted = useGql(ADMITTED, { pollInterval: 5000 });
  const admittedIds = new Set<string>((admitted.data?.patients?.edges ?? []).map((e: { node: { id: string } }) => e.node.id));
  const wfs = useQuery({
    queryKey: ['workflows', 'AdmissionHAD'],
    queryFn: () => apiFetch<Workflow[]>('/api/v1/workflows?type=AdmissionHAD&limit=30'),
    refetchInterval: 3000,
  });
  const running = new Set((wfs.data ?? []).filter((w) => w.status === 'RUNNING').map((w) => w.patientId));
  const candidates = patients.filter((p) => !admittedIds.has(p.id) && !running.has(p.id));
  const current = selected ?? wfs.data?.[0]?.id ?? null;

  return (
    <div className="grid xl:grid-cols-[26rem_1fr] gap-4 items-start">
      <div className="space-y-4">
        <Panel title="Admit a patient">
          <div className="p-4">
            {error ? <ErrorNote error={error} /> : (
              <AdmissionWizard candidates={candidates}
                onStarted={(id) => { setSelected(id); void qc.invalidateQueries({ queryKey: ['workflows'] }); }} />
            )}
          </div>
        </Panel>
        <Panel title="Recent admissions">
          {wfs.error ? <div className="p-4"><ErrorNote error={wfs.error} /></div>
            : <WorkflowList items={wfs.data ?? []} selected={current} onSelect={setSelected} nameOf={nameOf} />}
        </Panel>
      </div>
      <Panel title="Admission workflow" aside="One saga across SOAP, REST, gRPC and GraphQL">
        <div className="p-4">
          {current ? <SagaTimeline id={current} /> : <p className="text-muted">Start an admission to follow each step here as it runs.</p>}
        </div>
      </Panel>
    </div>
  );
}
