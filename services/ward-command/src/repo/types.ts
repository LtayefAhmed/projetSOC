import type { Admission, AdmitInput, Alert, AlertStatus, Bed, InterventionSheet, InterventionSheetInput, VitalSnapshot, Ward } from '../domain.js';

/** Read model + ward data owned by ward-command. */
export interface Repo {
  ensureWard(w: Ward): Promise<void>;
  listWards(): Promise<Ward[]>;
  getWard(id: string): Promise<Ward | null>;
  listBeds(wardId?: string): Promise<Bed[]>;

  /** Idempotent on workflowId. Throws WardFullError / AlreadyAdmittedError. */
  admit(input: AdmitInput): Promise<Admission>;
  discharge(admissionId: string): Promise<Admission>;
  getAdmission(id: string): Promise<Admission | null>;
  activeAdmissionForPatient(patientId: string): Promise<Admission | null>;
  listActiveAdmissions(wardId?: string): Promise<Admission[]>;

  /** Vitals are a transient read model (rebuilt from the live stream). */
  upsertVitals(s: VitalSnapshot): Promise<void>;
  latestVitals(patientId: string): Promise<VitalSnapshot | null>;
  vitalsHistory(patientId: string, sinceMs: number): Promise<VitalSnapshot[]>;

  /** Returns isNew=true when the alert id was unknown. Preserves escalationLevel / wardId of an existing alert. */
  upsertAlert(a: Alert): Promise<{ isNew: boolean; alert: Alert }>;
  getAlert(id: string): Promise<Alert | null>;
  listAlerts(f: { wardId?: string; patientId?: string; status?: AlertStatus; limit: number }): Promise<Alert[]>;
  setEscalationLevel(alertId: string, level: number): Promise<Alert | null>;

  upsertSheet(input: InterventionSheetInput): Promise<InterventionSheet>;
  listSheets(patientId: string): Promise<InterventionSheet[]>;

  getCursor(name: string): Promise<number>;
  setCursor(name: string, value: number): Promise<void>;
}
