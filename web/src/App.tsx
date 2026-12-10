import { lazy, Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router';
import { useAuth } from './auth';
import { Layout } from './components/Layout';
import { RoleGuard } from './components/RoleGuard';
import { SignIn } from './pages/SignIn';
import { homeFor } from './roles';

const Ward = lazy(() => import('./pages/Ward'));
const Admissions = lazy(() => import('./pages/Admissions'));
const Demo = lazy(() => import('./pages/Demo'));
const Portal = lazy(() => import('./pages/Portal'));
const System = lazy(() => import('./pages/System'));

export function App() {
  const { session, ready } = useAuth();
  if (!ready) return <p className="p-8 text-muted">Checking your session…</p>;
  if (!session) return <SignIn />;
  return (
    <BrowserRouter>
      <Suspense fallback={<p className="p-8 text-muted">Loading…</p>}>
        <Routes>
          <Route element={<Layout />}>
            <Route index element={<Navigate to={homeFor(session.roles)} replace />} />
            <Route path="callback" element={<Navigate to={homeFor(session.roles)} replace />} />
            <Route path="ward" element={<RoleGuard roles={['nurse', 'doctor', 'coordinator', 'admin']}><Ward /></RoleGuard>} />
            <Route path="admissions" element={<RoleGuard roles={['coordinator', 'admin']}><Admissions /></RoleGuard>} />
            <Route path="demo" element={<RoleGuard roles={['coordinator', 'admin']}><Demo /></RoleGuard>} />
            <Route path="portal" element={<RoleGuard roles={['patient', 'caregiver']}><Portal /></RoleGuard>} />
            <Route path="system" element={<RoleGuard roles={['admin']}><System /></RoleGuard>} />
            <Route path="forbidden" element={<p className="text-lg">Your account has no page here. Ask an administrator for a role.</p>} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </Suspense>
    </BrowserRouter>
  );
}
