import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ApiError, apiFetch, type Page } from '../api';
import { useAuth } from '../auth';
import { EQUIPMENT, type PortalPatient } from '../components/AdmissionWizard';
import { DelegationManager } from '../components/DelegationManager';
import { MedicationChecklist } from '../components/MedicationChecklist';
import { ErrorNote, Panel } from '../components/ui';
import { PATHOLOGY, dateTime } from '../format';

type Visit = { id: string; type: string; scheduledAt: string; status: string; notes?: string | null };
type Delivery = { id: string; equipmentCode: string; scheduledAt: string; status: string };
type Adherence = { windowDays: number; expected: number; taken: number; rate: number };

const VISIT: Record<string, string> = { NURSE: 'Nurse visit', DOCTOR: 'Doctor visit', TELECONSULT: 'Video consultation' };
const forbidden = (e: unknown) => e instanceof ApiError && e.status === 403;

function Shared({ error, children }: { error: unknown; children: React.ReactNode }) {
  if (forbidden(error)) return <p className="text-muted">This part of the care plan is not shared with you.</p>;
  if (error) return <ErrorNote error={error} />;
  return <>{children}</>;
}

export default function Portal() {
  const { session } = useAuth();
  const isPatient = !!session?.roles.includes('patient');
  const me = useQuery({ queryKey: ['me'], enabled: isPatient, queryFn: () => apiFetch<PortalPatient>('/api/v1/patients/me') });
  const mine = useQuery({ queryKey: ['delegated'], enabled: !isPatient, queryFn: () => apiFetch<Page<PortalPatient>>('/api/v1/patients') });
  const [pick, setPick] = useState<string | null>(null);
  const patient = isPatient ? me.data : mine.data?.items.find((p) => p.id === pick) ?? mine.data?.items[0];
  const pid = patient?.id;

  const visits = useQuery({ queryKey: ['visits', pid], enabled: !!pid, queryFn: () => apiFetch<Page<Visit>>(`/api/v1/patients/${pid}/home-visits`) });
  const deliveries = useQuery({ queryKey: ['deliveries', pid], enabled: !!pid, queryFn: () => apiFetch<Page<Delivery>>(`/api/v1/patients/${pid}/equipment-deliveries`) });
  const adherence = useQuery({ queryKey: ['adherence', pid], enabled: !!pid, queryFn: () => apiFetch<Adherence>(`/api/v1/patients/${pid}/adherence`) });

  const err = me.error ?? mine.error;
  if (err) return <ErrorNote error={err} />;
  if (!isPatient && mine.data && mine.data.items.length === 0) return <p className="text-lg">No patient has shared their care plan with you yet.</p>;
  if (!patient) return <p className="text-muted">Loading your care plan…</p>;

  const upcoming = (visits.data?.items ?? []).filter((v) => v.status === 'PLANNED').sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
  const now = new Date().toISOString();

  return (
    <div className="space-y-4 max-w-5xl">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold">{isPatient ? `Hello, ${patient.firstName}` : `${patient.firstName} ${patient.lastName}'s care`}</h1>
          <p className="text-muted">{PATHOLOGY[patient.pathology] ?? patient.pathology}, hospitalisation at home{patient.codeAPCI ? `, covered 100% under ${patient.codeAPCI}` : ''}</p>
        </div>
        {!isPatient && (mine.data?.items.length ?? 0) > 1 && (
          <label className="text-sm">Patient
            <select value={pid} onChange={(e) => setPick(e.target.value)} className="block border border-rule bg-panel px-2 py-1">
              {mine.data!.items.map((p) => <option key={p.id} value={p.id}>{p.firstName} {p.lastName}</option>)}
            </select>
          </label>
        )}
      </div>

      <div className="grid md:grid-cols-2 gap-4 items-start">
        <Panel title="Today's medication" aside={adherence.data && !adherence.error ? `${Math.round(adherence.data.rate * 100)}% taken this week` : undefined}>
          <div className="px-4 py-2"><Shared error={adherence.error}><MedicationChecklist patientId={patient.id} /></Shared></div>
        </Panel>
        <Panel title="Next visits">
          <div className="px-4 py-2">
            <Shared error={visits.error}>
              {upcoming.length === 0 ? <p className="text-muted">No visit planned.</p> : (
                <ul className="divide-y divide-rule">
                  {upcoming.slice(0, 6).map((v) => (
                    <li key={v.id} className="py-2">
                      <p className="font-bold">{dateTime(v.scheduledAt)}</p>
                      <p>{VISIT[v.type] ?? v.type}{v.notes ? `: ${v.notes}` : ''}</p>
                    </li>
                  ))}
                </ul>
              )}
            </Shared>
          </div>
        </Panel>
        <Panel title="Equipment at home">
          <div className="px-4 py-2">
            <Shared error={deliveries.error}>
              {(deliveries.data?.items ?? []).length === 0 ? <p className="text-muted">No equipment scheduled.</p> : (
                <ul className="divide-y divide-rule">
                  {deliveries.data!.items.filter((d) => d.status !== 'CANCELLED').map((d) => (
                    <li key={d.id} className="py-2 flex justify-between gap-3">
                      <span className="font-bold">{EQUIPMENT[d.equipmentCode] ?? d.equipmentCode}</span>
                      <span className="text-muted">{d.status === 'DELIVERED' ? 'Delivered' : d.scheduledAt < now ? 'Being delivered' : `Arrives ${dateTime(d.scheduledAt)}`}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Shared>
          </div>
        </Panel>
        {isPatient && (
          <Panel title="Family and caregivers">
            <div className="px-4 py-3"><DelegationManager patientId={patient.id} /></div>
          </Panel>
        )}
      </div>
    </div>
  );
}
