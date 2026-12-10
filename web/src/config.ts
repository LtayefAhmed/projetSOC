/** Runtime config: window.__HAD_CONFIG__ (written by the container at start) overrides build-time VITE_* values. */
type Cfg = { apiUrl: string; oidcAuthority: string; authMode: 'keycloak' | 'dev' };
const w = (globalThis as unknown as { __HAD_CONFIG__?: Partial<Cfg> }).__HAD_CONFIG__ ?? {};

export const config: Cfg = {
  apiUrl: w.apiUrl || import.meta.env.VITE_API_URL || 'http://localhost:8000',
  oidcAuthority: w.oidcAuthority || import.meta.env.VITE_OIDC_AUTHORITY || 'http://localhost:8081/realms/had-connect',
  authMode: (w.authMode || import.meta.env.VITE_AUTH_MODE || 'keycloak') as Cfg['authMode'],
};
