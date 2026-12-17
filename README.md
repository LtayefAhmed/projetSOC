# HAD Connect

**A virtual ward for hospitalisation at home, built as a service-oriented system that uses SOAP, REST, GraphQL and gRPC.**

![SOAP](https://img.shields.io/badge/SOAP-Spring--WS-6DB33F)
![REST](https://img.shields.io/badge/REST-FastAPI-009688)
![GraphQL](https://img.shields.io/badge/GraphQL-Apollo-311C87)
![gRPC](https://img.shields.io/badge/gRPC-Go-00ADD8)
![Gateway](https://img.shields.io/badge/gateway-Kong-003459)
![Auth](https://img.shields.io/badge/auth-Keycloak-4D4D4D)
![Docker Compose](https://img.shields.io/badge/run-docker%20compose-2496ED)

HAD Connect monitors patients who recover at home instead of in a hospital bed (*Hospitalisation À Domicile*). Connected devices stream vital signs. The platform computes a **NEWS2** early-warning score and puts every patient on a live virtual ward board. When a patient deteriorates, an escalation ladder notifies the nurse, then books an urgent home visit, then dispatches an ambulance. CNAM (Tunisian national health insurance) coverage is checked along the way.

It was built for the *Service Oriented Computing* course (3rd year ING GINF) on the theme **Smart Healthcare**.

> For the interactive architecture page (diagram, both workflows, technology choices), open [`docs/architecture.html`](docs/architecture.html) in a browser.

---

## Contents

- [Architecture](#architecture)
- [Services](#services)
- [Business workflows](#business-workflows)
- [Quick start](#quick-start)
- [Demo](#demo)
- [Testing](#testing)
- [Contracts](#contracts)
- [Cross-cutting concerns](#cross-cutting-concerns)
- [Repository layout](#repository-layout)

---

## Architecture

```mermaid
flowchart LR
    web["Web client<br/>React 19 · :5173"]
    kc["Keycloak<br/>OIDC"]
    kong["Kong gateway<br/>:8000"]
    consul["Consul<br/>registry + DNS"]

    subgraph services["Services (one PostgreSQL database each)"]
        cnam["cnam-soap<br/>SOAP · Java"]
        care["care-portal<br/>REST · Python"]
        ward["ward-command<br/>GraphQL · TypeScript"]
        orch["orchestrator<br/>sagas · Python"]
        tel["telemetry<br/>gRPC · Go"]
        sim["device-simulator<br/>Go"]
    end

    web -- "login (PKCE)" --> kc
    web -- "JWT" --> kong
    kong -- "routes via Consul DNS" --> cnam & care & ward & orch & sim
    kong -.-> consul
    orch -- SOAP --> cnam
    orch -- REST --> care
    orch -- GraphQL --> ward
    orch -- gRPC --> tel
    sim -- "gRPC vitals stream" --> tel
    ward -- "gRPC" --> tel
    ward -- REST --> care
```

Each of the four core services owns a single protocol. The **orchestrator** drives the business workflows across all four. **Kong** is the single entry point, resolving services through **Consul**. **Keycloak** issues the tokens that every service validates on its own.

## Services

| Service | Protocol | Stack | What it owns |
|---|---|---|---|
| `cnam-soap` | **SOAP** (WS-Security UsernameToken) | Java 21, Spring Boot 3, Spring-WS (contract-first) | Chronic-disease (APCI) eligibility, prior authorisations with a SHA-256 attestation, coverage quotes |
| `care-portal` | **REST** (OpenAPI 3) | Python 3.12, FastAPI, SQLAlchemy | Patients, caregivers and delegations, home visits, equipment deliveries, medication and adherence, interventions |
| `ward-command` | **GraphQL** (queries, mutations, subscriptions over WebSocket) | TypeScript, Apollo Server 4, graphql-ws, DataLoader | Virtual wards and beds, consolidated patient view, live alerts, intervention sheets |
| `telemetry` | **gRPC** (bidirectional and server streaming) | Go 1.23, grpc-go, pgx | Device provisioning, vital-sign streams, NEWS2, alert engine with a replayable alert stream |
| `orchestrator` | REST; client of all four | Python, FastAPI, zeep, httpx, grpc.aio | The two business workflows as persisted sagas |
| `device-simulator` | gRPC client and a small HTTP control API | Go | Simulated home devices with clinical scenarios (sepsis, COPD desaturation, fall, hypoglycaemia...) |
| `web` | single client | React 19, Vite, Tailwind, Apollo Client, TanStack Query, react-three-fiber | Ward board and 3D ward map, admissions, demo panel, patient portal, system view |

**Infrastructure:**
- **Kong 3.8**: DB-less API gateway and single entry point (`:8000`).
- **Consul 1.20**: service registry and health checks; Kong routes through Consul DNS.
- **Keycloak 26**: OIDC, with PKCE for the web client and client credentials for the orchestrator.
- **PostgreSQL 16**: one database and one user per service.

Every service has its own multi-stage Dockerfile, and each image build runs that service's test suite.

## Business workflows

### 1. AdmissionHAD: one saga, six steps, four protocols

The coordinator admits a patient:

1. Load the patient profile (**REST**, care-portal).
2. Check APCI eligibility (**SOAP**, CNAM).
3. Request CNAM prior authorisation (**SOAP**, idempotent `referenceDemande`).
4. Book the first nurse visit and the equipment deliveries (**REST**, `Idempotency-Key`).
5. Provision the monitoring device with pathology-specific thresholds (**gRPC**, telemetry).
6. Assign a virtual bed (**GraphQL**, ward-command).

A CNAM refusal ends the saga as **Rejected**. A technical failure compensates the completed steps in reverse order and ends the saga as **Rolled back**. Sagas are persisted and resume after an orchestrator restart.

### 2. DeteriorationEscalation: an escalation ladder

Telemetry raises an alert, and the orchestrator consumes it from the replayable gRPC stream:

| Level | Action |
|---|---|
| **L1** | The nurse is notified, and an intervention sheet appears on the ward (GraphQL). |
| **L2** | After a timeout without acknowledgement, an urgent home visit is booked (REST). |
| **L3** | An ambulance is dispatched (REST) while CNAM emergency-transport cover is requested (SOAP). |

**Emergency care never waits for billing.** If CNAM is slow, the ambulance still leaves and coverage is marked *pending verification*. Each patient has one escalation:
- Alerts describing the same deterioration (NEWS2, hypoglycaemia, per-patient thresholds) are absorbed into it.
- A more severe alert supersedes it.
- Acknowledging the alert stops it.

Design decisions are recorded as ADRs in [`docs/adr/`](docs/adr):

- Kong gateway
- Consul discovery
- Orchestration over choreography
- NEWS2
- Emergency over billing

## Quick start

**Prerequisites:**
- Docker Desktop, or Docker Engine with Compose v2.
- About 6 GB of free RAM.
- Ports `5173`, `8000`, `8081` and `8500` free.

```bash
git clone https://github.com/LtayefAhmed/projetSOC.git
cd projetSOC
cp .env.example .env          # optional: every value has a default; this one shortens the escalation timeout to 20 s
docker compose up -d --build
```

The first build takes a few minutes, because Maven, Go and npm dependencies are downloaded and every service image runs its tests. Once `docker compose ps` shows everything as healthy:

| URL | What |
|---|---|
| http://localhost:5173 | Web client |
| http://localhost:8000 | Kong gateway (all APIs) |
| http://localhost:8000/api/v1/docs | care-portal OpenAPI (Swagger UI) |
| http://localhost:8000/soap/cnam.wsdl | CNAM WSDL |
| http://localhost:8500 | Consul UI |
| http://localhost:8081 | Keycloak (admin / admin) |

### Seeded accounts

All accounts use the password `Passw0rd!`.

| User | Role | Sees |
|---|---|---|
| `nurse1`, `doctor1` | clinical staff | Ward board, alerts, patient details, acknowledge |
| `coordinator1` | HAD coordinator | Admissions, demo panel, ward |
| `admin1` | administrator | Everything, plus the System page |
| `patient1` | patient (Mohamed Ben Salah, P01) | Own medication, visits, equipment, caregiver access |
| `caregiver1` | caregiver delegated by P01 | Only what P01 shared |

### Seeded patients

| Patients | Starting state |
|---|---|
| P01–P08 | Already admitted |
| P09, P10 | Eligible for admission |
| P11 | CNAM rights expired, so the admission is rejected |
| P12 | No chronic-disease coverage: 80% instead of 100% |

`AUTH_MODE=dev docker compose up -d` replaces Keycloak with trusted `X-User-*` headers and a user picker in the web client. Use it for debugging only.

## Demo

[`docs/demo-scenario.md`](docs/demo-scenario.md) contains the full scripted walkthrough (about 20 minutes). Here is the short version (about 6 minutes):

1. **System.** Sign in as `admin1`. Every service is up and registered in Consul with its protocol.
2. **Admission.** Sign in as `coordinator1` and open *Admissions*.
   - Pick **P10**. The CNAM quote arrives over SOAP. Click *Start admission* and watch the six steps complete live, each tagged with its protocol.
   - Admit **P11**. CNAM refuses (rights expired), and the saga stops as *Rejected by CNAM*.
3. **Ward.** Sign in as `nurse1` in another window. P10 sits on the Pulmonology ward with live vitals, sorted by NEWS2. Click a patient to see the live trend, the NEWS2 breakdown, medication adherence and contacts.
4. **Deterioration.** As the coordinator, open *Demo* and click **Sepsis on P01**. P01 turns red on the nurse's board, and the alert climbs through L1, L2 and L3 with a countdown. The escalation timeline shows the urgent visit, then the ambulance with CNAM emergency cover.
5. **Acknowledge.** The nurse clicks *Acknowledge*, and the escalation stops. Also try **Fall on P03** (straight to L3) and **Silence P05** (device silent).
6. **Patient side.** Sign in as `patient1` to see the medication checklist and visits, and to grant or revoke caregiver access. Then sign in as `caregiver1`, who sees only the shared scopes.

## Testing

### Unit and integration tests

Each service's tests run in its Docker test stage:

```bash
docker build -f services/cnam-soap/Dockerfile        --target test .   # JUnit 5, MockWebServiceClient + real HTTP
docker build -f services/care-portal/Dockerfile      --target test .   # pytest
docker build -f services/ward-command/Dockerfile     --target test .   # vitest
docker build -f services/telemetry/Dockerfile        --target test .   # go test
docker build -f services/device-simulator/Dockerfile --target test .   # go test
docker build -f services/orchestrator/Dockerfile     --target test .   # pytest: sagas, escalation ladder, replay
```

### End-to-end smoke test

This runs against the live stack, through Kong, with real Keycloak tokens. It needs only the Python standard library:

```bash
python scripts/e2e_smoke.py
```

It checks:
- gateway security and RBAC;
- the CNAM quote;
- a P10 admission completing across the four protocols;
- device streaming, and P10 appearing on the ward;
- the P11 rejection;
- sepsis on P01 producing one escalation, with at most one ambulance;
- the nurse acknowledging the alert.

### Testing each protocol with its own tool

[`docs/protocol-tests/`](docs/protocol-tests) contains a test kit for each protocol:

| Protocol | Tool | Kit |
|---|---|---|
| REST, GraphQL, SOAP | Postman | `had-connect.postman_collection.json`: 32 requests with checks |
| SOAP | SoapUI | Ready-made envelopes in `soap/`, including WS-Security and XSD faults |
| GraphQL subscriptions | Node | `graphql-subscription.js` |
| gRPC | Postman gRPC, grpcurl | Publish port 50051 with the test override (below) |

To publish the gRPC port with the test override:

```bash
docker compose -f docker-compose.yml -f docker-compose.grpc-test.yml up -d telemetry   # telemetry on localhost:50051, reflection on
```

## Contracts

The services are generated from these files, not hand-copied from them:
- JAXB classes are generated from the XSD.
- Go and Python stubs are generated from the `.proto`.
- Apollo loads the GraphQL SDL directly.

| Contract | Location |
|---|---|
| WSDL (exported) and XSD (source of truth) | [`contracts/soap/cnam-had.wsdl`](contracts/soap/cnam-had.wsdl), [`contracts/soap/cnam-had.xsd`](contracts/soap/cnam-had.xsd) |
| OpenAPI 3 (exported) | [`contracts/openapi/care-portal.yaml`](contracts/openapi/care-portal.yaml) |
| GraphQL SDL | [`contracts/graphql/schema.graphql`](contracts/graphql/schema.graphql) |
| Protocol Buffers | [`contracts/proto/telemetry/v1/telemetry.proto`](contracts/proto/telemetry/v1/telemetry.proto) (linted with `buf`) |
| Seed data shared by all services | [`contracts/seed/seed.json`](contracts/seed/seed.json) |

## Cross-cutting concerns

- **Correlation.** Kong assigns `X-Request-ID`. Services propagate it as an HTTP header, as gRPC metadata (`x-request-id`) and as a SOAP header (`RequestId`). Every service logs JSON lines that include `request_id`.
- **Errors.** REST services answer with RFC 9457 `application/problem+json`.
- **Security.**
  - Each service validates Keycloak JWTs against JWKS, with roles taken from `realm_access`.
  - The orchestrator calls the other services as a `system` service account (client credentials).
  - CNAM also requires a WS-Security UsernameToken.
  - Containers run as non-root.
- **Gateway policies.** Kong applies CORS, rate limiting and request-size limits.
- **Idempotency.**
  - `Idempotency-Key` on care-portal writes.
  - `referenceDemande` on CNAM requests.
  - An idempotency key on device provisioning.
  - Workflow IDs make retries and compensations safe.

## Repository layout

```
.
├── contracts/            # WSDL/XSD, OpenAPI, GraphQL SDL, .proto, shared seed data
├── services/
│   ├── cnam-soap/        # SOAP: Java / Spring-WS
│   ├── care-portal/      # REST: Python / FastAPI
│   ├── ward-command/     # GraphQL: TypeScript / Apollo
│   ├── telemetry/        # gRPC: Go
│   ├── orchestrator/     # sagas: Python
│   └── device-simulator/ # simulated home devices: Go
├── web/                  # React client
├── gateway/              # Kong declarative config
├── infra/                # Consul, Keycloak realm, PostgreSQL init
├── scripts/              # end-to-end smoke test
├── docs/                 # architecture page, ADRs, demo scenario, protocol test kit
├── docker-compose.yml
└── docker-compose.grpc-test.yml
```

> **Note.** The credentials in `.env.example` and in the Keycloak realm are local demo defaults. Change them before exposing the stack anywhere.
