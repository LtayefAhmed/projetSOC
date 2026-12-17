# HAD Connect: full demo scenario

A single story that walks through every part of the project in about 20 minutes. Each step says what to click, what the
audience should see, and which part of the project it proves.

**The story:** HAD Connect runs a virtual ward for patients being treated at home.
- Mouna Sassi (P10, COPD) is admitted into the ward.
- Mohamed Ben Salah (P01, heart failure) deteriorates at home: the system escalates from the nurse to the doctor, then
  to an ambulance, until someone acknowledges the alert.
- Along the way we show the insurer refusing a patient, a rollback when a service is down, and the patient and
  family side of the app.

---

## 0. Before the professor arrives (5 minutes)

Start from a clean database so every patient is in its seeded state:

```bash
cd projetSOC
cp .env.example .env          # escalation steps every 20 s instead of 60 s: the ladder fits in the demo
docker compose down -v        # wipes demo data only
docker compose up -d          # images are already built; add --build only after changing code
                              # (if --build fails with "failed to execute bake", prefix COMPOSE_BAKE=false)
docker compose ps             # wait until every service shows (healthy), about 1-2 minutes for Keycloak
python scripts/e2e_smoke.py   # optional rehearsal: 13/13 checks should pass
```

If you ran the smoke test, run `docker compose down -v && docker compose up -d` again: it admits P10 and triggers
sepsis on P01, and you want to do both live.

Open **two browser windows that do not share cookies**, because a Keycloak sign-in replaces the previous one in the
same browser:
- **Window A (normal):** coordinator and admin.
- **Window B (private/incognito):** nurse, then patient and caregiver.

Every account uses the password `Passw0rd!`.

---

## Act 1: the architecture is real (admin1, 2 min)

Covers: service discovery, the gateway, one service per protocol, health checks.

1. Window A: open http://localhost:5173. The sign-in page shows a live 3D ward (an illustration with invented
   patients, no real data before sign-in). Click **admin1** and sign in.
2. Open **System**.
   - The 3D constellation shows Kong in the centre and the 6 services on the Consul ring, with packets coloured by
     protocol: REST blue, SOAP amber, GraphQL pink, gRPC green.
   - The table below lists each service, its protocol, its instance count and its health. It refreshes every 5 s.
3. Click **Consul service registry** (http://localhost:8500). Every service is registered with a `protocol=` tag and a
   passing health check.
4. Say: *"Kong is the only entry point (port 8000). It finds services through Consul DNS, so no URL is hard-coded."*

**Contracts, in the same panel or in a terminal:**
- **REST:** **Care portal API (OpenAPI)** opens Swagger at http://localhost:8000/api/v1/docs.
- **SOAP:** **CNAM WSDL** at http://localhost:8000/soap/cnam.wsdl.
- **GraphQL and gRPC:** the schema files are `contracts/graphql/schema.graphql` and
  `contracts/proto/telemetry/v1/telemetry.proto`.

**Security in one line:**

```bash
curl -i http://localhost:8000/api/v1/workflows     # 401: Kong and the service reject calls without a Keycloak token
```

---

## Act 2: admitting a patient, one workflow across 4 protocols (coordinator1, 4 min)

Covers: the orchestrator, the saga, SOAP, REST, gRPC and GraphQL in one business flow.

1. Window A: sign out, then sign in as **coordinator1**. Open **Admissions**.
2. **Insurer quote:** in *1. Choose a patient waiting for admission* pick **P12 Sonia Dridi**, then click *Update the
   quote*. CNAM answers over SOAP: **80%** coverage, because she has no chronic-disease (APCI) code. Don't admit her.
3. **Refusal:** pick **P11 Ridha Ayari**, then click *Start admission*. The relay lights up and stops at the second
   SOAP step, and the status reads **Rejected by CNAM: the patient's insurance rights have expired**. Say: *"A business
   refusal stops the workflow cleanly, and nothing was booked."*
4. **Success:** pick **P10 Mouna Sassi** (COPD). The quote shows 100%. Click *Start admission*. Watch the 3D relay and the
   timeline fill in, step by step:

   | # | Step | Protocol | What it does |
   |---|---|---|---|
   | 1 | Load patient profile | REST | care-portal |
   | 2 | Check APCI eligibility | SOAP | CNAM (legacy insurer, WS-Security) |
   | 3 | Request prior authorisation | SOAP | CNAM returns an authorisation number |
   | 4 | Book first nurse visit and equipment | REST | care-portal, with an Idempotency-Key |
   | 5 | Provision the home device | gRPC | telemetry; the device starts streaming |
   | 6 | Assign a virtual bed | GraphQL | ward-command |

   Expand a *Response* under a step to show the real payload. Point at the **Request ID**: the same correlation ID
   follows the request through every service's logs.

---

## Act 3: the ward lives (nurse1, 3 min)

Covers: GraphQL queries and subscriptions over WebSocket, real-time gRPC streaming, NEWS2 scoring.

1. Window B: sign in as **nurse1**. The **Ward** page opens.
2. Switch to the **HAD Pulmonology** tab. **Mouna Sassi** now has a house on the 3D map and a row on the board, with
   vitals refreshing every few seconds. Say: *"The simulator streams vitals to telemetry over gRPC. Telemetry computes
   the NEWS2 early-warning score. The ward gets it through GraphQL subscriptions."*
3. On the map you can drag to rotate and scroll to zoom. **Click a house** and that patient's drawer opens with:
   - live charts (heart rate, SpO₂, respiration, NEWS2);
   - the NEWS2 breakdown by parameter;
   - medication adherence and contact details.

   Close it with Esc.
4. Optional: open DevTools, Network tab, to show the `/graphql` POST calls and the `ws` subscription.

---

## Act 4: deterioration and the escalation ladder (3 min, the highlight)

Covers: the second orchestrated workflow, timers, the "emergency before billing" rule, acknowledgement.

Timings below were measured on the running stack with `ESCALATION_TIMEOUT_S=20`.

**4a. Sepsis: the level follows how bad the patient is (P01).**
1. Window A (coordinator1): open **Demo** and click **Sepsis on P01**.
2. Window B (nurse1): switch to the **HAD Cardiology** tab.
   - **About 25 s:** NEWS2 reaches 5 (medium). **Mohamed Ben Salah** climbs to the top of the board in orange, his
     beacon rises, a red ripple appears, and an alert card arrives **directly at level 2**: an urgent home visit is
     booked (REST) and the sheet is published (GraphQL).
   - **About 15 s later:** NEWS2 reaches 7 or more (high). A new alert **takes over at level 3**: the ambulance is
     dispatched (REST) *in parallel with* the CNAM emergency-transport request (SOAP). On the map an **ambulance drives
     from the hospital to the house**.
3. Window A, Demo page, under **Escalations**: two lines for P01. The first ends with *superseded by alert* (the
   worse alert took over), the second shows the level 3 steps and *absorb repeat alert* (the heart-rate threshold
   breach is counted as the same deterioration, so there is **one** ambulance).
4. Say: *"If CNAM is slow or down, the ambulance still leaves, and coverage is marked pending verification. Billing
   never blocks an emergency."*
5. Window B: the nurse clicks **Acknowledge all N**. The card moves to *Recently handled*.
6. Window A: click **Reset all to stable**.

**4b. Nobody answers: the ladder climbs on its own (P04), if time allows.**
1. Window A, Demo page: in **P04, Amel Gharbi**'s row pick **Hypoglycemia**, then **Apply**.
2. Window B, Cardiology tab: **about 20 s** later an alert card arrives at **level 1** (sheet on the ward) with a
   countdown. Do not acknowledge. **+20 s:** level 2 (urgent care booked). **+20 s:** level 3 (ambulance and CNAM).
3. Or acknowledge during level 1 to show that the climb stops.
4. **Reset all to stable**.

Two more scenarios:
- **Fall on P03:** a fall with no movement afterwards goes straight to level 3 (ambulance).
- **Silence P05:** the device stops sending. After a delay the alert asks to call the patient or caregiver, then books a
  teleconsultation. It never sends an ambulance.

**Rehearsal trap:** for 15 minutes after an escalation, a new alert of the same kind for the same patient is absorbed
into it instead of starting a new ladder (no second ambulance). If you rehearse act 4, reset with
`docker compose down -v && docker compose up -d` before the real demo.

---

## Act 5: resilience (optional, 3 min, impresses technical juries)

Covers: saga rollback, retries, service discovery after a restart.

**Rollback (compensation):**
1. Stop telemetry:
   ```bash
   docker compose stop telemetry
   ```
2. As coordinator1, admit **P09 Youssef Chaabane**. Steps 1 to 4 succeed, then step 5 (gRPC) fails. Watch the 3D packet
   **run back in red** and the steps marked **Rolled back**: the CNAM authorisation is cancelled over SOAP and the
   visit and deliveries are cancelled over REST. The status reads **Rolled back**.
3. Start telemetry again:
   ```bash
   docker compose start telemetry
   ```
   Admit P09 again: it completes. The rollback left nothing behind to block him.

**The ambulance retries:**
1. Stop care-portal:
   ```bash
   docker compose stop care-portal
   ```
2. Click **Fall on P03**. While care-portal is down, the ward board can't load patient names; that's expected. The escalation's sheet shows *ambulance request failed*, and the escalation stays open and
   retries every 5 s.
3. Start care-portal again:
   ```bash
   docker compose start care-portal
   ```
   Within seconds the ambulance is dispatched, with the same idempotency key, so there is never a second ambulance.

**Services can move:**
```bash
docker compose up -d --force-recreate telemetry
```
The container gets a new address. Consul learns it and the ward board resumes on its own, with no restart of the other
services.

---

## Act 6: the patient and family side (patient1, caregiver1, 2 min)

Covers: role-based access, delegation scopes, the REST portal.

1. Window B: sign out, then sign in as **patient1** (Mohamed Ben Salah). The page shows:
   - **Today's medication:** click *Mark as taken* once (a double click records two intakes, a known limitation).
   - **Next visits** and **Equipment at home**.
   - **Family and caregivers:** caregiver1 (his daughter) can see *home visits* and *medication*.
2. Change what his daughter sees: click **Revoke access** on caregiver1, then in the form type `caregiver1`, tick
   **Home visits** only, and click **Give access**. (A caregiver has one delegation at a time, so granting again
   without revoking first is refused. The *Vital signs summary* box is accepted but no page uses it yet.)
3. Sign out, then sign in as **caregiver1**. She still sees the visits and equipment, but the medication panel now
   reads *This part of the care plan is not shared with you*.
4. To prove the access rules:
   - patient1 and caregiver1 have no access to the Ward, Admissions or System pages;
   - the API refuses a patient trying to read another patient's file (HTTP 403).

---

## What each requirement maps to (for questions)

| Cahier requirement | Where it is shown |
|---|---|
| At least 4 services with different protocols | Act 1 table: SOAP (cnam-soap, Java Spring-WS), REST (care-portal, FastAPI), GraphQL (ward-command, Apollo), gRPC (telemetry, Go) |
| Orchestrator with business workflows | Act 2 (admission saga), Act 4 (escalation ladder), Act 5 (rollback) |
| API Gateway | Act 1: Kong on :8000, the 401 without a token, every page's calls go through it |
| Service discovery | Act 1 Consul UI; Act 5 recreated telemetry |
| A single web client | Every act: one React app, pages by role |
| One Dockerfile per microservice | `services/*/Dockerfile`; each image runs its tests while building |
| Documentation | `contracts/soap/cnam-had.wsdl`, `contracts/openapi/care-portal.yaml`, `contracts/graphql/schema.graphql`, `contracts/proto/telemetry/v1/telemetry.proto`, `docs/adr/` |
| Security | Keycloak (OIDC with PKCE for the web app, client credentials for the orchestrator), roles per page, WS-Security on SOAP |

## If something goes wrong during the demo

| Symptom | Fix |
|---|---|
| Sign-in page loops or shows an error | Keycloak is still starting: wait 30 s, then reload |
| No alert after sepsis | Check that the Demo page shows P01's device as *sepsis*; alerts take 20 to 40 s |
| A patient is "already admitted" (409) | Use another eligible patient (P09 or P10), or reset with `docker compose down -v && docker compose up -d` |
| The 3D views are blank | The browser has WebGL disabled; the tables underneath carry the same information |
