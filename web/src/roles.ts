export type Role = 'patient' | 'caregiver' | 'nurse' | 'doctor' | 'coordinator' | 'admin';

export const ROUTES: { path: string; label: string; roles: Role[] }[] = [
  { path: '/ward', label: 'Ward', roles: ['nurse', 'doctor', 'coordinator', 'admin'] },
  { path: '/admissions', label: 'Admissions', roles: ['coordinator', 'admin'] },
  { path: '/demo', label: 'Demo', roles: ['coordinator', 'admin'] },
  { path: '/portal', label: 'My care', roles: ['patient', 'caregiver'] },
  { path: '/system', label: 'System', roles: ['admin'] },
];

export const hasAny = (roles: string[], wanted: Role[]) => wanted.some((r) => roles.includes(r));

export function homeFor(roles: string[]): string {
  if (hasAny(roles, ['nurse', 'doctor'])) return '/ward';
  if (hasAny(roles, ['coordinator'])) return '/admissions';
  if (hasAny(roles, ['admin'])) return '/system';
  if (hasAny(roles, ['patient', 'caregiver'])) return '/portal';
  return '/forbidden';
}

/** Seeded personas, used by the dev-mode sign-in screen and as a hint on the Keycloak screen. */
export const PERSONAS: { username: string; roles: Role[]; patientId?: string; title: string; does: string }[] = [
  { username: 'nurse1', roles: ['nurse'], title: 'Nurse', does: 'Watches the ward and acknowledges alerts' },
  { username: 'doctor1', roles: ['doctor'], title: 'Doctor', does: 'Reviews deteriorating patients' },
  { username: 'coordinator1', roles: ['coordinator'], title: 'HAD coordinator', does: 'Admits patients and runs the demo' },
  { username: 'admin1', roles: ['admin'], title: 'Administrator', does: 'Checks service health' },
  { username: 'patient1', roles: ['patient'], patientId: 'a0000000-0000-4000-8000-000000000001', title: 'Patient', does: 'Mohamed Ben Salah, at home' },
  { username: 'caregiver1', roles: ['caregiver'], title: 'Caregiver', does: 'Helps Mohamed with visits and medication' },
];
