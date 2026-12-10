import type { Ctx } from '../context.js';
import type { Admission, RiskLevel } from '../domain.js';

/** WardPatient is resolved lazily from its id. */
export interface WardPatientRef { id: string }

const RISK_ORDER: Record<RiskLevel, number> = { HIGH: 4, MEDIUM: 3, LOW_MEDIUM: 2, LOW: 1, UNKNOWN: 0 };
export const riskRank = (r: RiskLevel) => RISK_ORDER[r];

export async function riskOf(ctx: Ctx, patientId: string): Promise<RiskLevel> {
  return (await ctx.repo.latestVitals(patientId))?.news2Risk ?? 'UNKNOWN';
}

const safe = async <T>(p: Promise<T>, fallback: T): Promise<T> => {
  try { return await p; } catch { return fallback; }
};

export const WardPatient = {
  profile: (p: WardPatientRef, _: unknown, ctx: Ctx) => ctx.profiles.load(p.id),
  admission: (p: WardPatientRef, _: unknown, ctx: Ctx) => ctx.repo.activeAdmissionForPatient(p.id),
  bed: async (p: WardPatientRef, _: unknown, ctx: Ctx) => {
    const a = await ctx.repo.activeAdmissionForPatient(p.id);
    if (!a) return null;
    return (await ctx.repo.listBeds(a.wardId)).find((b) => b.number === a.bedNumber) ?? null;
  },
  riskLevel: (p: WardPatientRef, _: unknown, ctx: Ctx) => riskOf(ctx, p.id),
  latestVitals: (p: WardPatientRef, _: unknown, ctx: Ctx) => ctx.repo.latestVitals(p.id),
  news2: async (p: WardPatientRef, _: unknown, ctx: Ctx) => {
    const v = await ctx.repo.latestVitals(p.id);
    if (!v) return null;
    return {
      total: v.news2Total, risk: v.news2Risk,
      breakdown: Object.entries(v.news2Breakdown).map(([parameter, score]) => ({ parameter, score })),
    };
  },
  vitalsHistory: (p: WardPatientRef, args: { minutes: number }, ctx: Ctx) =>
    ctx.repo.vitalsHistory(p.id, Date.now() - Math.min(Math.max(args.minutes, 1), 60) * 60_000),
  recentAlerts: (p: WardPatientRef, args: { limit: number }, ctx: Ctx) =>
    ctx.repo.listAlerts({ patientId: p.id, limit: Math.min(args.limit, 50) }),
  activeMedication: (p: WardPatientRef, _: unknown, ctx: Ctx) => safe(ctx.portal.getMedicationPlan(p.id, ctx.authHeaders), []),
  adherence: (p: WardPatientRef, _: unknown, ctx: Ctx) => safe(ctx.portal.getAdherence(p.id, ctx.authHeaders), null),
  interventions: (p: WardPatientRef, _: unknown, ctx: Ctx) => safe(ctx.portal.getInterventions(p.id, ctx.authHeaders), []),
  interventionSheets: (p: WardPatientRef, _: unknown, ctx: Ctx) => ctx.repo.listSheets(p.id),
};

export const admissionPatient = (a: Admission): WardPatientRef => ({ id: a.patientId });
