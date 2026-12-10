import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import {
  AlreadyAdmittedError, NotFoundError, WardFullError,
  type Admission, type AdmitInput, type Alert, type AlertStatus, type Bed, type InterventionSheet,
  type InterventionSheetInput, type VitalSnapshot, type Ward,
} from '../domain.js';
import type { Repo } from './types.js';
import { MemoryRepo } from './memory.js';

const iso = (d: Date | string | null) => (d == null ? null : new Date(d).toISOString());

const toAdmission = (r: any): Admission => ({
  id: r.id, patientId: r.patient_id, wardId: r.ward_id, bedNumber: r.bed_number, deviceId: r.device_id, workflowId: r.workflow_id,
  status: r.status, admittedAt: iso(r.admitted_at)!, dischargedAt: iso(r.discharged_at),
});
const toAlert = (r: any): Alert => ({
  id: String(r.alert_id), patientId: r.patient_id, deviceId: r.device_id, type: r.type, status: r.status, raisedAt: iso(r.raised_at)!,
  news2Total: r.news2_total, detail: r.detail, acknowledgedBy: r.acknowledged_by, escalationLevel: r.escalation_level, wardId: r.ward_id,
});
const toSheet = (r: any): InterventionSheet => ({
  id: r.id, alertId: r.alert_id, patientId: r.patient_id, level: r.level, alertType: r.alert_type, news2Total: r.news2_total,
  coverageStatus: r.coverage_status, actions: r.actions, summary: r.summary, updatedAt: iso(r.updated_at)!,
});
const toBed = (r: any): Bed => ({ id: r.id, wardId: r.ward_id, number: r.number, patientId: r.patient_id });

/** Postgres-backed ward data; vitals stay in memory (transient read model rebuilt from the live stream). */
export class PgRepo implements Repo {
  private vitals = new MemoryRepo();

  constructor(private pool: pg.Pool) {}

  async migrate(dir: string) {
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
      await this.pool.query(fs.readFileSync(path.join(dir, f), 'utf8'));
    }
  }

  async ensureWard(w: Ward) {
    await this.pool.query('INSERT INTO wards(id,name,capacity) VALUES($1,$2,$3) ON CONFLICT (id) DO NOTHING', [w.id, w.name, w.capacity]);
    for (let n = 1; n <= w.capacity; n++) {
      await this.pool.query('INSERT INTO virtual_beds(id,ward_id,number) VALUES($1,$2,$3) ON CONFLICT (id) DO NOTHING', [`${w.id}-bed-${n}`, w.id, n]);
    }
  }
  async listWards() { return (await this.pool.query('SELECT * FROM wards ORDER BY id')).rows; }
  async getWard(id: string) { return (await this.pool.query('SELECT * FROM wards WHERE id=$1', [id])).rows[0] ?? null; }
  async listBeds(wardId?: string) {
    const r = wardId
      ? await this.pool.query('SELECT * FROM virtual_beds WHERE ward_id=$1 ORDER BY number', [wardId])
      : await this.pool.query('SELECT * FROM virtual_beds ORDER BY ward_id, number');
    return r.rows.map(toBed);
  }

  async admit(input: AdmitInput): Promise<Admission> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const existing = await client.query('SELECT * FROM admissions WHERE workflow_id=$1', [input.workflowId]);
      if (existing.rows[0]) { await client.query('COMMIT'); return toAdmission(existing.rows[0]); }
      const active = await client.query(`SELECT 1 FROM admissions WHERE patient_id=$1 AND status='ACTIVE'`, [input.patientId]);
      if (active.rowCount) throw new AlreadyAdmittedError(`patient ${input.patientId} already admitted`);
      const ward = await client.query('SELECT 1 FROM wards WHERE id=$1', [input.wardId]);
      if (!ward.rowCount) throw new NotFoundError(`ward ${input.wardId}`);
      const bed = await client.query(
        'SELECT * FROM virtual_beds WHERE ward_id=$1 AND patient_id IS NULL ORDER BY number LIMIT 1 FOR UPDATE SKIP LOCKED', [input.wardId]);
      if (!bed.rows[0]) throw new WardFullError(`ward ${input.wardId} is full`);
      await client.query('UPDATE virtual_beds SET patient_id=$1 WHERE id=$2', [input.patientId, bed.rows[0].id]);
      const ins = await client.query(
        `INSERT INTO admissions(id,patient_id,ward_id,bed_number,device_id,workflow_id,status) VALUES($1,$2,$3,$4,$5,$6,'ACTIVE') RETURNING *`,
        [randomUUID(), input.patientId, input.wardId, bed.rows[0].number, input.deviceId, input.workflowId]);
      await client.query('COMMIT');
      return toAdmission(ins.rows[0]);
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }

  async discharge(admissionId: string) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const r = await client.query('SELECT * FROM admissions WHERE id=$1 FOR UPDATE', [admissionId]);
      if (!r.rows[0]) throw new NotFoundError(`admission ${admissionId}`);
      let row = r.rows[0];
      if (row.status === 'ACTIVE') {
        row = (await client.query(`UPDATE admissions SET status='DISCHARGED', discharged_at=now() WHERE id=$1 RETURNING *`, [admissionId])).rows[0];
        await client.query('UPDATE virtual_beds SET patient_id=NULL WHERE ward_id=$1 AND number=$2 AND patient_id=$3', [row.ward_id, row.bed_number, row.patient_id]);
      }
      await client.query('COMMIT');
      return toAdmission(row);
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }
  async getAdmission(id: string) {
    const r = await this.pool.query('SELECT * FROM admissions WHERE id=$1', [id]);
    return r.rows[0] ? toAdmission(r.rows[0]) : null;
  }
  async activeAdmissionForPatient(patientId: string) {
    const r = await this.pool.query(`SELECT * FROM admissions WHERE patient_id=$1 AND status='ACTIVE'`, [patientId]);
    return r.rows[0] ? toAdmission(r.rows[0]) : null;
  }
  async listActiveAdmissions(wardId?: string) {
    const r = wardId
      ? await this.pool.query(`SELECT * FROM admissions WHERE status='ACTIVE' AND ward_id=$1`, [wardId])
      : await this.pool.query(`SELECT * FROM admissions WHERE status='ACTIVE'`);
    return r.rows.map(toAdmission);
  }

  upsertVitals(s: VitalSnapshot) { return this.vitals.upsertVitals(s); }
  latestVitals(patientId: string) { return this.vitals.latestVitals(patientId); }
  vitalsHistory(patientId: string, sinceMs: number) { return this.vitals.vitalsHistory(patientId, sinceMs); }

  async upsertAlert(a: Alert) {
    const r = await this.pool.query(
      `INSERT INTO alerts(alert_id,patient_id,device_id,type,status,raised_at,news2_total,detail,acknowledged_by,escalation_level,ward_id)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (alert_id) DO UPDATE SET status=EXCLUDED.status, acknowledged_by=COALESCE(EXCLUDED.acknowledged_by, alerts.acknowledged_by),
         escalation_level=GREATEST(alerts.escalation_level, EXCLUDED.escalation_level), ward_id=COALESCE(alerts.ward_id, EXCLUDED.ward_id)
       RETURNING *, (xmax = 0) AS inserted`,
      [a.id, a.patientId, a.deviceId, a.type, a.status, a.raisedAt, a.news2Total, a.detail, a.acknowledgedBy, a.escalationLevel, a.wardId]);
    return { isNew: !!r.rows[0].inserted, alert: toAlert(r.rows[0]) };
  }
  async getAlert(id: string) {
    const r = await this.pool.query('SELECT * FROM alerts WHERE alert_id=$1', [id]);
    return r.rows[0] ? toAlert(r.rows[0]) : null;
  }
  async listAlerts(f: { wardId?: string; patientId?: string; status?: AlertStatus; limit: number }) {
    const where: string[] = []; const vals: unknown[] = [];
    if (f.wardId) { vals.push(f.wardId); where.push(`ward_id=$${vals.length}`); }
    if (f.patientId) { vals.push(f.patientId); where.push(`patient_id=$${vals.length}`); }
    if (f.status) { vals.push(f.status); where.push(`status=$${vals.length}`); }
    vals.push(f.limit);
    const r = await this.pool.query(`SELECT * FROM alerts ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY alert_id DESC LIMIT $${vals.length}`, vals);
    return r.rows.map(toAlert);
  }
  async setEscalationLevel(alertId: string, level: number) {
    const r = await this.pool.query('UPDATE alerts SET escalation_level=GREATEST(escalation_level,$2) WHERE alert_id=$1 RETURNING *', [alertId, level]);
    return r.rows[0] ? toAlert(r.rows[0]) : null;
  }

  async upsertSheet(i: InterventionSheetInput) {
    const r = await this.pool.query(
      `INSERT INTO intervention_sheets(id,alert_id,patient_id,level,alert_type,news2_total,coverage_status,actions,summary,updated_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,now())
       ON CONFLICT (alert_id) DO UPDATE SET level=EXCLUDED.level, alert_type=EXCLUDED.alert_type, news2_total=EXCLUDED.news2_total,
         coverage_status=EXCLUDED.coverage_status, actions=EXCLUDED.actions, summary=EXCLUDED.summary, updated_at=now()
       RETURNING *`,
      [randomUUID(), i.alertId, i.patientId, i.level, i.alertType, i.news2Total, i.coverageStatus, JSON.stringify(i.actions), i.summary]);
    return toSheet(r.rows[0]);
  }
  async listSheets(patientId: string) {
    return (await this.pool.query('SELECT * FROM intervention_sheets WHERE patient_id=$1 ORDER BY updated_at DESC', [patientId])).rows.map(toSheet);
  }

  async getCursor(name: string) {
    const r = await this.pool.query('SELECT last_seq FROM feed_cursor WHERE name=$1', [name]);
    return r.rows[0] ? Number(r.rows[0].last_seq) : 0;
  }
  async setCursor(name: string, value: number) {
    await this.pool.query('INSERT INTO feed_cursor(name,last_seq) VALUES($1,$2) ON CONFLICT (name) DO UPDATE SET last_seq=EXCLUDED.last_seq', [name, value]);
  }
}
