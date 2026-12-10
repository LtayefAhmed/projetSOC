import type { ReactNode } from 'react';
import { Navigate } from 'react-router';
import { useAuth } from '../auth';
import { hasAny, type Role } from '../roles';

export function RoleGuard({ roles, children }: { roles: Role[]; children: ReactNode }) {
  const { session } = useAuth();
  if (!session) return <Navigate to="/" replace />;
  if (!hasAny(session.roles, roles)) return <Navigate to="/forbidden" replace />;
  return <>{children}</>;
}
