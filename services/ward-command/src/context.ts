import DataLoader from 'dataloader';
import { GraphQLError } from 'graphql';
import type { PatientProfile, User } from './domain.js';
import type { Repo } from './repo/types.js';
import type { PortalClient } from './portal.js';
import type { TelemetryClientLike } from './telemetry.js';
import type { PubSub } from './pubsub.js';

export interface Ctx {
  user: User | null;
  repo: Repo;
  portal: PortalClient;
  telemetry: TelemetryClientLike;
  pubsub: PubSub;
  authHeaders: Record<string, string>;
  profiles: DataLoader<string, PatientProfile | null>;
}

export function createContext(deps: Omit<Ctx, 'profiles'>): Ctx {
  return {
    ...deps,
    profiles: new DataLoader<string, PatientProfile | null>((ids) => deps.portal.getPatientsByIds(ids, deps.authHeaders)),
  };
}

export const CLINICAL_READ = ['nurse', 'doctor', 'coordinator', 'admin', 'system'];

export function requireRole(ctx: Ctx, allowed: string[]): User {
  if (!ctx.user) throw new GraphQLError('Authentication required', { extensions: { code: 'UNAUTHENTICATED' } });
  if (!ctx.user.roles.some((r) => allowed.includes(r))) {
    throw new GraphQLError(`Requires one of roles: ${allowed.join(', ')}`, { extensions: { code: 'FORBIDDEN' } });
  }
  return ctx.user;
}
