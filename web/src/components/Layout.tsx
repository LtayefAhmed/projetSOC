import { NavLink, Outlet } from 'react-router';
import { useAuth } from '../auth';
import { config } from '../config';
import { ROUTES, hasAny } from '../roles';

export function Layout() {
  const { session, signOut } = useAuth();
  const links = ROUTES.filter((r) => session && hasAny(session.roles, r.roles));
  return (
    <div className="min-h-screen flex flex-col">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:p-2 focus:bg-panel">Skip to content</a>
      <header className="bg-ink text-white">
        <div className="max-w-[1500px] mx-auto px-4 flex flex-wrap items-center gap-x-6 gap-y-1 min-h-12">
          <span className="font-bold text-lg tracking-tight">HAD Connect</span>
          <nav aria-label="Main" className="flex gap-1 flex-wrap">
            {links.map((l) => (
              <NavLink key={l.path} to={l.path}
                className={({ isActive }) => `px-3 py-3 text-sm border-b-4 ${isActive ? 'border-white font-bold' : 'border-transparent text-white/75 hover:text-white'}`}>
                {l.label}
              </NavLink>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-3 text-sm">
            {config.authMode === 'dev' && <span className="px-2 py-0.5 border border-white/40 text-white/80">Dev sign-in</span>}
            <span>{session?.username}</span>
            <button onClick={() => void signOut()} className="underline underline-offset-4 hover:no-underline">Sign out</button>
          </div>
        </div>
      </header>
      <main id="main" className="flex-1 w-full max-w-[1500px] mx-auto px-4 py-4">
        <Outlet />
      </main>
    </div>
  );
}
