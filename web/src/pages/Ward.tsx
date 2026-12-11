import { lazy, useCallback, useEffect, useMemo, useState } from 'react';
import { useQuery, useSubscription } from '@apollo/client';
import { useQuery as useRest } from '@tanstack/react-query';
import { AnimatePresence } from 'motion/react';
import { apiFetch } from '../api';
import { useAuth } from '../auth';
import { AlertFeed } from '../components/AlertFeed';
import { BedGrid } from '../components/BedGrid';
import { PatientDrawer } from '../components/PatientDrawer';
import { Panel } from '../components/ui';
import { ALERTS, ALERT_RAISED, ALERT_UPDATED, BED_UPDATED, BOARD, SHEET_UPDATED, WARDS, type AlertRow, type BoardPatient } from '../gql';
import { PATHOLOGY, RISK, RISK_ORDER } from '../format';
import { hasAny } from '../roles';
import { Stage } from '../three/Stage';
import type { CityHome } from '../three/WardCity';

const WardCity = lazy(() => import('../three/WardCity').then((m) => ({ default: m.WardCity })));
const MAP_KEY = 'had.wardMap';

function useNow(ms = 1000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(t); }, [ms]);
  return now;
}

export default function Ward() {
  const { session } = useAuth();
  const now = useNow();
  const [wardId, setWardId] = useState<string | null>(null);
  const [pathology, setPathology] = useState('');
  const [risk, setRisk] = useState('');
  const [open, setOpen] = useState<string | null>(null);

  const wards = useQuery(WARDS, { pollInterval: 10000 });
  const currentWard = wardId ?? wards.data?.wards?.[0]?.id ?? null;
  const filter = { wardId: currentWard, ...(pathology && { pathology }), ...(risk && { riskLevel: risk }) };
  const board = useQuery(BOARD, { variables: { filter }, skip: !currentWard, pollInterval: 3000 });
  const alerts = useQuery(ALERTS, { variables: { wardId: currentWard }, skip: !currentWard, pollInterval: 15000 });
  const cfg = useRest({ queryKey: ['config'], queryFn: () => apiFetch<{ escalationTimeoutS: number }>('/api/v1/system/config'), staleTime: 60000 });

  const refreshAlerts = () => { void alerts.refetch(); void wards.refetch(); };
  useSubscription(ALERT_RAISED, { variables: { wardId: currentWard }, skip: !currentWard, onData: refreshAlerts });
  useSubscription(ALERT_UPDATED, { variables: { wardId: currentWard }, skip: !currentWard, onData: refreshAlerts });
  useSubscription(SHEET_UPDATED, { variables: { wardId: currentWard }, skip: !currentWard, onData: refreshAlerts });
  useSubscription(BED_UPDATED, { variables: { wardId: currentWard }, skip: !currentWard, onData: () => { void board.refetch(); void wards.refetch(); } });

  const close = useCallback(() => setOpen(null), []);
  const patients: BoardPatient[] = board.data?.patients?.edges?.map((e: { node: BoardPatient }) => e.node) ?? [];
  const alertRows: AlertRow[] = alerts.data?.alerts ?? [];
  const ward = wards.data?.wards?.find((w: { id: string }) => w.id === currentWard);
  const byRisk: Record<string, number> = Object.fromEntries((ward?.stats.byRisk ?? []).map((r: { risk: string; count: number }) => [r.risk, r.count]));
  const openPatients = new Set(alertRows.filter((a) => a.status === 'OPEN').map((a) => a.patientId)).size;
  const [showMap, setShowMap] = useState(() => localStorage.getItem(MAP_KEY) !== 'off');
  const toggleMap = () => setShowMap((v) => { localStorage.setItem(MAP_KEY, v ? 'off' : 'on'); return !v; });

  // one house per patient at home; beacon = NEWS2, ripple = open alert, ambulance = level 3
  const levelOf = new Map<string, number>();
  for (const a of alertRows) if (a.status === 'OPEN') levelOf.set(a.patientId, Math.max(levelOf.get(a.patientId) ?? 0, a.escalationLevel || 1));
  const homesKey = patients.map((p) => `${p.id}:${p.news2?.risk ?? p.riskLevel}:${p.news2?.total ?? ''}:${levelOf.get(p.id) ?? 0}`).join('|');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const homes: CityHome[] = useMemo(() => patients.map((p) => ({
    id: p.id,
    label: p.profile ? `${p.profile.firstName} ${p.profile.lastName.charAt(0)}.${p.bed ? `, bed ${p.bed.number}` : ''}` : p.id,
    risk: p.news2?.risk ?? p.riskLevel ?? 'UNKNOWN',
    news2: p.news2?.total ?? null,
    alertLevel: levelOf.get(p.id) ?? 0,
  })), [homesKey]);
  const ambulances = homes.filter((h) => h.alertLevel >= 3).length;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
        <div role="tablist" aria-label="Wards" className="flex gap-1">
          {(wards.data?.wards ?? []).map((w: { id: string; name: string; stats: { occupied: number }; capacity: number }) => (
            <button key={w.id} role="tab" aria-selected={w.id === currentWard} onClick={() => setWardId(w.id)}
              className={`px-4 py-2 border-b-4 text-left ${w.id === currentWard ? 'border-ink font-bold' : 'border-transparent text-muted hover:text-ink'}`}>
              {w.name}<span className="block text-xs font-normal text-muted">{w.stats.occupied} of {w.capacity} beds</span>
            </button>
          ))}
        </div>
        <label className="text-sm">Pathology
          <select value={pathology} onChange={(e) => setPathology(e.target.value)} className="block mt-0.5 border border-rule bg-panel px-2 py-1">
            <option value="">All</option>
            {Object.entries(PATHOLOGY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        <label className="text-sm">Risk
          <select value={risk} onChange={(e) => setRisk(e.target.value)} className="block mt-0.5 border border-rule bg-panel px-2 py-1">
            <option value="">All</option>
            {RISK_ORDER.map((r) => <option key={r} value={r}>{RISK[r].label}</option>)}
          </select>
        </label>
        <button onClick={toggleMap} aria-pressed={showMap} className="text-sm border border-rule bg-panel px-3 py-1.5 hover:border-ink">
          {showMap ? 'Hide map' : 'Show map'}
        </button>
        <p className="ml-auto text-sm flex flex-wrap gap-x-4" aria-live="polite">
          {RISK_ORDER.filter((r) => byRisk[r]).map((r) => (
            <span key={r} className="flex items-center gap-1.5"><span className={`w-3 h-3 ${RISK[r].bg}`} />{byRisk[r]} {RISK[r].label.toLowerCase()}</span>
          ))}
        </p>
      </div>

      {showMap && homes.length > 0 && (
        <section className="relative overflow-hidden rounded-xl bg-night text-white shadow-[0_20px_60px_-30px_rgba(13,27,36,.9)]" aria-labelledby="map-title">
          <Stage className="h-[280px] sm:h-[360px] lg:h-[440px] w-full bg-night">
            <WardCity homes={homes} selectedId={open} onSelect={setOpen} className="h-[280px] sm:h-[360px] lg:h-[440px] w-full"
              ariaLabel={`Map of ${homes.length} patients at home around the hospital. ${openPatients} with open alerts.`} />
          </Stage>
          <div className="pointer-events-none absolute inset-x-0 top-0 p-4 sm:p-5 flex flex-wrap items-start gap-3 bg-gradient-to-b from-night/90 via-night/40 to-transparent">
            <div>
              <h2 id="map-title" className="text-lg sm:text-xl font-bold">{ward?.name ?? 'Ward'} at home</h2>
              <p className="text-sm text-white/70">{homes.length} homes linked to the hospital{ambulances ? `, ${ambulances} ambulance${ambulances > 1 ? 's' : ''} on the road` : ''}</p>
            </div>
            <ul className="ml-auto hidden md:flex gap-4 text-xs text-white/75" aria-label="How to read the map">
              <li className="flex items-center gap-1.5"><span className="w-1.5 h-4 rounded-full bg-[#2fd47a]" />Beacon height is NEWS2</li>
              <li className="flex items-center gap-1.5"><span className="w-3.5 h-3.5 rounded-full border-2 border-[#ff2d3d]" />Ripple marks an open alert</li>
              <li className="flex items-center gap-1.5"><span className="w-3 h-2 bg-white" />Ambulance at level 3</li>
            </ul>
          </div>
          <p className="pointer-events-none absolute bottom-3 left-4 text-xs text-white/55">Drag to turn, scroll to zoom, select a home to open the patient.</p>
        </section>
      )}

      <div className="grid lg:grid-cols-[1fr_24rem] gap-4 items-start">
        <Panel title="Patients, most at risk first" aside={board.data ? `${patients.length} shown` : undefined}>
          {board.error && <p role="alert" className="px-4 py-3 text-risk-high">{board.error.message}</p>}
          {board.loading && !board.data ? <p className="px-4 py-6 text-muted">Loading the ward…</p>
            : patients.length === 0 ? <p className="px-4 py-6 text-muted">No admitted patient matches these filters.</p>
            : <BedGrid patients={patients} onOpen={setOpen} now={now} />}
        </Panel>
        <Panel title="Alerts" aside={openPatients ? `${openPatients} ${openPatients === 1 ? 'patient' : 'patients'} need attention` : 'None open'} className="lg:sticky lg:top-4 max-h-[calc(100vh-7rem)] overflow-y-auto">
          <AlertFeed alerts={alertRows} timeoutS={cfg.data?.escalationTimeoutS} now={now} onOpen={setOpen}
            canAck={!!session && hasAny(session.roles, ['nurse', 'doctor'])} />
        </Panel>
      </div>
      <AnimatePresence>{open && <PatientDrawer key="drawer" patientId={open} onClose={close} />}</AnimatePresence>
    </div>
  );
}
