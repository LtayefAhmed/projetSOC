import { describe, it, expect } from 'vitest';
import { parse, validate } from 'graphql';
import { buildExecutableSchema } from '../src/schema.js';
import { validationRules } from '../src/validation.js';
import { PubSub } from '../src/pubsub.js';
import { PIDS, fakePortal, fakeTelemetry, run, seededRepo, snapshot, user } from './helpers.js';

describe('patients query', () => {
  it('filters by risk level and sorts by NEWS2 descending', async () => {
    const repo = await seededRepo();
    await repo.upsertVitals(snapshot(PIDS[0], 8, 'HIGH'));
    await repo.upsertVitals(snapshot(PIDS[1], 2, 'LOW'));
    await repo.upsertVitals(snapshot(PIDS[2], 11, 'HIGH'));
    const res = await run({
      repo, user: user('nurse'),
      query: `{ patients(filter:{riskLevel:HIGH}, sort:NEWS2_DESC) { totalCount edges { node { id riskLevel news2 { total } } } } }`,
    });
    expect(res.errors).toBeUndefined();
    const nodes = (res.data as any).patients.edges.map((e: any) => e.node);
    expect(nodes.map((n: any) => n.id)).toEqual([PIDS[2], PIDS[0]]);
    expect(nodes.every((n: any) => n.riskLevel === 'HIGH')).toBe(true);
  });

  it('paginates with cursors', async () => {
    const repo = await seededRepo();
    const first = await run({ repo, user: user('doctor'), query: `{ patients(first: 3) { totalCount pageInfo { hasNextPage endCursor } edges { node { id } } } }` });
    const p = (first.data as any).patients;
    expect(p.totalCount).toBe(8);
    expect(p.edges).toHaveLength(3);
    expect(p.pageInfo.hasNextPage).toBe(true);
    const second = await run({ repo, user: user('doctor'), query: `query($a:String){ patients(first: 10, after:$a) { pageInfo { hasNextPage } edges { node { id } } } }`, variables: { a: p.pageInfo.endCursor } });
    expect((second.data as any).patients.edges).toHaveLength(5);
    expect((second.data as any).patients.pageInfo.hasNextPage).toBe(false);
  });

  it('filters by pathology using portal profiles', async () => {
    const repo = await seededRepo();
    const portal = fakePortal({ [PIDS[4]]: 'COPD', [PIDS[5]]: 'COPD' });
    const res = await run({ repo, user: user('nurse'), portal, query: `{ patients(filter:{pathology:COPD}) { totalCount } }` });
    expect((res.data as any).patients.totalCount).toBe(2);
  });
});

describe('patient(id)', () => {
  it('returns null vitals and news2 when no reading exists yet', async () => {
    const repo = await seededRepo();
    const res = await run({ repo, user: user('nurse'), query: `query($id:ID!){ patient(id:$id) { id riskLevel latestVitals { heartRate } news2 { total } admission { bedNumber } } }`, variables: { id: PIDS[0] } });
    expect(res.errors).toBeUndefined();
    const p = (res.data as any).patient;
    expect(p.latestVitals).toBeNull();
    expect(p.news2).toBeNull();
    expect(p.riskLevel).toBe('UNKNOWN');
    expect(p.admission.bedNumber).toBe(1);
  });

  it('batches profile loading into one portal call (DataLoader)', async () => {
    const repo = await seededRepo();
    const portal = fakePortal();
    const res = await run({ repo, user: user('nurse'), portal, query: `{ patients(first: 5) { edges { node { profile { firstName } } } } }` });
    expect(res.errors).toBeUndefined();
    expect(portal.getPatientsByIds).toHaveBeenCalledTimes(1);
    expect((portal.getPatientsByIds as any).mock.calls[0][0]).toHaveLength(5);
  });

  it('rejects patients role on ward queries', async () => {
    const repo = await seededRepo();
    const res = await run({ repo, user: { id: 'patient1', roles: ['patient'], patientId: PIDS[0] }, query: `{ wards { id } }` });
    expect(res.errors?.[0].extensions?.code).toBe('FORBIDDEN');
  });

  it('rejects anonymous calls', async () => {
    const repo = await seededRepo();
    const res = await run({ repo, user: null, query: `{ wards { id } }` });
    expect(res.errors?.[0].extensions?.code).toBe('UNAUTHENTICATED');
  });
});

describe('dischargePatient', () => {
  const admit = `mutation($i: AdmitPatientInput!){ admitPatient(input:$i){ id } }`;
  const discharge = `mutation($id: ID!){ dischargePatient(admissionId:$id){ id status } }`;

  it('frees the bed and decommissions the home device so it stops streaming', async () => {
    const repo = await seededRepo(2);
    const { telemetry } = fakeTelemetry();
    const a = await run({ repo, telemetry, user: user('system'), query: admit,
      variables: { i: { patientId: PIDS[8], wardId: 'ward-cardio', deviceId: 'dev-9', workflowId: 'wf-d1' } } });
    const id = (a.data as any).admitPatient.id;
    const res = await run({ repo, telemetry, user: user('system'), query: discharge, variables: { id } });
    expect(res.errors).toBeUndefined();
    expect((res.data as any).dischargePatient.status).toBe('DISCHARGED');
    expect(telemetry.decommissionDevice).toHaveBeenCalledWith({ device_id: 'dev-9' });
  });

  it('reports UPSTREAM_UNAVAILABLE when the device cannot be stopped, and a retry finishes the job', async () => {
    const repo = await seededRepo(2);
    const { telemetry } = fakeTelemetry();
    const a = await run({ repo, telemetry, user: user('system'), query: admit,
      variables: { i: { patientId: PIDS[8], wardId: 'ward-cardio', deviceId: 'dev-9', workflowId: 'wf-d2' } } });
    const id = (a.data as any).admitPatient.id;
    (telemetry.decommissionDevice as any).mockRejectedValueOnce(new Error('14 UNAVAILABLE'));
    const first = await run({ repo, telemetry, user: user('system'), query: discharge, variables: { id } });
    expect(first.errors?.[0].extensions?.code).toBe('UPSTREAM_UNAVAILABLE');
    const retry = await run({ repo, telemetry, user: user('system'), query: discharge, variables: { id } });
    expect(retry.errors).toBeUndefined();
    expect(telemetry.decommissionDevice).toHaveBeenCalledTimes(2);
  });
});

describe('admitPatient', () => {
  const m = `mutation($i: AdmitPatientInput!){ admitPatient(input:$i){ id bedNumber status } }`;

  it('is idempotent on workflowId', async () => {
    const repo = await seededRepo(2);
    const input = { patientId: PIDS[8], wardId: 'ward-cardio', deviceId: 'dev-9', workflowId: 'wf-1' };
    const a = await run({ repo, user: user('system'), query: m, variables: { i: input } });
    const b = await run({ repo, user: user('system'), query: m, variables: { i: input } });
    expect(a.errors).toBeUndefined();
    expect((a.data as any).admitPatient.id).toBe((b.data as any).admitPatient.id);
    const stats = await run({ repo, user: user('nurse'), query: `{ wardStats(wardId:"ward-cardio"){ occupied free } }` });
    expect((stats.data as any).wardStats).toEqual({ occupied: 3, free: 5 });
  });

  it('fails with BAD_USER_INPUT when the ward is full', async () => {
    const repo = await seededRepo(4); // 4 in cardio already
    for (let i = 4; i < 8; i++) {
      await repo.admit({ patientId: `extra-${i}`, wardId: 'ward-cardio', deviceId: `x${i}`, workflowId: `x${i}` });
    }
    const res = await run({ repo, user: user('system'), query: m, variables: { i: { patientId: PIDS[9], wardId: 'ward-cardio', deviceId: 'd', workflowId: 'wf-full' } } });
    expect(res.errors?.[0].extensions?.code).toBe('BAD_USER_INPUT');
  });

  it('is forbidden for nurses', async () => {
    const repo = await seededRepo(0);
    const res = await run({ repo, user: user('nurse'), query: m, variables: { i: { patientId: PIDS[8], wardId: 'ward-cardio', deviceId: 'd', workflowId: 'w' } } });
    expect(res.errors?.[0].extensions?.code).toBe('FORBIDDEN');
  });
});

describe('acknowledgeAlert', () => {
  const m = `mutation($id:ID!){ acknowledgeAlert(alertId:$id){ id status acknowledgedBy } }`;

  it('is forbidden for a patient', async () => {
    const repo = await seededRepo();
    const res = await run({ repo, user: { id: 'patient1', roles: ['patient'], patientId: PIDS[0] }, query: m, variables: { id: '5' } });
    expect(res.errors?.[0].extensions?.code).toBe('FORBIDDEN');
  });

  it('forwards to telemetry and returns ACKNOWLEDGED for a nurse', async () => {
    const repo = await seededRepo();
    await repo.upsertAlert({ id: '5', patientId: PIDS[0], deviceId: 'd1', type: 'NEWS2_HIGH', status: 'OPEN', raisedAt: new Date().toISOString(), news2Total: 8, detail: '', acknowledgedBy: null, escalationLevel: 0, wardId: null });
    const { telemetry } = fakeTelemetry();
    const res = await run({ repo, user: user('nurse'), telemetry, query: m, variables: { id: '5' } });
    expect(res.errors).toBeUndefined();
    expect((res.data as any).acknowledgeAlert).toEqual({ id: '5', status: 'ACKNOWLEDGED', acknowledgedBy: 'nurse1' });
    expect(telemetry.acknowledgeAlert).toHaveBeenCalledWith({ alert_id: '5', user_id: 'nurse1' });
  });
});

describe('upsertInterventionSheet', () => {
  it('raises the alert escalation level and publishes an update', async () => {
    const repo = await seededRepo();
    await repo.upsertAlert({ id: '7', patientId: PIDS[0], deviceId: 'd1', type: 'NEWS2_MEDIUM', status: 'OPEN', raisedAt: new Date().toISOString(), news2Total: 5, detail: '', acknowledgedBy: null, escalationLevel: 0, wardId: 'ward-cardio' });
    const pubsub = new PubSub();
    const published: string[] = [];
    pubsub.onPublish = (topic) => published.push(topic);
    const res = await run({
      repo, user: user('system'), pubsub,
      query: `mutation($i: InterventionSheetInput!){ upsertInterventionSheet(input:$i){ level coverageStatus actions } }`,
      variables: { i: { alertId: '7', patientId: PIDS[0], level: 2, alertType: 'NEWS2_MEDIUM', news2Total: 5, coverageStatus: 'NOT_REQUIRED', actions: ['URGENT_HOME_VISIT'], summary: 'Level 2' } },
    });
    expect(res.errors).toBeUndefined();
    expect((await repo.getAlert('7'))!.escalationLevel).toBe(2);
    expect(published).toContain('ALERT_UPDATED');
    expect(published).toContain('SHEET_UPDATED');
  });
});

describe('validation', () => {
  it('rejects queries deeper than 8 levels', () => {
    const schema = buildExecutableSchema();
    // graphql-depth-limit counts root fields as depth 0: `id` below sits at depth 9 (> 8)
    const deep = `{ alerts { patient { recentAlerts { patient { recentAlerts { patient { recentAlerts { patient { recentAlerts { id } } } } } } } } } }`;
    const errors = validate(schema, parse(deep), validationRules);
    expect(errors.length).toBeGreaterThan(0);
    const ok = validate(schema, parse(`{ alerts { patient { profile { firstName } } } }`), validationRules);
    expect(ok).toHaveLength(0);
  });
});
