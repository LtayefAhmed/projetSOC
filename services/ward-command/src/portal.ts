import type { Adherence, Intervention, MedicationItem, PatientProfile } from './domain.js';

/** care-portal (REST) client. Every call carries the caller's auth headers. */
export interface PortalClient {
  /** One HTTP call for the whole id set (DataLoader batch). Missing ids map to null. */
  getPatientsByIds(ids: readonly string[], headers: Record<string, string>): Promise<(PatientProfile | null)[]>;
  getMedicationPlan(patientId: string, headers: Record<string, string>): Promise<MedicationItem[]>;
  getAdherence(patientId: string, headers: Record<string, string>): Promise<Adherence | null>;
  getInterventions(patientId: string, headers: Record<string, string>): Promise<Intervention[]>;
}

export class HttpPortalClient implements PortalClient {
  constructor(private baseUrl: () => Promise<string>, private timeoutMs = 5000) {}

  private async get<T>(path: string, headers: Record<string, string>): Promise<T | null> {
    const res = await fetch(`${await this.baseUrl()}${path}`, { headers: { accept: 'application/json', ...headers }, signal: AbortSignal.timeout(this.timeoutMs) });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`care-portal ${path} -> ${res.status}`);
    return (await res.json()) as T;
  }

  async getPatientsByIds(ids: readonly string[], headers: Record<string, string>) {
    if (ids.length === 0) return [];
    const q = new URLSearchParams({ ids: ids.join(','), limit: '200' });
    const body = await this.get<unknown>(`/api/v1/patients?${q}`, headers);
    const items: PatientProfile[] = Array.isArray(body) ? body : ((body as { items?: PatientProfile[] } | null)?.items ?? []);
    const byId = new Map(items.map((p) => [p.id, p]));
    return ids.map((id) => byId.get(id) ?? null);
  }

  async getMedicationPlan(patientId: string, headers: Record<string, string>) {
    const plan = await this.get<{ items?: MedicationItem[] }>(`/api/v1/patients/${patientId}/medication-plan`, headers);
    return plan?.items ?? [];
  }

  async getAdherence(patientId: string, headers: Record<string, string>) {
    return this.get<Adherence>(`/api/v1/patients/${patientId}/adherence`, headers);
  }

  async getInterventions(patientId: string, headers: Record<string, string>) {
    const body = await this.get<unknown>(`/api/v1/interventions?patientId=${patientId}`, headers);
    return Array.isArray(body) ? (body as Intervention[]) : ((body as { items?: Intervention[] } | null)?.items ?? []);
  }
}
