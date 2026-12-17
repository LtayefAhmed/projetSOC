import type { BoardPatient, Breakdown, Vitals } from '../gql';
import { News2Badge } from './News2Badge';
import { PATHOLOGY, RISK, age, ago, one, riskOf } from '../format';

const scoreOf = (b: Breakdown | undefined, key: string) => b?.find((x) => x.parameter === key)?.score ?? 0;
const tone = (s: number) => (s >= 3 ? 'text-risk-high font-bold' : s > 0 ? 'text-risk-med font-bold' : '');

function VitalCell({ label, value, unit, score }: { label: string; value: string; unit?: string; score: number }) {
  return (
    <div className="min-w-[4.2rem]">
      <div className="text-xs text-muted">{label}</div>
      <div className={`num text-xl leading-tight ${tone(score)}`}>
        {value}{unit && <span className="text-sm text-muted font-normal ml-0.5">{unit}</span>}
      </div>
    </div>
  );
}

function VitalsStrip({ v, b }: { v: Vitals; b?: Breakdown }) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1">
      <VitalCell label="Heart rate" value={one(Math.round(v.heartRate))} unit="bpm" score={scoreOf(b, 'pulse')} />
      <VitalCell label="Resp. rate" value={one(Math.round(v.respRate))} unit="/min" score={scoreOf(b, 'resp_rate')} />
      <VitalCell label="SpO₂" value={one(Math.round(v.spo2))} unit={v.onOxygen ? '% O₂' : '%'} score={Math.max(scoreOf(b, 'spo2'), scoreOf(b, 'oxygen'))} />
      <VitalCell label="Systolic" value={one(Math.round(v.systolicBp))} unit="mmHg" score={scoreOf(b, 'systolic_bp')} />
      <VitalCell label="Temp." value={v.temperature.toFixed(1)} unit="°C" score={scoreOf(b, 'temperature')} />
      {/* NEWS2 ACVPU: ALERT means awake; CVPU covers new confusion, voice, pain, unresponsive. */}
      <VitalCell label="Consciousness" value={v.consciousness === 'ALERT' ? 'Awake' : v.consciousness === 'CVPU' ? 'Altered' : v.consciousness} score={scoreOf(b, 'consciousness')} />
      {v.glucose != null && v.glucose > 0 && <VitalCell label="Glucose" value={v.glucose.toFixed(2)} unit="g/L" score={v.glucose < 0.7 ? 3 : 0} />}
    </div>
  );
}

export function BedGrid({ patients, onOpen, now }: { patients: BoardPatient[]; onOpen: (id: string) => void; now: number }) {
  return (
    <ul className="divide-y divide-rule">
      {patients.map((p) => {
        const r = RISK[riskOf(p.news2?.risk ?? p.riskLevel)];
        const name = p.profile ? `${p.profile.firstName} ${p.profile.lastName}` : 'Profile unavailable';
        return (
          <li key={p.id}>
            <button onClick={() => onOpen(p.id)}
              className={`w-full text-left grid grid-cols-[auto_1fr] lg:grid-cols-[auto_minmax(14rem,1fr)_2fr] gap-x-4 gap-y-2 items-center pl-3 pr-4 py-3 border-l-[6px] ${r.bar} hover:bg-hover`}
              aria-label={`${name}, bed ${p.bed?.number ?? '?'}, ${r.label}. Open details`}>
              <News2Badge total={p.news2?.total} risk={p.news2?.risk ?? p.riskLevel} />
              <div className="min-w-0">
                <div className="font-bold text-lg leading-tight truncate">{name}</div>
                <div className="text-sm text-muted">
                  Bed {p.bed?.number ?? '–'}, {PATHOLOGY[p.profile?.pathology ?? ''] ?? p.profile?.pathology}, {age(p.profile?.birthDate)}
                </div>
                <div className={`text-sm ${r.text}`}>{r.label}</div>
              </div>
              <div className="col-span-2 lg:col-span-1">
                {p.latestVitals ? (
                  <>
                    <VitalsStrip v={p.latestVitals} b={p.news2?.breakdown} />
                    <div className="text-xs text-muted mt-1">Last reading {ago(p.latestVitals.at, now)}</div>
                  </>
                ) : (
                  <p className="text-muted">Awaiting first readings from the home device.</p>
                )}
              </div>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
