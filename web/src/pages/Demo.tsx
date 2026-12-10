import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch, postJson } from '../api';
import { SagaTimeline, type Workflow } from '../components/SagaTimeline';
import { Button, ErrorNote, Panel } from '../components/ui';
import { PATHOLOGY, humanize } from '../format';
import { WorkflowList, usePatientNames } from './Admissions';

type Device = { deviceId: string; patientId: string; pathology: string; scenario: string; streaming: boolean; samplingMs: number };

const SCENARIO: Record<string, string> = {
  stable: 'Stable', sepsis: 'Sepsis (gradual deterioration)', copd_desaturation: 'COPD desaturation', hypoglycemia: 'Hypoglycaemia',
  fall: 'Fall without movement', tachyarrhythmia: 'Tachyarrhythmia', silent: 'Device goes silent',
};
const QUICK: [string, string, string][] = [['P01', 'sepsis', 'Sepsis on P01'], ['P03', 'fall', 'Fall on P03'], ['P05', 'silent', 'Silence P05']];

export default function Demo() {
  const qc = useQueryClient();
  const { byId, patients, nameOf } = usePatientNames();
  const [choice, setChoice] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState<string | null>(null);

  const devices = useQuery({ queryKey: ['sim-devices'], queryFn: () => apiFetch<Device[]>('/api/v1/sim/devices'), refetchInterval: 3000 });
  const scenarios = useQuery({ queryKey: ['sim-scenarios'], queryFn: () => apiFetch<string[]>('/api/v1/sim/scenarios') });
  const escalations = useQuery({
    queryKey: ['workflows', 'DeteriorationEscalation'],
    queryFn: () => apiFetch<Workflow[]>('/api/v1/workflows?type=DeteriorationEscalation&limit=30'),
    refetchInterval: 2000,
  });
  const apply = useMutation({
    mutationFn: ({ deviceId, scenario }: { deviceId: string; scenario: string }) =>
      postJson<Device>(`/api/v1/sim/devices/${deviceId}/scenario`, { scenario }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['sim-devices'] }),
  });

  const deviceFor = (code: string) => {
    const p = patients.find((x) => x.code === code);
    return devices.data?.find((d) => d.patientId === p?.id);
  };
  const sorted = [...(devices.data ?? [])].sort((a, b) => (byId.get(a.patientId)?.code ?? '').localeCompare(byId.get(b.patientId)?.code ?? ''));
  const current = selected ?? escalations.data?.[0]?.id ?? null;

  return (
    <div className="space-y-4">
      <Panel title="Trigger a clinical scenario" aside="Changes what a home device sends. Watch the ward view react.">
        <div className="p-4 flex flex-wrap gap-2 border-b border-rule">
          {QUICK.map(([code, scenario, text]) => {
            const d = deviceFor(code);
            return <Button key={code} disabled={!d || apply.isPending} onClick={() => d && apply.mutate({ deviceId: d.deviceId, scenario })}>{text}</Button>;
          })}
          <Button variant="quiet" disabled={apply.isPending || !devices.data}
            onClick={() => devices.data?.forEach((d) => d.scenario !== 'stable' && apply.mutate({ deviceId: d.deviceId, scenario: 'stable' }))}>
            Reset all to stable
          </Button>
        </div>
        {(apply.error || devices.error) && <div className="p-4"><ErrorNote error={apply.error ?? devices.error} /></div>}
        <table className="w-full text-left">
          <thead className="text-sm text-muted">
            <tr><th className="px-4 py-2 font-normal">Patient</th><th className="font-normal">Pathology</th><th className="font-normal">Device</th><th className="font-normal">Now sending</th><th className="font-normal">Change to</th></tr>
          </thead>
          <tbody className="divide-y divide-rule">
            {sorted.map((d) => (
              <tr key={d.deviceId}>
                <td className="px-4 py-2 font-bold">{nameOf(d.patientId)}</td>
                <td>{PATHOLOGY[d.pathology] ?? d.pathology}</td>
                <td className="text-sm">{d.streaming ? 'Streaming' : 'Not streaming'}, every {d.samplingMs / 1000}s</td>
                <td className={d.scenario === 'stable' ? '' : 'font-bold'}>{SCENARIO[d.scenario] ?? humanize(d.scenario)}</td>
                <td className="py-2 pr-4">
                  <div className="flex gap-2">
                    <select aria-label={`Scenario for ${nameOf(d.patientId)}`} value={choice[d.deviceId] ?? d.scenario}
                      onChange={(e) => setChoice({ ...choice, [d.deviceId]: e.target.value })} className="border border-rule bg-panel px-2 py-1">
                      {(scenarios.data ?? []).map((s) => <option key={s} value={s}>{SCENARIO[s] ?? humanize(s)}</option>)}
                    </select>
                    <Button variant="quiet" disabled={apply.isPending}
                      onClick={() => apply.mutate({ deviceId: d.deviceId, scenario: choice[d.deviceId] ?? d.scenario })}>Apply</Button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>
      <div className="grid xl:grid-cols-[26rem_1fr] gap-4 items-start">
        <Panel title="Escalations">
          {escalations.error ? <div className="p-4"><ErrorNote error={escalations.error} /></div>
            : <WorkflowList items={escalations.data ?? []} selected={current} onSelect={setSelected} nameOf={nameOf} />}
        </Panel>
        <Panel title="Escalation workflow" aside="L1 nurse, L2 urgent home visit, L3 ambulance with CNAM transport cover">
          <div className="p-4">{current ? <SagaTimeline id={current} /> : <p className="text-muted">Trigger a scenario; the escalation appears here when telemetry raises an alert.</p>}</div>
        </Panel>
      </div>
    </div>
  );
}
