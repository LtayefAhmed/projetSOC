// Live GraphQL subscription through the Kong gateway (graphql-ws over WebSocket).
// Logs in on Keycloak, subscribes to a patient's vitals and prints each push.
//
//   node docs/protocol-tests/graphql-subscription.js            (P01, as doctor1)
//   node docs/protocol-tests/graphql-subscription.js <patientId>
//
// Uses the graphql-ws and ws packages already installed in services/ward-command.
const path = require('path');
const mods = path.join(__dirname, '..', '..', 'services', 'ward-command', 'node_modules');
const { createClient } = require(path.join(mods, 'graphql-ws'));
const WebSocket = require(path.join(mods, 'ws'));

const patientId = process.argv[2] || 'a0000000-0000-4000-8000-000000000001';

(async () => {
  const res = await fetch('http://localhost:8081/realms/had-connect/protocol/openid-connect/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'password', client_id: 'web', username: 'doctor1', password: 'Passw0rd!' }),
  });
  const { access_token } = await res.json();

  // The JWT travels in the graphql-ws connection_init payload, not in an HTTP header.
  const client = createClient({
    url: 'ws://localhost:8000/graphql',
    webSocketImpl: WebSocket,
    connectionParams: { authorization: `Bearer ${access_token}` },
  });

  console.log(`subscribed to vitalsUpdated(${patientId}), Ctrl+C to stop`);
  client.subscribe(
    { query: `subscription { vitalsUpdated(patientId: "${patientId}") { at heartRate spo2 respRate temperature news2Total } }` },
    {
      next: ({ data, errors }) => console.log(errors ? errors : data.vitalsUpdated),
      error: (e) => { console.error('error', e); process.exit(1); },
      complete: () => process.exit(0),
    },
  );
})();
