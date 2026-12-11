import { useEffect, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { useQuery, useSubscription } from '@apollo/client';
import { PATIENT, VITALS_UPDATED, type Vitals } from '../gql';
import { ALERT_TYPE, LEVEL_ACTION, PATHOLOGY, RISK, age, dateTime, humanize, riskOf, time } from '../format';
import { News2Badge } from './News2Badge';
import { VitalsChart } from './VitalsChart';

const COVERAGE: Record<string, string> = {
  NOT_REQUIRED: 'Not required', ACCORDED: 'Covered by CNAM', REFUSED: 'Refused by CNAM', PENDING_VERIFICATION: 'Pending CNAM verification',
};
const PARAM: Record<string, string> = {
  resp_rate: 'Respiration rate', spo2: 'Oxygen saturation', oxygen: 'Supplemental oxygen', systolic_bp: 'Systolic pressure',
  pulse: 'Pulse', consciousness: 'Consciousness', temperature: 'Temperature',
};

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="py-3 border-t border-rule">
      <h3 className="font-bold mb-2">{title}</h3>
      {children}
    </section>
  );
}

export function PatientDrawer({ patientId, onClose }: { patientId: string; onClose: () => void }) {
  const { data, error } = useQuery(PATIENT, { variables: { id: patientId }, pollInterval: 10000 });
  const [live, setLive] = useState<Vitals[]>([]);
  const closeRef = useRef<HTMLButtonElement>(null);

  useSubscription(VITALS_UPDATED, {
    variables: { id: patientId },
    onData: ({ data: d }) => {
      const v = d.data?.vitalsUpdated as Vitals | undefined;
      if (v) setLive((xs) => [...xs.slice(-400), v]);
    },
  });

  useEffect(() => {
    setLive([]);
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [patientId, onClose]);

  const p = data?.patient;
  const history: Vitals[] = p?.vitalsHistory ?? [];
  const lastHist = history.length ? +new Date(history[history.length - 1].at) : 0;
  const series = [...history, ...live.filter((v) => +new Date(v.at) > lastHist)];
  const latest = series[series.length - 1] ?? p?.latestVitals;
  const risk = RISK[riskOf(p?.news2?.risk ?? p?.riskLevel)];
  const calm = useReducedMotion();

  return (
    <div className="fixed inset-0 z-40 flex justify-end" role="dialog" aria-modal="true" aria-labelledby="drawer-title">
      <motion.div className="absolute inset-0 bg-ink/40 backdrop-blur-[2px]" onClick={onClose}
        initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: calm ? 0 : 0.2 }} />
      <motion.div className={`relative w-full max-w-2xl h-full overflow-y-auto bg-panel border-l-[8px] ${risk.bar} px-5 pb-8 shadow-2xl`}
        initial={calm ? { opacity: 0 } : { x: '100%' }} animate={calm ? { opacity: 1 } : { x: 0 }} exit={calm ? { opacity: 0 } : { x: '100%' }}
        transition={{ type: 'spring', stiffness: 380, damping: 38, mass: 0.9 }}>
        <div className="sticky top-0 bg-panel pt-4 pb-3 flex items-start gap-4 z-10">
          <News2Badge total={latest?.news2Total ?? p?.news2?.total} risk={p?.news2?.risk ?? p?.riskLevel} />
          <div className="flex-1 min-w-0">
            <h2 id="drawer-title" className="text-2xl font-bold leading-tight">
              {p?.profile ? `${p.profile.firstName} ${p.profile.lastName}` : 'Loading patient…'}
            </h2>
            {p?.profile && (
              <p className="text-muted">
                {p.profile.code}, {age(p.profile.birthDate)}, {PATHOLOGY[p.profile.pathology] ?? p.profile.pathology}
                {p.admission && `, bed ${p.admission.bedNumber}`}
              </p>
            )}
            <p className={risk.text}>{risk.label}</p>
          </div>
          <button ref={closeRef} onClick={onClose} className="px-3 py-1.5 border border-rule font-bold">Close</button>
        </div>
        {error && <p role="alert" className="text-risk-high">{error.message}</p>}
        {p && (
          <>
            <Section title="Vital signs, last 30 minutes">
              {latest ? <VitalsChart data={series.length ? series : [latest]} /> : <p className="text-muted">Awaiting first readings from the home device.</p>}
              {latest && <p className="text-xs text-muted mt-1">Last reading at {time(latest.at)}{latest.onOxygen ? ', on supplemental oxygen' : ''}</p>}
            </Section>

            {p.news2 && (
              <Section title={`NEWS2 breakdown, total ${p.news2.total}`}>
                <dl className="grid grid-cols-2 gap-x-6 gap-y-1">
                  {[...p.news2.breakdown].sort((a: { score: number }, b: { score: number }) => b.score - a.score).map((c: { parameter: string; score: number }) => (
                    <div key={c.parameter} className="flex justify-between border-b border-rule/60 py-0.5">
                      <dt>{PARAM[c.parameter] ?? humanize(c.parameter)}</dt>
                      <dd className={`num font-bold ${c.score >= 3 ? 'text-risk-high' : c.score > 0 ? 'text-risk-med' : 'text-muted'}`}>{c.score}</dd>
                    </div>
                  ))}
                </dl>
              </Section>
            )}

            <Section title="Intervention sheets">
              {p.interventionSheets.length === 0 ? <p className="text-muted">No intervention so far.</p> : (
                <ul className="space-y-3">
                  {p.interventionSheets.map((s: { id: string; level: number; alertType: string; coverageStatus: string; actions: string[]; summary: string; updatedAt: string }) => (
                    <li key={s.id} className="border border-rule p-3">
                      <p className="font-bold">Level {s.level}: {LEVEL_ACTION[s.level]}</p>
                      <p className="text-sm text-muted">{ALERT_TYPE[s.alertType] ?? s.alertType}, updated {dateTime(s.updatedAt)}</p>
                      <p className="mt-1">{s.summary}</p>
                      <p className="text-sm mt-1">Coverage: <span className="font-bold">{COVERAGE[s.coverageStatus] ?? s.coverageStatus}</span></p>
                      {s.actions.length > 0 && <p className="text-sm">Actions: {[...new Set(s.actions)].map(humanize).join(', ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase())}</p>}
                    </li>
                  ))}
                </ul>
              )}
            </Section>

            <Section title="Recent alerts">
              {p.recentAlerts.length === 0 ? <p className="text-muted">No alerts.</p> : (
                <ul className="divide-y divide-rule">
                  {p.recentAlerts.map((a: { id: string; type: string; status: string; raisedAt: string; escalationLevel: number; acknowledgedBy?: string }) => (
                    <li key={a.id} className="py-1.5 flex justify-between gap-3 text-sm">
                      <span><span className="font-bold">{ALERT_TYPE[a.type] ?? a.type}</span> at {time(a.raisedAt)}</span>
                      <span className="text-muted">{a.escalationLevel > 0 ? `L${a.escalationLevel}, ` : 'Absorbed, '}{a.status === 'ACKNOWLEDGED' ? `acknowledged by ${a.acknowledgedBy}` : humanize(a.status)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Section>

            <Section title="Medication">
              {p.adherence && (
                <p className="mb-2">
                  <span className="num text-2xl font-bold">{Math.round(p.adherence.rate * 100)}%</span>{' '}
                  <span className="text-muted">of doses taken over {p.adherence.windowDays} days ({p.adherence.taken} of {p.adherence.expected})</span>
                </p>
              )}
              <ul className="text-sm space-y-0.5">
                {p.activeMedication.map((m: { id: string; drug: string; dose: string; times: string[] }) => (
                  <li key={m.id}><span className="font-bold">{m.drug}</span> {m.dose}, at {m.times.join(' and ')}</li>
                ))}
              </ul>
            </Section>

            <Section title="Contact">
              <p>{p.profile?.address}</p>
              <p>{p.profile?.phone}</p>
              <p className="text-sm text-muted mt-1">CNAM {p.profile?.matriculeAssure}{p.profile?.codeAPCI ? `, ${p.profile.codeAPCI} (100% chronic coverage)` : ', no APCI'}</p>
            </Section>
          </>
        )}
      </motion.div>
    </div>
  );
}
