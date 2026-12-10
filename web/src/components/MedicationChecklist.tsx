import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch, postJson, type Page } from '../api';
import { ErrorNote } from './ui';

type Item = { id: string; drug: string; dose: string; times: string[] };
type Intake = { id: string; itemId: string; takenAt: string };

const startOfToday = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.toISOString(); };

/** Today's doses; a dose is ticked when that many intakes of the drug were recorded today. */
export function MedicationChecklist({ patientId }: { patientId: string }) {
  const qc = useQueryClient();
  const plan = useQuery({ queryKey: ['plan', patientId], queryFn: () => apiFetch<{ items: Item[] }>(`/api/v1/patients/${patientId}/medication-plan`) });
  const intakes = useQuery({
    queryKey: ['intakes', patientId],
    queryFn: () => apiFetch<Page<Intake>>(`/api/v1/patients/${patientId}/medication-intakes?from=${encodeURIComponent(startOfToday())}`),
  });
  const take = useMutation({
    mutationFn: (itemId: string) => postJson<Intake>(`/api/v1/patients/${patientId}/medication-intakes`, { itemId },
      { 'Idempotency-Key': crypto.randomUUID() }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['intakes', patientId] });
      void qc.invalidateQueries({ queryKey: ['adherence', patientId] });
    },
  });

  if (plan.error) return <ErrorNote error={plan.error} />;
  const today = (intakes.data?.items ?? []).filter((i) => i.takenAt >= startOfToday());
  const count = (itemId: string) => today.filter((i) => i.itemId === itemId).length;
  const doses = (plan.data?.items ?? []).flatMap((m) => m.times.map((t, i) => ({ m, t, i }))).sort((a, b) => a.t.localeCompare(b.t));

  if (!plan.data) return <p className="text-muted">Loading your treatment…</p>;
  if (doses.length === 0) return <p className="text-muted">No medication is prescribed.</p>;
  return (
    <>
      <ul className="divide-y divide-rule">
        {doses.map(({ m, t, i }) => {
          const done = count(m.id) > i;
          const isNext = !done && count(m.id) === i;
          return (
            <li key={`${m.id}-${t}`} className="py-2 flex items-center gap-3">
              <span className="num text-lg w-14 shrink-0">{t}</span>
              <span className="flex-1"><span className="font-bold">{m.drug}</span> <span className="text-muted">{m.dose}</span></span>
              {done ? <span className="font-bold">Taken</span> : (
                <button disabled={!isNext || take.isPending} onClick={() => take.mutate(m.id)}
                  className="px-3 py-1 border-2 border-ink font-bold rounded-sm disabled:opacity-40">Mark as taken</button>
              )}
            </li>
          );
        })}
      </ul>
      {take.error && <ErrorNote error={take.error} />}
    </>
  );
}
