import { Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { Vitals } from '../gql';
import { time } from '../format';

const SERIES: { key: keyof Vitals; label: string; unit: string; domain: [number | 'auto', number | 'auto'] }[] = [
  { key: 'heartRate', label: 'Heart rate', unit: 'bpm', domain: [40, 'auto'] },
  { key: 'spo2', label: 'SpO₂', unit: '%', domain: [80, 100] },
  { key: 'respRate', label: 'Resp. rate', unit: '/min', domain: [8, 'auto'] },
  { key: 'news2Total', label: 'NEWS2', unit: '', domain: [0, 'auto'] },
];

/** Small multiples: one strip per vital so each keeps its own scale. */
export function VitalsChart({ data }: { data: Vitals[] }) {
  if (data.length < 2) return <p className="text-muted text-sm">The trend appears after a few readings.</p>;
  const rows = data.map((d) => ({ ...d, t: time(d.at) }));
  return (
    <div className="space-y-1">
      {SERIES.map((s, i) => (
        <div key={s.key} className="grid grid-cols-[6.5rem_1fr] items-center">
          <div className="text-sm">
            <div className="text-muted text-xs">{s.label}</div>
            <div className="num text-lg font-bold">{Math.round(Number(data[data.length - 1][s.key]))}<span className="text-xs text-muted font-normal"> {s.unit}</span></div>
          </div>
          <div className="h-14">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={rows} margin={{ top: 4, right: 4, bottom: 0, left: 0 }}>
                <XAxis dataKey="t" hide={i < SERIES.length - 1} tick={{ fontSize: 10 }} minTickGap={40} />
                <YAxis domain={s.domain} hide />
                <Tooltip formatter={(v: number) => [`${Math.round(v)} ${s.unit}`, s.label]} labelStyle={{ color: '#5b6b75' }} />
                <Line type="monotone" dataKey={s.key} stroke="#1a2630" strokeWidth={1.75} dot={false} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>
      ))}
    </div>
  );
}
