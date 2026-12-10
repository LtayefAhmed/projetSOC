import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { UserManager, WebStorageStateStore, type User as OidcUser } from 'oidc-client-ts';
import { config } from './config';
import { PERSONAS } from './roles';

export type Session = { username: string; roles: string[]; patientId?: string; accessToken?: string };

type AuthState = {
  session: Session | null;
  ready: boolean;
  signIn: (username?: string) => Promise<void>;
  signOut: () => Promise<void>;
};

const AuthContext = createContext<AuthState | null>(null);
const DEV_KEY = 'had.dev.session';

/** Module-level header source so fetch/Apollo links can read the current identity outside React. */
let current: Session | null = null;
export function authHeaders(): Record<string, string> {
  if (!current) return {};
  if (config.authMode === 'keycloak') return current.accessToken ? { Authorization: `Bearer ${current.accessToken}` } : {};
  const h: Record<string, string> = { 'X-User-Id': current.username, 'X-User-Roles': current.roles.join(',') };
  if (current.patientId) h['X-Patient-Id'] = current.patientId;
  return h;
}

export const userManager =
  config.authMode === 'keycloak'
    ? new UserManager({
        authority: config.oidcAuthority,
        client_id: 'web',
        redirect_uri: `${window.location.origin}/callback`,
        post_logout_redirect_uri: window.location.origin,
        response_type: 'code',
        scope: 'openid profile',
        automaticSilentRenew: true,
        userStore: new WebStorageStateStore({ store: window.sessionStorage }),
      })
    : null;

function fromOidc(u: OidcUser | null): Session | null {
  if (!u || u.expired) return null;
  const payload = JSON.parse(atob(u.access_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))) as {
    preferred_username?: string; realm_access?: { roles?: string[] };
  };
  const username = payload.preferred_username ?? u.profile.preferred_username ?? 'unknown';
  return {
    username,
    roles: payload.realm_access?.roles ?? [],
    patientId: PERSONAS.find((p) => p.username === username)?.patientId,
    accessToken: u.access_token,
  };
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const apply = (s: Session | null) => { current = s; setSession(s); };
    if (!userManager) {
      const raw = sessionStorage.getItem(DEV_KEY);
      apply(raw ? (JSON.parse(raw) as Session) : null);
      setReady(true);
      return;
    }
    const onLoaded = (u: OidcUser) => apply(fromOidc(u));
    const onGone = () => apply(null);
    userManager.events.addUserLoaded(onLoaded);
    userManager.events.addUserUnloaded(onGone);
    userManager.events.addSilentRenewError(onGone);
    (async () => {
      try {
        if (window.location.pathname === '/callback') {
          const u = await userManager.signinRedirectCallback();
          apply(fromOidc(u));
          window.history.replaceState({}, '', '/');
        } else {
          apply(fromOidc(await userManager.getUser()));
        }
      } catch {
        apply(null);
      } finally {
        setReady(true);
      }
    })();
    return () => {
      userManager.events.removeUserLoaded(onLoaded);
      userManager.events.removeUserUnloaded(onGone);
      userManager.events.removeSilentRenewError(onGone);
    };
  }, []);

  const value = useMemo<AuthState>(() => ({
    session,
    ready,
    async signIn(username?: string) {
      if (userManager) return userManager.signinRedirect(username ? { login_hint: username } : undefined);
      const p = PERSONAS.find((x) => x.username === username);
      if (!p) return;
      const s: Session = { username: p.username, roles: p.roles, patientId: p.patientId };
      sessionStorage.setItem(DEV_KEY, JSON.stringify(s));
      current = s;
      setSession(s);
    },
    async signOut() {
      current = null;
      setSession(null);
      if (userManager) return userManager.signoutRedirect();
      sessionStorage.removeItem(DEV_KEY);
    },
  }), [session, ready]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth outside AuthProvider');
  return ctx;
}
