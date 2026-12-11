import http from 'node:http';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import express from 'express';
import cors from 'cors';
import pg from 'pg';
import { WebSocketServer } from 'ws';
import { useServer } from 'graphql-ws/lib/use/ws';
import { ApolloServer } from '@apollo/server';
import { expressMiddleware } from '@apollo/server/express4';
import { ApolloServerPluginDrainHttpServer } from '@apollo/server/plugin/drainHttpServer';
import { buildExecutableSchema } from './schema.js';
import { validationRules } from './validation.js';
import { createContext } from './context.js';
import { Authenticator, forwardableHeaders } from './auth.js';
import { PgRepo } from './repo/pg.js';
import { PubSub } from './pubsub.js';
import { HttpPortalClient } from './portal.js';
import { GrpcTelemetryClient } from './telemetry.js';
import { TelemetryFeed } from './feeds/telemetryFeed.js';
import { registerInBackground, resolve } from './consul.js';
import { applySeed, loadSeed, seedUsers } from './seed.js';
import { log, requestContext } from './logger.js';

const PORT = Number(process.env.PORT ?? 4000);

async function main() {
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL ?? 'postgres://ward:ward_pw@postgres:5432/ward', max: 10 });
  const repo = new PgRepo(pool);
  await repo.migrate(process.env.MIGRATIONS_DIR ?? path.resolve(process.cwd(), 'migrations'));
  const seed = loadSeed();
  await applySeed(repo, seed);

  const auth = new Authenticator({
    mode: process.env.AUTH_MODE === 'dev' ? 'dev' : 'keycloak',
    issuer: process.env.OIDC_ISSUER ?? 'http://localhost:8081/realms/had-connect',
    jwksUrl: process.env.OIDC_JWKS_URL ?? 'http://keycloak:8080/realms/had-connect/protocol/openid-connect/certs',
    seedUsers: seedUsers(seed),
  });
  const pubsub = new PubSub();
  const portal = new HttpPortalClient(async () => `http://${await resolve('care-portal', 8000)}`);
  const telemetry = new GrpcTelemetryClient(() => resolve('telemetry', 50051));
  await telemetry.refresh();
  const feed = new TelemetryFeed({ client: telemetry, repo, pubsub });
  await feed.start();

  const schema = buildExecutableSchema();
  const app = express();
  const httpServer = http.createServer(app);
  const wsServer = new WebSocketServer({ server: httpServer, path: '/graphql' });
  const wsCleanup = useServer({
    schema,
    context: async (ctx) => createContext({
      user: await auth.fromConnectionParams(ctx.connectionParams as Record<string, unknown> | undefined),
      repo, portal, telemetry, pubsub, authHeaders: {},
    }),
  }, wsServer as any);

  const apollo = new ApolloServer({
    schema,
    validationRules,
    introspection: true,
    plugins: [
      ApolloServerPluginDrainHttpServer({ httpServer }),
      { async serverWillStart() { return { async drainServer() { await wsCleanup.dispose(); } }; } },
    ],
    formatError: (formatted, err) => {
      const code = formatted.extensions?.code;
      if (code === 'INTERNAL_SERVER_ERROR') log('error', 'graphql internal error', { err: String(err) });
      return formatted;
    },
  });
  await apollo.start();

  app.use((req, res, next) => {
    const requestId = (req.headers['x-request-id'] as string) || randomUUID();
    req.headers['x-request-id'] = requestId;
    res.setHeader('X-Request-ID', requestId);
    requestContext.run({ requestId }, next);
  });
  app.get('/health', (_req, res) => { res.json({ status: 'UP' }); });
  app.use('/graphql', cors<cors.CorsRequest>(), express.json({ limit: '1mb' }), expressMiddleware(apollo, {
    context: async ({ req }) => createContext({
      user: await auth.fromHeaders(req.headers), repo, portal, telemetry, pubsub, authHeaders: forwardableHeaders(req.headers),
    }),
  }));

  httpServer.listen(PORT, () => log('info', 'ward-command listening', { port: PORT }));
  const deregister = registerInBackground('ward-command', PORT, 'protocol=graphql');

  const shutdown = async () => {
    log('info', 'shutting down');
    feed.stop();
    await deregister();
    await apollo.stop();
    await pool.end();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((e) => {
  log('error', 'fatal startup error', { err: String(e?.stack ?? e) });
  process.exit(1);
});
