export type RiskLevel = 'LOW' | 'LOW_MEDIUM' | 'MEDIUM' | 'HIGH' | 'UNKNOWN';
export type AlertStatus = 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED';
export type CoverageStatus = 'NOT_REQUIRED' | 'ACCORDED' | 'REFUSED' | 'PENDING_VERIFICATION';
export type Pathology = 'HEART_FAILURE' | 'COPD' | 'DIABETES_T1' | 'DIABETES_T2' | 'POST_OP';

export interface User {
  id: string;
  roles: string[];
  patientId: string | null;
}

export interface Ward { id: string; name: string; capacity: number }

export interface Bed { id: string; wardId: string; number: number; patientId: string | null }

export interface Admission {
  id: string;
  patientId: string;
  wardId: string;
  bedNumber: number;
  deviceId: string | null;
  workflowId: string | null;
  status: 'ACTIVE' | 'DISCHARGED';
  admittedAt: string;
  dischargedAt: string | null;
}

export interface AdmitInput { patientId: string; wardId: string; deviceId: string | null; workflowId: string }

export interface VitalSnapshot {
  patientId: string;
  deviceId: string;
  at: string;
  heartRate: number;
  respRate: number;
  spo2: number;
  onOxygen: boolean;
  systolicBp: number;
  temperature: number;
  consciousness: string;
  glucose: number | null;
  news2Total: number;
  news2Risk: RiskLevel;
  news2Breakdown: Record<string, number>;
}

export interface Alert {
  id: string;
  patientId: string;
  deviceId: string;
  type: string;
  status: AlertStatus;
  raisedAt: string;
  news2Total: number | null;
  detail: string;
  acknowledgedBy: string | null;
  escalationLevel: number;
  wardId: string | null;
}

export interface InterventionSheetInput {
  alertId: string;
  patientId: string;
  level: number;
  alertType: string;
  news2Total: number | null;
  coverageStatus: CoverageStatus;
  actions: string[];
  summary: string;
}

export interface InterventionSheet extends InterventionSheetInput { id: string; updatedAt: string }

export interface PatientProfile {
  id: string;
  code: string;
  firstName: string;
  lastName: string;
  birthDate: string;
  pathology: Pathology;
  codeAPCI: string | null;
  matriculeAssure: string;
  phone: string | null;
  address: string | null;
}

export interface MedicationItem { id: string; drug: string; dose: string; times: string[] }
export interface Adherence { windowDays: number; expected: number; taken: number; rate: number }
export interface Intervention { id: string; type: string; status: string; createdAt: string; alertId: string | null }

export class WardFullError extends Error {}
export class AlreadyAdmittedError extends Error {}
export class NotFoundError extends Error {}
