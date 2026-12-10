import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import type { User } from './domain.js';

export interface SeedUser { username: string; patientId?: string }

export interface AuthOptions {
  mode: 'keycloak' | 'dev';
  issuer: string;
  jwksUrl?: string;
  jwks?: JWTVerifyGetKey;
  seedUsers: SeedUser[];
}

type HeaderBag = Record<string, string | string[] | undefined>;

const h = (headers: HeaderBag, name: string): string | undefined => {
  const v = headers[name] ?? headers[name.toLowerCase()];
  return Array.isArray(v) ? v[0] : v;
};

/**
 * keycloak mode: verify Bearer JWT (signature via JWKS, issuer), roles from realm_access.roles,
 * patientId from seed users (Keycloak tokens carry no patient_id claim).
 * dev mode: trust X-User-Id / X-User-Roles / X-Patient-Id headers.
 */
export class Authenticator {
  private jwks?: JWTVerifyGetKey;

  constructor(private opts: AuthOptions) {
    if (opts.mode === 'keycloak') this.jwks = opts.jwks ?? createRemoteJWKSet(new URL(opts.jwksUrl!));
  }

  async fromHeaders(headers: HeaderBag): Promise<User | null> {
    if (this.opts.mode === 'dev') {
      const roles = (h(headers, 'x-user-roles') ?? '').split(',').map((r) => r.trim()).filter(Boolean);
      if (!roles.length) return null;
      return { id: h(headers, 'x-user-id') ?? `${roles[0]}-dev`, roles, patientId: h(headers, 'x-patient-id') ?? null };
    }
    const authz = h(headers, 'authorization');
    if (!authz?.toLowerCase().startsWith('bearer ')) return null;
    try {
      const { payload } = await jwtVerify(authz.slice(7).trim(), this.jwks!, { issuer: this.opts.issuer });
      const username = String(payload.preferred_username ?? payload.sub ?? '');
      const roles = ((payload.realm_access as { roles?: string[] } | undefined)?.roles ?? []).slice();
      const seed = this.opts.seedUsers.find((u) => u.username === username);
      return { id: username, roles, patientId: seed?.patientId ?? null };
    } catch {
      return null;
    }
  }

  /** graphql-ws connectionParams: { authorization } or dev keys { 'x-user-roles', ... }. */
  async fromConnectionParams(params: Record<string, unknown> | undefined): Promise<User | null> {
    const bag: HeaderBag = {};
    for (const [k, v] of Object.entries(params ?? {})) if (typeof v === 'string') bag[k.toLowerCase()] = v;
    const a = bag['authorization'];
    if (typeof a === 'string' && !a.toLowerCase().startsWith('bearer ')) bag['authorization'] = `Bearer ${a}`;
    return this.fromHeaders(bag);
  }
}

/** Headers to forward to care-portal on behalf of the caller. */
export function forwardableHeaders(headers: HeaderBag): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of ['authorization', 'x-user-id', 'x-user-roles', 'x-patient-id', 'x-request-id']) {
    const v = h(headers, k);
    if (v) out[k] = v;
  }
  return out;
}
