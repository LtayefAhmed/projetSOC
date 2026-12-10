import { useEffect, useState } from 'react';
import { useMutation as useRestMutation } from '@tanstack/react-query';
import { postJson } from '../api';
import { Button, ErrorNote } from './ui';
import { PATHOLOGY, tnd } from '../format';

export type PortalPatient = {
  id: string; code: string; firstName: string; lastName: string; pathology: string; wardId: string;
  codeAPCI?: string | null; matriculeAssure: string; birthDate?: string;
};
type Quote = { statut: string; taux: number; montant: string; montantTotal: string; motifRefus?: string | null; equipment: string[] };

export const EQUIPMENT: Record<string, string> = {
  OXY_CONC: 'Oxygen concentrator', PULSE_OX: 'Pulse oximeter', GLUCOMETER: 'Glucometer', FALL_SENSOR: 'Fall sensor', ECG_PATCH: 'ECG patch',
};
const WARDS = [['ward-cardio', 'Cardiology'], ['ward-pneumo', 'Pulmonology']];

export function AdmissionWizard({ candidates, onStarted }: { candidates: PortalPatient[]; onStarted: (workflowId: string) => void }) {
  const [patientId, setPatientId] = useState('');
  const [wardId, setWardId] = useState('');
  const [days, setDays] = useState(14);
  const [equipment, setEquipment] = useState<string[]>([]);
  const patient = candidates.find((p) => p.id === patientId);

  const quote = useRestMutation({
    mutationFn: (body: { patientId: string; equipment: string[]; durationDays: number }) => postJson<Quote>('/api/v1/quotes', body),
    onSuccess: (q) => setEquipment(q.equipment),
  });
  const start = useRestMutation({
    mutationFn: () => postJson<{ workflowId: string }>('/api/v1/workflows/admissions', { patientId, wardId, durationDays: days, equipment }),
    onSuccess: (r) => { onStarted(r.workflowId); setPatientId(''); quote.reset(); },
  });

  useEffect(() => {
    if (!patient) return;
    setWardId(patient.wardId);
    setEquipment([]);
    quote.mutate({ patientId: patient.id, equipment: [], durationDays: days });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [patientId]);

  const toggle = (code: string) => setEquipment((xs) => (xs.includes(code) ? xs.filter((x) => x !== code) : [...xs, code]));
  const q = quote.data;

  return (
    <ol className="space-y-5">
      <li>
        <h3 className="font-bold">1. Choose a patient waiting for admission</h3>
        {candidates.length === 0 ? <p className="text-muted">Every registered patient is already admitted.</p> : (
          <select value={patientId} onChange={(e) => setPatientId(e.target.value)} className="mt-1 w-full border border-rule bg-panel px-2 py-1.5">
            <option value="">Select a patient</option>
            {candidates.map((p) => (
              <option key={p.id} value={p.id}>{p.code}, {p.firstName} {p.lastName}, {PATHOLOGY[p.pathology] ?? p.pathology}{p.codeAPCI ? `, ${p.codeAPCI}` : ', no APCI'}</option>
            ))}
          </select>
        )}
      </li>
      <li className={patient ? '' : 'opacity-50'}>
        <h3 className="font-bold">2. Plan the stay</h3>
        <div className="mt-1 flex flex-wrap gap-4">
          <label className="text-sm">Ward
            <select disabled={!patient} value={wardId} onChange={(e) => setWardId(e.target.value)} className="block border border-rule bg-panel px-2 py-1">
              {WARDS.map(([id, n]) => <option key={id} value={id}>{n}</option>)}
            </select>
          </label>
          <label className="text-sm">Duration
            <select disabled={!patient} value={days} onChange={(e) => setDays(Number(e.target.value))} className="block border border-rule bg-panel px-2 py-1">
              {[7, 14, 30].map((d) => <option key={d} value={d}>{d} days</option>)}
            </select>
          </label>
        </div>
        <fieldset disabled={!patient} className="mt-2">
          <legend className="text-sm">Equipment delivered at home</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-1 mt-1">
            {Object.entries(EQUIPMENT).map(([code, n]) => (
              <label key={code} className="flex items-center gap-1.5">
                <input type="checkbox" checked={equipment.includes(code)} onChange={() => toggle(code)} className="w-4 h-4 accent-[#1a2630]" />{n}
              </label>
            ))}
          </div>
        </fieldset>
      </li>
      <li className={patient ? '' : 'opacity-50'}>
        <h3 className="font-bold">3. Check CNAM coverage</h3>
        <Button variant="quiet" className="mt-1" disabled={!patient || quote.isPending}
          onClick={() => quote.mutate({ patientId, equipment, durationDays: days })}>
          {quote.isPending ? 'Asking CNAM…' : 'Update the quote'}
        </Button>
        {quote.error && <div className="mt-2"><ErrorNote error={quote.error} /></div>}
        {q && (
          <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5">
            <dt className="text-muted">Decision</dt><dd className="font-bold">{q.statut === 'ACCORDE' ? 'Would be granted' : q.statut === 'REFUSE' ? 'Would be refused' : q.statut}</dd>
            <dt className="text-muted">Coverage rate</dt><dd className="num text-xl font-bold">{q.taux}%</dd>
            <dt className="text-muted">Covered by CNAM</dt><dd className="num">{tnd(q.montant)}</dd>
            <dt className="text-muted">Total cost</dt><dd className="num">{tnd(q.montantTotal)}</dd>
            {q.motifRefus && <><dt className="text-muted">Reason</dt><dd>{q.motifRefus}</dd></>}
          </dl>
        )}
      </li>
      <li>
        <Button disabled={!patient || !wardId || start.isPending} onClick={() => start.mutate()}>
          {start.isPending ? 'Starting…' : 'Start admission'}
        </Button>
        {start.error && <div className="mt-2"><ErrorNote error={start.error} /></div>}
      </li>
    </ol>
  );
}
