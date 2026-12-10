import { RISK, riskOf } from '../format';

/** The NEWS2 total as the board's dominant figure; the colour block is the risk level. */
export function News2Badge({ total, risk, size = 'lg' }: { total?: number | null; risk?: string | null; size?: 'lg' | 'sm' }) {
  const r = RISK[riskOf(risk)];
  const dims = size === 'lg' ? 'w-16 h-16 text-[2.6rem]' : 'w-9 h-9 text-xl';
  return (
    <div className={`num font-bold leading-none grid place-items-center shrink-0 ${dims} ${r.bg} ${r.fg}`}
      role="img" aria-label={total == null ? 'NEWS2 not available' : `NEWS2 ${total}, ${r.label}`}>
      {total ?? '–'}
    </div>
  );
}
