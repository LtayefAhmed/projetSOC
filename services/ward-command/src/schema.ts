import fs from 'node:fs';
import path from 'node:path';
import { makeExecutableSchema } from '@graphql-tools/schema';
import type { GraphQLSchema } from 'graphql';
import { resolvers } from './resolvers/index.js';

function findSdl(): string {
  const candidates = [
    process.env.GRAPHQL_SDL,
    '/contracts/graphql/schema.graphql',
    path.resolve(process.cwd(), '../../contracts/graphql/schema.graphql'),
  ].filter(Boolean) as string[];
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) throw new Error('schema.graphql not found');
  return found;
}

let cached: GraphQLSchema | null = null;

/** The SDL in /contracts is the single source of truth (contract-first). */
export function buildExecutableSchema(): GraphQLSchema {
  if (!cached) cached = makeExecutableSchema({ typeDefs: fs.readFileSync(findSdl(), 'utf8'), resolvers });
  return cached;
}
