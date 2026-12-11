# HAD Connect: a virtual ward for hospitalisation at home

HAD Connect monitors patients who recover at home instead of in a hospital bed (*Hospitalisation À Domicile*). Connected devices stream vital signs. The platform computes a NEWS2 early-warning score and puts every patient on a virtual ward board. When someone deteriorates, an escalation ladder notifies the nurse, then books an urgent home visit, then dispatches an ambulance, with CNAM (Tunisian national health insurance) coverage checked along the way.

Built for the *Service Oriented Computing* project (3rd year ING GINF), theme **Smart Healthcare**.

Open [`docs/architecture.html`](docs/architecture.html) in a browser for the interactive architecture: diagram, both workflows, technology choices.

## Services

| Service | Protocol | Stack | What it owns |
|---|---|---|---|
| `cnam-soap` | **SOAP** (WS-Security UsernameToken) | Java 21, Spring Boot 3, Spring-WS (contract-first) | Chronic-disease (APCI) eligibility, prior authorisations with a SHA-256 attestation, coverage quotes |
| `care-portal` | **REST** (OpenAPI 3) | Python 3.12, FastAPI, SQLAlchemy | Patients, caregivers and delegations, home visits, equipment deliveries, medication and adherence, interventions |
| `ward-command` | **GraphQL** (queries, mutations, subscriptions over WebSocket) | TypeScript, Apollo Server 4, graphql-ws, DataLoader | Virtual wards and beds, the consolidated patient view, live alerts, intervention sheets |
| `telemetry` | **gRPC** (bidirectional and server streaming) | Go 1.23, grpc-go, pgx | Device provisioning, vital-sign streams, NEWS2, alert engine with a replayable alert stream |
| `orchestrator` | REST, client of all four | Python, FastAPI, zeep, httpx, grpc.aio | The two business workflows as persisted sagas |
| `device-simulator` | gRPC client + small REST control API | Go | Simulated home devices with clinical scenarios |
| `web` | single client | React 19, Vite, Tailwind, Apollo Client, TanStack Query, oidc-client-ts | Ward board, admissions, demo panel, patient portal, system view |

Infrastructure: **Kong 3.8** API gateway (DB-less, single entry point `:8000`), **Consul 1.20** service registry and health checks (Kong routes through Consul DNS), **Keycloak 26** (OIDC, PKCE for the web, client credentials for the orchestrator), **PostgreSQL 16** (one database and user per service). Every service has its own multi-stage Dockerfile, and each image build runs that service's test suite.

## Business workflows

**1. AdmissionHAD:** the coordinator admits a patient. One saga, six steps, four protocols:
1. Load the patient profile (REST, care-portal)
2. Check APCI eligibility (SOAP, CNAM)
3. Request CNAM prior authorisation (SOAP, CNAM, idempotent `referenceDemande`)
4. Book the first nurse visit and the equipment deliveries (REST, care-portal, `Idempotency-Key`)
5. Provision the monitoring device with pathology-specific thresholds (gRPC, telemetry)
6. Assign a virtual bed (GraphQL, ward-command)

A CNAM refusal ends the saga as **Rejected**. A technical failure rolls back the completed steps in reverse order and ends it as **Rolled back**.

**2. DeteriorationEscalation:** telemetry raises an alert, and the orchestrator consumes it from the replayable gRPC stream:
- **L1:** the nurse is notified, and an intervention sheet appears on the ward (GraphQL).
- **L2:** after a timeout without acknowledgement, an urgent home visit is booked (REST).
- **L3:** an ambulance is dispatched (REST) while CNAM emergency-transport cover is requested (SOAP).

Emergency care never waits for billing: if CNAM is slow, the ambulance still leaves and coverage is marked *pending verification*. Each patient has one escalation. Repeat alerts are absorbed, a more severe alert supersedes the running escalation, and acknowledging stops it.

Design decisions are recorded in [`docs/adr/`](docs/adr). The full design is in [`docs/superpowers/specs/`](docs/superpowers/specs).

## Run it

Prerequisites: Docker Desktop (or Docker Engine with Compose v2), about 6 GB of free RAM, and ports 5173, 8000, 8081 and 8500 free.

```bash
cp .env.example .env        # optional: every value has a default; .env.example shortens the escalation timeout to 20 s for demos
docker compose up -d --build
```

The first build takes a few minutes (Maven, Go and npm dependencies), and every service image runs its tests while building. When `docker compose ps` shows everything running:

| URL | What |
|---|---|
| http://localhost:5173 | Web client |
| http://localhost:8000 | Kong gateway (all APIs) |
| http://localhost:8000/api/v1/docs | care-portal OpenAPI (Swagger UI) |
| http://localhost:8000/soap/cnam.wsdl | CNAM WSDL |
| http://localhost:8500 | Consul UI |
| http://localhost:8081 | Keycloak (admin / admin) |

Seeded accounts all use the password `Passw0rd!`:

| User | Role | Sees |
|---|---|---|
| `nurse1`, `doctor1` | clinical staff | Ward board, alerts, patient details, acknowledge |
| `coordinator1` | HAD coordinator | Admissions, demo panel, ward |
| `admin1` | administrator | Everything, plus the System page |
| `patient1` | patient (Mohamed Ben Salah, P01) | Own medication, visits, equipment, caregiver access |
| `caregiver1` | caregiver delegated by P01 | Only what P01 shared |

Seeded patients P01 to P08 are already admitted. P09 and P10 are eligible for admission. P11's CNAM rights have expired (the admission is rejected). P12 has no chronic-disease coverage (80% instead of 100%).

`AUTH_MODE=dev docker compose up -d` swaps Keycloak for trusted `X-User-*` headers and a user picker in the web client. This is meant for debugging only.

## Demo script (about 6 minutes)

1. **System:** sign in as `admin1`. Every service is up, registered in Consul with its protocol. Open the Consul UI to show the registry.
2. **Admission:** sign in as `coordinator1`, then go to *Admissions*.
   - Pick **P10**. The CNAM quote arrives over SOAP (100%, amount covered). Click *Start admission* and watch the six steps complete live, each tagged with its protocol.
   - Admit **P11**: CNAM refuses (rights expired), and the saga stops as *Rejected by CNAM*.
3. **Ward:** sign in as `nurse1` in another window. P10 now sits on the Pulmonology ward with live vitals, sorted by NEWS2. Click a patient for the live trend, the NEWS2 breakdown, medication adherence and contact details.
4. **Deterioration:** as the coordinator, open *Demo* and click **Sepsis on P01**.
   - Within about a minute P01 turns red on the nurse's board and an alert appears on the right with the L1/L2/L3 ladder and a countdown.
   - The escalation timeline (Demo page) shows the urgent visit, then the ambulance with CNAM emergency cover. The intervention sheets appear in P01's details.
5. **Acknowledge:** the nurse clicks *Acknowledge*, and the escalation stops. Try **Fall on P03** (straight to L3) and **Silence P05** (device silent, call the patient).
6. **Patient side:** sign in as `patient1`. Today's medication checklist, next visits, delivered equipment, and granting or revoking caregiver access. Then sign in as `caregiver1`, who sees only the shared scopes.

## Contracts

| Contract | Location |
|---|---|
| WSDL (exported) and XSD (source of truth) | [`contracts/soap/cnam-had.wsdl`](contracts/soap/cnam-had.wsdl), [`contracts/soap/cnam-had.xsd`](contracts/soap/cnam-had.xsd) |
| OpenAPI 3 (exported) | [`contracts/openapi/care-portal.yaml`](contracts/openapi/care-portal.yaml) |
| GraphQL SDL | [`contracts/graphql/schema.graphql`](contracts/graphql/schema.graphql) |
| Protocol Buffers | [`contracts/proto/telemetry/v1/telemetry.proto`](contracts/proto/telemetry/v1/telemetry.proto) (linted with `buf`) |
| Seed data shared by all services | [`contracts/seed/seed.json`](contracts/seed/seed.json) |

The services are built from these files: JAXB classes from the XSD, Go and Python stubs from the `.proto`, the SDL loaded by Apollo. They are not hand-copied.

## Tests

Each service's tests run in its Docker test stage:

```bash
docker build -f services/cnam-soap/Dockerfile        --target test .   # JUnit 5, MockWebServiceClient + real HTTP (36)
docker build -f services/care-portal/Dockerfile      --target test .   # pytest (72)
docker build -f services/ward-command/Dockerfile     --target test .   # vitest (23)
docker build -f services/telemetry/Dockerfile        --target test .   # go test (21)
docker build -f services/device-simulator/Dockerfile --target test .   # go test (22)
docker build -f services/orchestrator/Dockerfile     --target test .   # pytest, sagas, ladder, replay (27)
```

End-to-end against the running stack, through Kong with real Keycloak tokens (Python standard library only):

```bash
python scripts/e2e_smoke.py
```

It checks gateway security and RBAC, the CNAM quote, a P10 admission completing across the four protocols, the device streaming, P10 appearing on the ward, the P11 rejection, sepsis on P01 producing an alert and an escalation to level 2 or 3 with at most one ambulance, and the nurse acknowledging.

## Cross-cutting concerns

- **Correlation:** Kong assigns `X-Request-ID`. Services propagate it as an HTTP header, gRPC metadata (`x-request-id`) and a SOAP header (`RequestId`), and every service logs JSON lines with `request_id`.
- **Errors:** REST services answer with RFC 9457 `application/problem+json`.
- **Security:**
  - Keycloak JWTs are validated by each service against JWKS, with roles from `realm_access`.
  - The orchestrator calls the other services as a `system` service account (client credentials).
  - CNAM additionally requires a WS-Security UsernameToken.
  - Containers run as non-root.
- **Idempotency:** `Idempotency-Key` on care-portal writes, `referenceDemande` on CNAM requests, and an idempotency key on device provisioning. Workflow IDs make retries and compensations safe.
