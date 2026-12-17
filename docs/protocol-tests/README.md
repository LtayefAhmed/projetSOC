# HAD Connect: testing each service with its protocol tool

One service per protocol, one tool per protocol. Everything except gRPC goes through the Kong gateway
(`http://localhost:8000`), with a real Keycloak JWT. All requests below were run against the live stack and pass.

| Protocol | Service | What it does in the story | Tool | Address |
|---|---|---|---|---|
| SOAP | `cnam-soap` | The CNAM (health insurer): eligibility, prior agreement, cancellation | **SoapUI** (or Postman) | WSDL `http://localhost:8000/soap/cnam.wsdl` |
| REST | `care-portal` | Patient / caregiver portal: file, medication plan, home visits | **Postman** | `http://localhost:8000/api/v1/...` |
| GraphQL | `ward-command` | Nurse/doctor command center: wards, beds, patients by NEWS2, alerts | **Postman** (GraphQL request) | `http://localhost:8000/graphql` |
| gRPC | `telemetry` | Receives the vitals from home devices, computes NEWS2, streams them | **Postman gRPC** (or grpcurl) | `localhost:50051` (reflection on) |

Before the session: the stack is up (`docker compose up -d`) and, for gRPC only,
`docker compose -f docker-compose.yml -f docker-compose.grpc-test.yml up -d telemetry` (publishes port 50051).

---

## 0. One click for everything: the Postman collection

1. Postman → **Import** → `docs/protocol-tests/had-connect.postman_collection.json`.
2. Right-click the collection → **Run collection** → **Run**.
3. 32 requests, all green: login per role, then REST, GraphQL and SOAP, each with its own checks
   (status code, content, role refusals, idempotency, SOAP faults).

Folder **0 - Login** must run first: it asks Keycloak for one token per user (`doctor1`, `nurse1`, `coordinator1`,
`patient1`, `caregiver1`, password `Passw0rd!`) and stores them. Every other request picks the token of the role it
plays, in its **Authorization** tab. If a request says 401 after a while, rerun folder 0 (tokens expire).

---

## 1. SOAP with SoapUI: `cnam-soap`

**Point to make:** contract-first. The service is generated from an XSD, the WSDL describes 5 operations, and the
messages are protected by **WS-Security** (UsernameToken in the SOAP header).

1. SoapUI → **File → New SOAP Project** → Initial WSDL: `http://localhost:8000/soap/cnam.wsdl` → OK.
   SoapUI reads the contract and creates the 5 operations by itself: show that.
2. Open an operation's `Request 1`, replace its content with the matching file from `docs/protocol-tests/soap/`,
   press the green ▶. The endpoint is already `http://localhost:8000/ws` (taken from the WSDL).

| File | Expected answer |
|---|---|
| `01-verifierEligibiliteAPCI-P01-valid.xml` | `eligible=true`, `droitsValides=true`, rate 100 |
| `02-verifierEligibiliteAPCI-P11-expired.xml` | Ridha: `droitsValides=false` (rights expired) |
| `03-simulerPriseEnCharge-P09.xml` | Simulation: `tauxApplique=100`, `montantPrisEnCharge=1120.000`, nothing stored |
| `04-demanderAccordPrealable-P09.xml` | `statut=ACCORDE` + a `numeroAccord` (AP-...) and a signed attestation |
| `05-consulterAccordPrealable.xml` | paste the `numeroAccord` from 04 → same agreement read back |
| `06-annulerAccordPrealable.xml` | paste the same number → `statut=ANNULE` |
| `07-fault-accord-introuvable.xml` | **typed SOAP Fault** `AccordIntrouvableFault` (HTTP 500, as SOAP requires) |
| `08-fault-no-ws-security.xml` | Fault `No WS-Security header found`: no credentials, no service |
| `09-fault-xsd-validation.xml` | Fault `Validation error`: matricule `123` breaks the XSD pattern `[0-9]{8}-[0-9]{2}` |

WS-Security credentials (already in the files): user `orchestrator`, password `cnam-dev-secret`, PasswordText.

---

## 2. REST with Postman: `care-portal`

**Point to make:** resources + HTTP verbs + status codes, OAuth2/JWT on every call, authorization by role **and**
by relationship (patient = only their own file, caregiver = only what was delegated).

Folder **1 - REST**, run the requests one by one and show the status code each time:

| Request | Expected | What it proves |
|---|---|---|
| Doctor lists patients | 200, 12 patients | staff access |
| Patient reads own file (`/me`) | 200, P01 | patient sees their own file |
| Patient reads someone else | **403** | privacy between patients |
| No token | **401** | the gateway route requires a JWT |
| Caregiver reads P01 medication plan | 200 | delegation with the MEDICATION scope |
| Caregiver reads P02 | **403** | no delegation, no access |
| Nurse plans a home visit | **201** | creation (POST) |
| Same request again (same `Idempotency-Key`) | 201, **same id** | idempotency: a retried POST does not create a duplicate |
| Invalid body (`"type": "PLUMBER"`) | **422** | validation against the schema |

The API documentation is at `http://localhost:8000/api/v1/docs` (Swagger UI) and `contracts/openapi/care-portal.yaml`.
Use it to *show* the contract; call the API from Postman (Swagger UI here has no token field).

---

## 3. GraphQL with Postman: `ward-command`

**Point to make:** one endpoint, the **client chooses the fields**, nested data in a single round trip,
plus mutations and subscriptions (real time).

In Postman: **New → GraphQL**, URL `http://localhost:8000/graphql`, Authorization → Bearer → paste a token
(or just use folder **2 - GraphQL** of the collection, tokens are already wired). Postman loads the schema by
introspection: show the auto-completion.

| Request | What to show |
|---|---|
| Wards with live stats | ward → stats → counts by risk, in one request |
| Patients sorted by NEWS2 | patient + bed + NEWS2 breakdown + latest vitals: what REST would need 4 calls for |
| Ask only for what you need | same patient, 2 fields → the answer has exactly 2 fields |
| Open alerts → Nurse acknowledges (mutation) | `status: ACKNOWLEDGED`, `acknowledgedBy` set; ward-command forwards it to telemetry over gRPC |
| Patient tries the ward view | error `FORBIDDEN`: "Requires one of roles: nurse, doctor, coordinator, admin, system" |
| Introspection | the schema describes its queries, mutations and subscriptions |

**Subscription (live, real time):**

```bash
node docs/protocol-tests/graphql-subscription.js
```

It logs in as doctor1, opens a WebSocket to `ws://localhost:8000/graphql` (through Kong) and prints P01's vitals
**every 2 seconds**, pushed by the server. Note for the jury: over WebSocket the JWT travels in the graphql-ws
`connection_init` payload (`{"authorization": "Bearer …"}`), not in an HTTP header.
(In Postman's GraphQL client you can do the same with URL `ws://localhost:8000/graphql`; the token goes in the
connection payload, not the Authorization tab.)

Don't open `http://localhost:8000/graphql` in a browser for the demo: its embedded Apollo Sandbox is hosted on
apollographql.com, which the gateway's CORS policy (only the web app's origin) refuses. Use Postman.

---

## 4. gRPC with Postman: `telemetry`

**Point to make:** binary Protobuf over HTTP/2, contract `contracts/proto/telemetry/v1/telemetry.proto`, and
**streaming**: the server pushes vitals continuously. This is the internal, high-frequency channel of the system,
which is why it is not behind the HTTP gateway; the test override publishes it on port 50051.

In Postman: **New → gRPC** → URL `localhost:50051` → Service definition: **Using server reflection** →
pick a method → Message → **Invoke**.

| Method | Message | What you see |
|---|---|---|
| `ListDevices` | `{"active_only": true}` | every connected device, its patient, its thresholds |
| `GetLatestVitals` | `{"patient_id": "a0000000-0000-4000-8000-000000000001"}` | last sample + NEWS2 breakdown (unary call) |
| `SubscribeVitals` | `{"patient_ids": ["a0000000-0000-4000-8000-000000000001"]}` | **server streaming**: a new snapshot every ~2 s until you press Cancel |
| `SubscribeAlerts` | `{}` | stream of alerts as they are raised (trigger one from the Demo tab) |

`StreamVitals` is the **bidirectional** stream the devices use (vitals up, commands down); the simulator drives it,
it needs a device token, so it is shown live in the app rather than by hand.

Opening `http://localhost:50051` in a browser gives `ERR_INVALID_HTTP_RESPONSE`: that is expected. gRPC is binary
Protobuf over HTTP/2, which a browser can't speak; it proves the port answers gRPC, not HTTP.

Prefer a browser? **grpcui** is a web client that reads the methods by reflection (port 8090, since Oracle holds 8080 on
this PC):

```bash
docker run -d --name grpcui -p 8090:8090 fullstorydev/grpcui -plaintext -port 8090 -bind 0.0.0.0 host.docker.internal:50051
```

Open `http://localhost:8090`, pick a method, fill the form, **Invoke**. Stop it with `docker rm -f grpcui`.

Same calls from a terminal (no install, through Docker):

```bash
docker run --rm fullstorydev/grpcurl -plaintext host.docker.internal:50051 list
docker run --rm fullstorydev/grpcurl -plaintext -d '{"patient_id":"a0000000-0000-4000-8000-000000000001"}' \
  host.docker.internal:50051 hadconnect.telemetry.v1.TelemetryService/GetLatestVitals
docker run --rm fullstorydev/grpcurl -plaintext -d '{"patient_ids":["a0000000-0000-4000-8000-000000000001"]}' \
  host.docker.internal:50051 hadconnect.telemetry.v1.TelemetryService/SubscribeVitals
```

(On Git Bash, prefix with `MSYS_NO_PATHCONV=1`.)

---

## Useful IDs

| | |
|---|---|
| P01 Mohamed (HEART_FAILURE, APCI-08) | `a0000000-0000-4000-8000-000000000001`, matricule `10234567-11` |
| P02 Fatma | `a0000000-0000-4000-8000-000000000002` |
| P04 Amel (diabetes) | `a0000000-0000-4000-8000-000000000004` |
| P09 Youssef (not admitted, valid) | matricule `10234575-99` |
| P11 Ridha (rights expired) | matricule `10234577-21` |
| Wards | `ward-cardio`, `ward-pneumo` |
