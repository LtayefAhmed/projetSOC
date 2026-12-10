import { describe, it, expect, beforeAll } from 'vitest';
import { generateKeyPair, SignJWT, exportJWK, createLocalJWKSet, type JWK } from 'jose';
import { Authenticator } from '../src/auth.js';

const ISS = 'http://localhost:8081/realms/had-connect';
const seedUsers = [{ username: 'patient1', patientId: 'p-1' }];

describe('Authenticator', () => {
  it('dev mode trusts X-User-* headers', async () => {
    const auth = new Authenticator({ mode: 'dev', issuer: ISS, seedUsers });
    const u = await auth.fromHeaders({ 'x-user-id': 'nurse1', 'x-user-roles': 'nurse, doctor' });
    expect(u).toEqual({ id: 'nurse1', roles: ['nurse', 'doctor'], patientId: null });
  });

  it('dev mode without headers is anonymous', async () => {
    const auth = new Authenticator({ mode: 'dev', issuer: ISS, seedUsers });
    expect(await auth.fromHeaders({})).toBeNull();
  });

  describe('keycloak mode', () => {
    let privateKey: CryptoKey; let jwk: JWK;
    beforeAll(async () => {
      const kp = await generateKeyPair('RS256');
      privateKey = kp.privateKey as CryptoKey;
      jwk = { ...(await exportJWK(kp.publicKey)), kid: 'k1', alg: 'RS256' };
    });
    const sign = (claims: Record<string, unknown>, iss = ISS) =>
      new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuer(iss).setIssuedAt().setExpirationTime('5m').sign(privateKey);

    it('maps preferred_username, realm roles and seed patientId', async () => {
      const auth = new Authenticator({ mode: 'keycloak', issuer: ISS, seedUsers, jwks: createLocalJWKSet({ keys: [jwk] }) });
      const token = await sign({ preferred_username: 'patient1', realm_access: { roles: ['patient', 'default-roles-had-connect'] } });
      const u = await auth.fromHeaders({ authorization: `Bearer ${token}` });
      expect(u).toEqual({ id: 'patient1', roles: ['patient', 'default-roles-had-connect'], patientId: 'p-1' });
    });

    it('maps the orchestrator service account to system role', async () => {
      const auth = new Authenticator({ mode: 'keycloak', issuer: ISS, seedUsers, jwks: createLocalJWKSet({ keys: [jwk] }) });
      const token = await sign({ preferred_username: 'service-account-orchestrator', realm_access: { roles: ['system'] } });
      const u = await auth.fromHeaders({ authorization: `Bearer ${token}` });
      expect(u?.roles).toContain('system');
    });

    it('rejects a wrong issuer', async () => {
      const auth = new Authenticator({ mode: 'keycloak', issuer: ISS, seedUsers, jwks: createLocalJWKSet({ keys: [jwk] }) });
      const token = await sign({ preferred_username: 'x', realm_access: { roles: ['admin'] } }, 'http://evil/realms/x');
      expect(await auth.fromHeaders({ authorization: `Bearer ${token}` })).toBeNull();
    });
  });
});
