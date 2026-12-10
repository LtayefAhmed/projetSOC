export type Risk = 'LOW' | 'LOW_MEDIUM' | 'MEDIUM' | 'HIGH' | 'UNKNOWN';

export const RISK: Record<Risk, { label: string; bg: string; fg: string; bar: string; text: string }> = {
  HIGH: { label: 'High risk', bg: 'bg-risk-high', fg: 'text-white', bar: 'border-risk-high', text: 'text-risk-high' },
  MEDIUM: { label: 'Medium risk', bg: 'bg-risk-med', fg: 'text-white', bar: 'border-risk-med', text: 'text-risk-med' },
  LOW_MEDIUM: { label: 'One parameter in red', bg: 'bg-risk-lowmed', fg: 'text-ink', bar: 'border-risk-lowmed', text: 'text-[#8a6d00]' },
  LOW: { label: 'Low risk', bg: 'bg-risk-low', fg: 'text-white', bar: 'border-risk-low', text: 'text-risk-low' },
  UNKNOWN: { label: 'No readings yet', bg: 'bg-risk-unknown', fg: 'text-white', bar: 'border-risk-unknown', text: 'text-muted' },
};
export const riskOf = (r?: string | null): Risk => (r && r in RISK ? (r as Risk) : 'UNKNOWN');
export const RISK_ORDER: Risk[] = ['HIGH', 'MEDIUM', 'LOW_MEDIUM', 'LOW', 'UNKNOWN'];

export const PATHOLOGY: Record<string, string> = {
  HEART_FAILURE: 'Heart failure', COPD: 'COPD', DIABETES_T1: 'Type 1 diabetes', DIABETES_T2: 'Type 2 diabetes', POST_OP: 'Post-operative',
};

export const ALERT_TYPE: Record<string, string> = {
  NEWS2_HIGH: 'NEWS2 high', NEWS2_MEDIUM: 'NEWS2 medium', SINGLE_PARAMETER_RED: 'One parameter in red',
  HYPOGLYCEMIA: 'Hypoglycaemia', FALL: 'Fall detected', DEVICE_SILENT: 'Device silent', CUSTOM_THRESHOLD: 'Threshold crossed',
};

export const LEVEL_ACTION: Record<number, string> = { 1: 'Nurse notified', 2: 'Urgent home visit', 3: 'Ambulance dispatched' };

/** Where the orchestrator's ladder starts and stops for an alert type (mirrors escalation.initial_level/max_level). */
export const startLevel = (type: string, level: number) =>
  type === 'NEWS2_HIGH' ? 3 : type === 'NEWS2_MEDIUM' ? 2 : type === 'FALL' && level >= 3 ? 3 : 1;
export const topLevel = (type: string) => (type === 'DEVICE_SILENT' ? 2 : 3);

export const humanize = (s: string) => s.toLowerCase().replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

export function age(birthDate?: string | null): string {
  if (!birthDate) return '';
  const b = new Date(birthDate);
  const n = new Date();
  let a = n.getFullYear() - b.getFullYear();
  if (n < new Date(n.getFullYear(), b.getMonth(), b.getDate())) a -= 1;
  return `${a} y`;
}

export const time = (iso?: string | null) =>
  iso ? new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
export const dateTime = (iso?: string | null) =>
  iso ? new Date(iso).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';

export function ago(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  return `${Math.floor(s / 3600)} h ago`;
}

export const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.max(0, Math.floor(sec % 60))).padStart(2, '0')}`;
export const one = (n?: number | null) => (n == null ? '–' : Number.isInteger(n) ? String(n) : n.toFixed(1));
export const tnd = (v?: string | number | null) => (v == null || v === '' ? '–' : `${Number(v).toFixed(3)} TND`);
