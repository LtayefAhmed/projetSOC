import { gql } from '@apollo/client';

export const VITALS = gql`
  fragment Vitals on VitalSnapshot { at heartRate respRate spo2 onOxygen systolicBp temperature consciousness glucose news2Total }
`;

export const WARDS = gql`
  query Wards { wards { id name capacity stats { occupied free openAlerts byRisk { risk count } } } }
`;

export const BOARD = gql`
  ${VITALS}
  query Board($filter: PatientFilter) {
    patients(filter: $filter, sort: NEWS2_DESC, first: 50) {
      totalCount
      edges { node {
        id riskLevel
        profile { id code firstName lastName birthDate pathology }
        bed { id number }
        news2 { total risk breakdown { parameter score } }
        latestVitals { ...Vitals }
      } }
    }
  }
`;

export const ALERTS = gql`
  query Alerts($wardId: ID) {
    alerts(filter: { wardId: $wardId }, limit: 40) {
      id patientId type status raisedAt news2Total escalationLevel acknowledgedBy detail
      patient { id profile { id code firstName lastName } bed { id number } }
    }
  }
`;

export const ALERT_RAISED = gql`subscription AlertRaised($wardId: ID) { alertRaised(wardId: $wardId) { id status } }`;
export const ALERT_UPDATED = gql`subscription AlertUpdated($wardId: ID) { alertUpdated(wardId: $wardId) { id status escalationLevel acknowledgedBy } }`;
export const BED_UPDATED = gql`subscription BedUpdated($wardId: ID) { bedUpdated(wardId: $wardId) { id status } }`;
export const SHEET_UPDATED = gql`subscription SheetUpdated($wardId: ID) { interventionSheetUpdated(wardId: $wardId) { id alertId level } }`;

export const ACK = gql`mutation Ack($id: ID!) { acknowledgeAlert(alertId: $id) { id status acknowledgedBy } }`;

export const PATIENT = gql`
  ${VITALS}
  query Patient($id: ID!) {
    patient(id: $id) {
      id riskLevel
      profile { id code firstName lastName birthDate pathology codeAPCI matriculeAssure phone address }
      admission { id admittedAt bedNumber wardId workflowId }
      news2 { total risk breakdown { parameter score } }
      latestVitals { ...Vitals }
      vitalsHistory(minutes: 30) { ...Vitals }
      recentAlerts(limit: 6) { id type status raisedAt news2Total escalationLevel acknowledgedBy }
      activeMedication { id drug dose times }
      adherence { windowDays expected taken rate }
      interventions { id type status createdAt alertId }
      interventionSheets { id alertId level alertType news2Total coverageStatus actions summary updatedAt }
    }
  }
`;

export const VITALS_UPDATED = gql`
  ${VITALS}
  subscription VitalsUpdated($id: ID!) { vitalsUpdated(patientId: $id) { ...Vitals } }
`;

export const ADMITTED = gql`query Admitted { patients(first: 100) { edges { node { id } } } }`;

export type Vitals = {
  at: string; heartRate: number; respRate: number; spo2: number; onOxygen: boolean; systolicBp: number;
  temperature: number; consciousness: string; glucose?: number | null; news2Total: number;
};
export type Breakdown = { parameter: string; score: number }[];
export type BoardPatient = {
  id: string; riskLevel: string;
  profile: { id: string; code: string; firstName: string; lastName: string; birthDate: string; pathology: string } | null;
  bed: { id: string; number: number } | null;
  news2: { total: number; risk: string; breakdown: Breakdown } | null;
  latestVitals: Vitals | null;
};
export type AlertRow = {
  id: string; patientId: string; type: string; status: string; raisedAt: string; news2Total?: number | null;
  escalationLevel: number; acknowledgedBy?: string | null; detail?: string | null;
  patient?: { id: string; profile: { code: string; firstName: string; lastName: string } | null; bed: { number: number } | null } | null;
};
