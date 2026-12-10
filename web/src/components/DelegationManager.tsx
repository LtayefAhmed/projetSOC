import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch, postJson, type Page } from '../api';
import { Button, ErrorNote } from './ui';
import { dateTime } from '../format';

type Delegation = { id: string; caregiverUserId: string; scopes: string[]; createdAt: string };
const SCOPES: Record<string, string> = { VISITS: 'Home visits', MEDICATION: 'Medication', VITALS_SUMMARY: 'Vital signs summary' };

export function DelegationManager({ patientId }: { patientId: string }) {
  const qc = useQueryClient();
  const key = ['delegations', patientId];
  const list = useQuery({ queryKey: key, queryFn: () => apiFetch<Page<Delegation>>(`/api/v1/patients/${patientId}/caregivers`) });
  const [user, setUser] = useState('');
  const [scopes, setScopes] = useState<string[]>(['VISITS']);
  const grant = useMutation({
    mutationFn: () => postJson<Delegation>(`/api/v1/patients/${patientId}/caregivers`, { caregiverUserId: user.trim(), scopes }),
    onSuccess: () => { setUser(''); void qc.invalidateQueries({ queryKey: key }); },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/patients/${patientId}/caregivers/${id}`, { method: 'DELETE' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: key }),
  });

  return (
    <div className="space-y-3">
      {list.error && <ErrorNote error={list.error} />}
      {list.data && list.data.items.length === 0 && <p className="text-muted">No one else can see your care plan.</p>}
      <ul className="divide-y divide-rule">
        {list.data?.items.map((d) => (
          <li key={d.id} className="py-2 flex items-center justify-between gap-3">
            <span>
              <span className="font-bold">{d.caregiverUserId}</span>
              <span className="block text-sm text-muted">Can see {d.scopes.map((s) => SCOPES[s] ?? s).join(', ').toLowerCase()}, since {dateTime(d.createdAt)}</span>
            </span>
            <Button variant="quiet" disabled={revoke.isPending} onClick={() => revoke.mutate(d.id)}>Revoke access</Button>
          </li>
        ))}
      </ul>
      <form className="border-t border-rule pt-3 space-y-2" onSubmit={(e) => { e.preventDefault(); grant.mutate(); }}>
        <label className="block text-sm">Caregiver username
          <input value={user} onChange={(e) => setUser(e.target.value)} required placeholder="caregiver1"
            className="block mt-0.5 w-full border border-rule bg-panel px-2 py-1" />
        </label>
        <fieldset className="flex flex-wrap gap-x-4">
          <legend className="text-sm">What they can see</legend>
          {Object.entries(SCOPES).map(([s, l]) => (
            <label key={s} className="flex items-center gap-1.5">
              <input type="checkbox" className="w-4 h-4 accent-[#1a2630]" checked={scopes.includes(s)}
                onChange={() => setScopes((xs) => (xs.includes(s) ? xs.filter((x) => x !== s) : [...xs, s]))} />{l}
            </label>
          ))}
        </fieldset>
        <Button type="submit" disabled={!user.trim() || scopes.length === 0 || grant.isPending}>Give access</Button>
        {grant.error && <ErrorNote error={grant.error} />}
      </form>
    </div>
  );
}
