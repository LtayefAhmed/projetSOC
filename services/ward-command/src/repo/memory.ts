import { randomUUID } from 'node:crypto';
import {
  AlreadyAdmittedError, NotFoundError, WardFullError,
  type Admission, type AdmitInput, type Alert, type AlertStatus, type Bed, type InterventionSheet,
  type InterventionSheetInput, type VitalSnapshot, type Ward,
} from '../domain.js';
import type { Repo } from './types.js';

const HISTORY_MS = 60 * 60 * 1000;

/** In-memory repository: used by tests and as the vitals store in production. */
export class MemoryRepo implements Repo {
  private wards = new Map<string, Ward>();
  private beds = new Map<string, Bed>();
  private admissions = new Map<string, Admission>();
  private vitals = new Map<string, VitalSnapshot[]>();
  private alerts = new Map<string, Alert>();
  private sheets = new Map<string, InterventionSheet>();
  private cursors = new Map<string, number>();

  async ensureWard(w: Ward) {
    if (!this.wards.has(w.id)) this.wards.set(w.id, w);
    for (let n = 1; n <= w.capacity; n++) {
      const id = `${w.id}-bed-${n}`;
      if (!this.beds.has(id)) this.beds.set(id, { id, wardId: w.id, number: n, patientId: null });
    }
  }
  async listWards() { return [...this.wards.values()]; }
  async getWard(id: string) { return this.wards.get(id) ?? null; }
  async listBeds(wardId?: string) {
    return [...this.beds.values()].filter((b) => !wardId || b.wardId === wardId).sort((a, b) => a.wardId.localeCompare(b.wardId) || a.number - b.number);
  }

  async admit(input: AdmitInput): Promise<Admission> {
    const existing = [...this.admissions.values()].find((a) => a.workflowId === input.workflowId);
    if (existing) return existing;
    const active = await this.activeAdmissionForPatient(input.patientId);
    if (active) throw new AlreadyAdmittedError(`patient ${input.patientId} already admitted`);
    if (!this.wards.has(input.wardId)) throw new NotFoundError(`ward ${input.wardId}`);
    const bed = (await this.listBeds(input.wardId)).find((b) => b.patientId === null);
    if (!bed) throw new WardFullError(`ward ${input.wardId} is full`);
    bed.patientId = input.patientId;
    const a: Admission = {
      id: randomUUID(), patientId: input.patientId, wardId: input.wardId, bedNumber: bed.number, deviceId: input.deviceId,
      workflowId: input.workflowId, status: 'ACTIVE', admittedAt: new Date().toISOString(), dischargedAt: null,
    };
    this.admissions.set(a.id, a);
    return a;
  }

  async discharge(admissionId: string) {
    const a = this.admissions.get(admissionId);
    if (!a) throw new NotFoundError(`admission ${admissionId}`);
    if (a.status === 'ACTIVE') {
      a.status = 'DISCHARGED';
      a.dischargedAt = new Date().toISOString();
      const bed = [...this.beds.values()].find((b) => b.wardId === a.wardId && b.number === a.bedNumber);
      if (bed && bed.patientId === a.patientId) bed.patientId = null;
    }
    return a;
  }
  async getAdmission(id: string) { return this.admissions.get(id) ?? null; }
  async activeAdmissionForPatient(patientId: string) {
    return [...this.admissions.values()].find((a) => a.patientId === patientId && a.status === 'ACTIVE') ?? null;
  }
  async listActiveAdmissions(wardId?: string) {
    return [...this.admissions.values()].filter((a) => a.status === 'ACTIVE' && (!wardId || a.wardId === wardId));
  }

  async upsertVitals(s: VitalSnapshot) {
    const list = this.vitals.get(s.patientId) ?? [];
    list.push(s);
    const cutoff = Date.parse(s.at) - HISTORY_MS;
    while (list.length && Date.parse(list[0].at) < cutoff) list.shift();
    this.vitals.set(s.patientId, list);
  }
  async latestVitals(patientId: string) {
    const list = this.vitals.get(patientId);
    return list && list.length ? list[list.length - 1] : null;
  }
  async vitalsHistory(patientId: string, sinceMs: number) {
    return (this.vitals.get(patientId) ?? []).filter((s) => Date.parse(s.at) >= sinceMs);
  }

  async upsertAlert(a: Alert) {
    const prev = this.alerts.get(a.id);
    const merged: Alert = prev
      ? { ...prev, ...a, escalationLevel: Math.max(prev.escalationLevel, a.escalationLevel), wardId: prev.wardId ?? a.wardId }
      : { ...a };
    this.alerts.set(a.id, merged);
    return { isNew: !prev, alert: merged };
  }
  async getAlert(id: string) { return this.alerts.get(id) ?? null; }
  async listAlerts(f: { wardId?: string; patientId?: string; status?: AlertStatus; limit: number }) {
    return [...this.alerts.values()]
      .filter((a) => (!f.wardId || a.wardId === f.wardId) && (!f.patientId || a.patientId === f.patientId) && (!f.status || a.status === f.status))
      .sort((a, b) => Number(b.id) - Number(a.id))
      .slice(0, f.limit);
  }
  async setEscalationLevel(alertId: string, level: number) {
    const a = this.alerts.get(alertId);
    if (!a) return null;
    a.escalationLevel = Math.max(a.escalationLevel, level);
    return a;
  }

  async upsertSheet(input: InterventionSheetInput) {
    const prev = this.sheets.get(input.alertId);
    const s: InterventionSheet = { ...input, id: prev?.id ?? randomUUID(), updatedAt: new Date().toISOString() };
    this.sheets.set(input.alertId, s);
    return s;
  }
  async listSheets(patientId: string) {
    return [...this.sheets.values()].filter((s) => s.patientId === patientId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async getCursor(name: string) { return this.cursors.get(name) ?? 0; }
  async setCursor(name: string, value: number) { this.cursors.set(name, value); }
}
