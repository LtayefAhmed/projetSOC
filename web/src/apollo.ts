import { ApolloClient, HttpLink, InMemoryCache, split } from '@apollo/client';
import { setContext } from '@apollo/client/link/context';
import { GraphQLWsLink } from '@apollo/client/link/subscriptions';
import { getMainDefinition } from '@apollo/client/utilities';
import { createClient } from 'graphql-ws';
import { authHeaders } from './auth';
import { config } from './config';

const httpLink = setContext((_, { headers }) => ({
  headers: { ...headers, ...authHeaders(), 'X-Request-ID': crypto.randomUUID() },
})).concat(new HttpLink({ uri: `${config.apiUrl}/graphql` }));

// ward-command reads `authorization` (or dev x-user-* keys) from connectionParams in onConnect.
const wsLink = new GraphQLWsLink(createClient({
  url: `${config.apiUrl.replace(/^http/, 'ws')}/graphql`,
  connectionParams: () => Object.fromEntries(Object.entries(authHeaders()).map(([k, v]) => [k.toLowerCase(), v])),
  retryAttempts: Infinity,
  shouldRetry: () => true,
  lazy: true,
}));

export const apollo = new ApolloClient({
  link: split(({ query }) => {
    const d = getMainDefinition(query);
    return d.kind === 'OperationDefinition' && d.operation === 'subscription';
  }, wsLink, httpLink),
  cache: new InMemoryCache({
    typePolicies: {
      WardPatient: { keyFields: ['id'] },
      PatientProfile: { keyFields: ['id'] },
      VitalSnapshot: { keyFields: false },
      News2: { keyFields: false },
    },
  }),
  defaultOptions: { watchQuery: { fetchPolicy: 'cache-and-network' } },
});
