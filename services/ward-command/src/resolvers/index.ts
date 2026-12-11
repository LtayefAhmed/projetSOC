import { GraphQLError } from 'graphql';
import { CLINICAL_READ, requireRole, type Ctx } from '../context.js';
import {
  AlreadyAdmittedError, NotFoundError, WardFullError,
  type Alert, type AlertStatus, type Bed, type InterventionSheetInput, type Pathology, type RiskLevel, type Ward,
} from '../domain.js';
import { mapAlert } from '../telemetry.js';
import { WardPatient, riskOf, riskRank, type WardPatientRef } from './patient.js';

const ADMIT_ROLES = ['system', 'coordinator', 'admin'];
const ACK_ROLES = ['nurse', 'doctor'];

const encodeCursor = (i: number) => Buffer.from(`o:${i}`).toString('base64');
const decodeCursor = (c?: string | null) => {
  if (!c) return -1;
  const m = /^o:(\d+)$/.exec(Buffer.from(c, 'base64').toString('utf8'));
  if (!m) throw new GraphQLError('Invalid cursor', { extensions: { code: 'BAD_USER_INPUT' } });
  return Number(m[1]);
};

async function wardStats(ctx: Ctx, wardId: string) {
  const ward = await ctx.repo.getWard(wardId);
  if (!ward) throw new GraphQLError(`Ward ${wardId} not found`, { extensions: { code: 'NOT_FOUND' } });
  const beds = await ctx.repo.listBeds(wardId);
  const occupiedBeds = beds.filter((b) => b.patientId);
  const risks = await Promise.all(occupiedBeds.map((b) => riskOf(ctx, b.patientId!)));
  const levels: RiskLevel[] = ['HIGH', 'MEDIUM', 'LOW_MEDIUM', 'LOW', 'UNKNOWN'];
  const openAlerts = (await ctx.repo.listAlerts({ wardId, status: 'OPEN', limit: 1000 })).length;
  return {
    wardId, capacity: ward.capacity, occupied: occupiedBeds.length, free: beds.length - occupiedBeds.length,
    byRisk: levels.map((risk) => ({ risk, count: risks.filter((r) => r === risk).length })), openAlerts,
  };
}

const gqlErrorFrom = (e: unknown): never => {
  if (e instanceof GraphQLError) throw e;
  if (e instanceof WardFullError || e instanceof AlreadyAdmittedError) throw new GraphQLError(e.message, { extensions: { code: 'BAD_USER_INPUT' } });
  if (e instanceof NotFoundError) throw new GraphQLError(e.message, { extensions: { code: 'NOT_FOUND' } });
  const code = (e as { code?: number }).code;
  if (code === 5) throw new GraphQLError('Alert not found', { extensions: { code: 'NOT_FOUND' } });
  throw new GraphQLError('Upstream service unavailable', { extensions: { code: 'UPSTREAM_UNAVAILABLE' } });
};

function subscription<T extends Record<string, unknown>>(topic: Parameters<Ctx['pubsub']['subscribe']>[0], match: (p: T, args: Record<string, unknown>) => boolean) {
  return {
    subscribe: (_: unknown, args: Record<string, unknown>, ctx: Ctx) => {
      requireRole(ctx, CLINICAL_READ);
      return ctx.pubsub.subscribe<T>(topic, (p) => match(p, args));
    },
    resolve: (p: T) => p,
  };
}
const byWard = (p: { wardId?: string | null }, args: Record<string, unknown>) => !args.wardId || p.wardId === args.wardId;

export const resolvers = {
  Query: {
    wards: async (_: unknown, __: unknown, ctx: Ctx) => { requireRole(ctx, CLINICAL_READ); return ctx.repo.listWards(); },
    ward: async (_: unknown, a: { id: string }, ctx: Ctx) => { requireRole(ctx, CLINICAL_READ); return ctx.repo.getWard(a.id); },
    beds: async (_: unknown, a: { filter?: { wardId?: string; status?: 'FREE' | 'OCCUPIED'; riskLevel?: RiskLevel } }, ctx: Ctx) => {
      requireRole(ctx, CLINICAL_READ);
      const f = a.filter ?? {};
      let beds = await ctx.repo.listBeds(f.wardId);
      if (f.status) beds = beds.filter((b) => (b.patientId ? 'OCCUPIED' : 'FREE') === f.status);
      if (f.riskLevel) {
        const keep = await Promise.all(beds.map(async (b) => !!b.patientId && (await riskOf(ctx, b.patientId)) === f.riskLevel));
        beds = beds.filter((_, i) => keep[i]);
      }
      return beds;
    },
    patients: async (
      _: unknown,
      a: { filter?: { wardId?: string; pathology?: Pathology; riskLevel?: RiskLevel; minNews2?: number }; sort: 'NEWS2_DESC' | 'NAME_ASC' | 'BED_ASC'; first: number; after?: string },
      ctx: Ctx,
    ) => {
      requireRole(ctx, CLINICAL_READ);
      const f = a.filter ?? {};
      const admissions = await ctx.repo.listActiveAdmissions(f.wardId);
      let rows = await Promise.all(admissions.map(async (adm) => {
        const v = await ctx.repo.latestVitals(adm.patientId);
        return { adm, news2: v?.news2Total ?? -1, risk: (v?.news2Risk ?? 'UNKNOWN') as RiskLevel };
      }));
      if (f.riskLevel) rows = rows.filter((r) => r.risk === f.riskLevel);
      if (f.minNews2 != null) rows = rows.filter((r) => r.news2 >= f.minNews2!);
      const needProfiles = !!f.pathology || a.sort === 'NAME_ASC';
      const profiles = needProfiles ? await ctx.profiles.loadMany(rows.map((r) => r.adm.patientId)) : [];
      const prof = (i: number) => { const p = profiles[i]; return p && !(p instanceof Error) ? p : null; };
      let withProfile = rows.map((r, i) => ({ ...r, profile: needProfiles ? prof(i) : null }));
      if (f.pathology) withProfile = withProfile.filter((r) => r.profile?.pathology === f.pathology);
      withProfile.sort((x, y) => {
        if (a.sort === 'NAME_ASC') return (x.profile?.lastName ?? '').localeCompare(y.profile?.lastName ?? '');
        if (a.sort === 'BED_ASC') return x.adm.wardId.localeCompare(y.adm.wardId) || x.adm.bedNumber - y.adm.bedNumber;
        return y.news2 - x.news2 || riskRank(y.risk) - riskRank(x.risk) || x.adm.bedNumber - y.adm.bedNumber;
      });
      const start = decodeCursor(a.after) + 1;
      const first = Math.min(Math.max(a.first, 1), 100);
      const page = withProfile.slice(start, start + first);
      return {
        totalCount: withProfile.length,
        edges: page.map((r, i) => ({ cursor: encodeCursor(start + i), node: { id: r.adm.patientId } as WardPatientRef })),
        pageInfo: { hasNextPage: start + first < withProfile.length, endCursor: page.length ? encodeCursor(start + page.length - 1) : null },
      };
    },
    patient: async (_: unknown, a: { id: string }, ctx: Ctx) => { requireRole(ctx, CLINICAL_READ); return { id: a.id } as WardPatientRef; },
    alerts: async (_: unknown, a: { filter?: { wardId?: string; patientId?: string; status?: AlertStatus }; limit: number }, ctx: Ctx) => {
      requireRole(ctx, CLINICAL_READ);
      return ctx.repo.listAlerts({ ...(a.filter ?? {}), limit: Math.min(a.limit, 200) });
    },
    wardStats: async (_: unknown, a: { wardId: string }, ctx: Ctx) => { requireRole(ctx, CLINICAL_READ); return wardStats(ctx, a.wardId); },
  },

  Mutation: {
    admitPatient: async (_: unknown, { input }: { input: { patientId: string; wardId: string; deviceId: string; workflowId: string } }, ctx: Ctx) => {
      requireRole(ctx, ADMIT_ROLES);
      try {
        const adm = await ctx.repo.admit(input);
        const bed = (await ctx.repo.listBeds(adm.wardId)).find((b) => b.number === adm.bedNumber);
        if (bed) ctx.pubsub.publish('BED_UPDATED', bed);
        return adm;
      } catch (e) { return gqlErrorFrom(e); }
    },
    dischargePatient: async (_: unknown, a: { admissionId: string }, ctx: Ctx) => {
      requireRole(ctx, ADMIT_ROLES);
      try {
        const adm = await ctx.repo.discharge(a.admissionId);
        const bed = (await ctx.repo.listBeds(adm.wardId)).find((b) => b.number === adm.bedNumber);
        if (bed) ctx.pubsub.publish('BED_UPDATED', bed);
        if (adm.deviceId) {
          // a discharged patient's device must stop streaming, or its alerts keep escalating; idempotent, so retry-safe
          try { await ctx.telemetry.decommissionDevice({ device_id: adm.deviceId }); }
          catch { throw new GraphQLError('Discharged, but the home device could not be stopped: retry the discharge', { extensions: { code: 'UPSTREAM_UNAVAILABLE' } }); }
        }
        return adm;
      } catch (e) { return gqlErrorFrom(e); }
    },
    acknowledgeAlert: async (_: unknown, a: { alertId: string }, ctx: Ctx) => {
      const user = requireRole(ctx, ACK_ROLES);
      try {
        const raw = await ctx.telemetry.acknowledgeAlert({ alert_id: a.alertId, user_id: user.id });
        const adm = await ctx.repo.activeAdmissionForPatient(raw.patient_id);
        const { alert } = await ctx.repo.upsertAlert(mapAlert(raw, adm?.wardId ?? null));
        ctx.pubsub.publish('ALERT_UPDATED', alert);
        return alert;
      } catch (e) { return gqlErrorFrom(e); }
    },
    upsertInterventionSheet: async (_: unknown, { input }: { input: InterventionSheetInput }, ctx: Ctx) => {
      requireRole(ctx, ['system']);
      const sheet = await ctx.repo.upsertSheet(input);
      const alert = await ctx.repo.setEscalationLevel(input.alertId, input.level);
      const adm = await ctx.repo.activeAdmissionForPatient(input.patientId);
      ctx.pubsub.publish('SHEET_UPDATED', { ...sheet, wardId: adm?.wardId ?? null });
      if (alert) ctx.pubsub.publish('ALERT_UPDATED', alert);
      return sheet;
    },
  },

  Subscription: {
    alertRaised: subscription<Alert & Record<string, unknown>>('ALERT_RAISED', byWard),
    alertUpdated: subscription<Alert & Record<string, unknown>>('ALERT_UPDATED', byWard),
    bedUpdated: subscription<Bed & Record<string, unknown>>('BED_UPDATED', byWard),
    vitalsUpdated: subscription<{ patientId: string }>('VITALS_UPDATED', (p, args) => p.patientId === args.patientId),
    interventionSheetUpdated: subscription<{ wardId: string | null }>('SHEET_UPDATED', byWard),
  },

  Ward: {
    beds: async (w: Ward, a: { status?: 'FREE' | 'OCCUPIED' }, ctx: Ctx) =>
      (await ctx.repo.listBeds(w.id)).filter((b) => !a.status || (b.patientId ? 'OCCUPIED' : 'FREE') === a.status),
    stats: (w: Ward, _: unknown, ctx: Ctx) => wardStats(ctx, w.id),
  },
  VirtualBed: {
    status: (b: Bed) => (b.patientId ? 'OCCUPIED' : 'FREE'),
    patient: (b: Bed) => (b.patientId ? ({ id: b.patientId } as WardPatientRef) : null),
  },
  Alert: {
    patient: (a: Alert) => ({ id: a.patientId }) as WardPatientRef,
  },
  WardPatient,
};
