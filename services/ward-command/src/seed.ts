import fs from 'node:fs';
import path from 'node:path';
import type { Repo } from './repo/types.js';
import type { SeedUser } from './auth.js';
import { AlreadyAdmittedError } from './domain.js';

interface Seed {
  wards: { id: string; name: string; beds: number }[];
  patients: { id: string; code: string; wardId: string; admitted: boolean; deviceId: string | null }[];
  users: { username: string; patientId?: string }[];
}

export function loadSeed(): Seed {
  const candidates = [process.env.SEED_FILE, '/contracts/seed/seed.json', path.resolve(process.cwd(), '../../contracts/seed/seed.json')].filter(Boolean) as string[];
  const file = candidates.find((p) => fs.existsSync(p));
  if (!file) throw new Error('seed.json not found');
  return JSON.parse(fs.readFileSync(file, 'utf8')) as Seed;
}

export const seedUsers = (s: Seed): SeedUser[] => s.users.map((u) => ({ username: u.username, patientId: u.patientId }));

/** Idempotent: wards, beds and pre-admitted patients (workflowId seed-<code>). */
export async function applySeed(repo: Repo, s: Seed) {
  for (const w of s.wards) await repo.ensureWard({ id: w.id, name: w.name, capacity: w.beds });
  for (const p of s.patients.filter((x) => x.admitted)) {
    try {
      await repo.admit({ patientId: p.id, wardId: p.wardId, deviceId: p.deviceId, workflowId: `seed-${p.code}` });
    } catch (e) {
      if (!(e instanceof AlreadyAdmittedError)) throw e;
    }
  }
}
