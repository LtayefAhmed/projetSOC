import { useState } from 'react';
import { useApolloClient } from '@apollo/client';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { ACK, type AlertRow } from '../gql';
import { ALERT_TYPE, LEVEL_ACTION, ago, clock, startLevel, topLevel } from '../format';

const severity = (a: AlertRow) =>
  a.type === 'NEWS2_HIGH' || (a.type === 'FALL' && a.escalationLevel >= 3) ? 'border-risk-high'
  : a.type === 'NEWS2_MEDIUM' || a.type === 'HYPOGLYCEMIA' ? 'border-risk-med'
  : a.type === 'DEVICE_SILENT' ? 'border-risk-unknown' : 'border-risk-lowmed';

function Ladder({ level, top }: { level: number; top: number }) {
  return (
    <ol className="flex gap-1" aria-label={`Escalation level ${level} of ${top}`}>
      {Array.from({ length: top }, (_, i) => i + 1).map((l) => (
        <li key={l} className={`num text-sm font-bold px-1.5 border ${l <= level ? 'bg-ink text-white border-ink' : 'border-rule text-muted'}`}>L{l}</li>
      ))}
    </ol>
  );
}

const nameOf = (a: AlertRow) =>
  a.patient?.profile ? `${a.patient.profile.firstName} ${a.patient.profile.lastName}` : a.patientId.slice(0, 8);

/**
 * Open alerts grouped per patient: the orchestrator runs one escalation per patient and absorbs repeats,
 * so the card shows the alert whose ladder is in charge and counts the rest. Acknowledge covers the group.
 */
export function AlertFeed({ alerts, timeoutS, canAck, onOpen, now }: {
  alerts: AlertRow[]; timeoutS?: number; canAck: boolean; onOpen: (patientId: string) => void; now: number;
}) {
  const calm = useReducedMotion();
  const client = useApolloClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  const groups = new Map<string, AlertRow[]>();
  for (const a of alerts.filter((x) => x.status === 'OPEN')) groups.set(a.patientId, [...(groups.get(a.patientId) ?? []), a]);
  const cards = [...groups.values()].map((g) => {
    const sorted = [...g].sort((a, b) => b.escalationLevel - a.escalationLevel || +new Date(b.raisedAt) - +new Date(a.raisedAt));
    return { lead: sorted[0], rest: sorted.slice(1), latest: Math.max(...g.map((a) => +new Date(a.raisedAt))) };
  }).sort((a, b) => b.lead.escalationLevel - a.lead.escalationLevel || b.latest - a.latest);
  const handled = alerts.filter((a) => a.status !== 'OPEN').sort((a, b) => +new Date(b.raisedAt) - +new Date(a.raisedAt)).slice(0, 8);

  const ackAll = async (patientId: string, ids: string[]) => {
    setBusy(patientId);
    setFailed(null);
    try {
      await Promise.all(ids.map((id) => client.mutate({ mutation: ACK, variables: { id } })));
    } catch (e) {
      setFailed(`Could not acknowledge every alert: ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  };

  if (cards.length === 0 && handled.length === 0) {
    return <p className="px-4 py-6 text-muted">No alerts on this ward. New alerts appear here as they are raised.</p>;
  }
  return (
    <div>
      {failed && <p role="alert" className="px-4 py-2 text-risk-high text-sm">{failed}</p>}
      {cards.length === 0 && <p className="px-4 py-4 text-muted">No open alert. Handled alerts are listed below.</p>}
      <ul className="divide-y divide-rule">
        <AnimatePresence initial={false}>
        {cards.map(({ lead: a, rest, latest }) => {
          const top = topLevel(a.type);
          const level = a.escalationLevel;
          const start = startLevel(a.type, level);
          const nextAt = timeoutS && level > 0 && level < top ? +new Date(a.raisedAt) + timeoutS * 1000 * (level - start + 1) : null;
          const repeats = rest.reduce<Record<string, number>>((m, r) => ({ ...m, [r.type]: (m[r.type] ?? 0) + 1 }), {});
          return (
            <motion.li key={a.patientId} layout={!calm} initial={calm ? false : { opacity: 0, y: -12, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }} exit={calm ? { opacity: 0 } : { opacity: 0, x: 40, transition: { duration: 0.25 } }}
              transition={{ type: 'spring', stiffness: 420, damping: 34 }}
              className={`pl-3 pr-3 py-3 border-l-[6px] ${severity(a)} ${now - latest < 6000 ? 'arrive' : ''}`}>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="font-bold">{ALERT_TYPE[a.type] ?? a.type}{a.news2Total != null && a.type.startsWith('NEWS2') ? `, score ${a.news2Total}` : ''}</p>
                  <button className="underline underline-offset-2 text-left" onClick={() => onOpen(a.patientId)}>
                    {nameOf(a)}{a.patient?.bed ? `, bed ${a.patient.bed.number}` : ''}
                  </button>
                  <p className="text-xs text-muted">Raised {ago(a.raisedAt, now)}</p>
                </div>
                <Ladder level={level} top={top} />
              </div>
              {a.detail && <p className="text-sm mt-1">{a.detail}</p>}
              {rest.length > 0 && (
                <p className="text-sm mt-1 text-muted">
                  Also {rest.length} newer {rest.length === 1 ? 'alert' : 'alerts'} for this patient, handled by this escalation:{' '}
                  {Object.entries(repeats).map(([t, n]) => `${n} ${(ALERT_TYPE[t] ?? t).toLowerCase()}`).join(', ')}
                </p>
              )}
              <div className="mt-2 flex items-center justify-between gap-2 text-sm">
                <span>
                  {level > 0 ? LEVEL_ACTION[level] ?? `Level ${level}` : 'Starting escalation'}
                  {nextAt && (
                    <span className="num ml-2 text-base font-bold">
                      {nextAt > now ? `next level in ${clock((nextAt - now) / 1000)}` : 'escalating'}
                    </span>
                  )}
                </span>
                {canAck && (
                  <button disabled={busy === a.patientId} onClick={() => void ackAll(a.patientId, [a.id, ...rest.map((r) => r.id)])}
                    className="px-3 py-1 bg-ink text-white font-bold rounded-sm disabled:opacity-50">
                    {busy === a.patientId ? 'Acknowledging…' : rest.length ? `Acknowledge all ${rest.length + 1}` : 'Acknowledge'}
                  </button>
                )}
              </div>
            </motion.li>
          );
        })}
        </AnimatePresence>
      </ul>
      {handled.length > 0 && (
        <>
          <h3 className="px-4 pt-4 pb-1 text-sm font-bold text-muted border-t border-rule">Recently handled</h3>
          <ul className="px-4 pb-3 text-sm divide-y divide-rule">
            {handled.map((a) => (
              <li key={a.id} className="py-1.5 flex justify-between gap-2 text-muted">
                <span><span className="text-ink">{ALERT_TYPE[a.type] ?? a.type}</span>, {nameOf(a)}</span>
                <span>{a.status === 'ACKNOWLEDGED' ? `by ${a.acknowledgedBy ?? 'staff'}` : 'resolved'}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
