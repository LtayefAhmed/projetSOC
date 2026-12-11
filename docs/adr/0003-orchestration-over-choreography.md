# ADR 0003: Orchestrated sagas rather than choreography

**Status:** accepted, 2026-12-10

## Context
The two business workflows cross every service and protocol. Admitting a patient involves REST, SOAP ×2, REST, gRPC and GraphQL. Escalating a deterioration involves gRPC, REST, SOAP, REST and GraphQL with timers. Both need compensation and an auditable trail the coordinator can watch.

## Decision
A dedicated orchestrator (Python, FastAPI) runs both workflows as explicit sagas:
- Each step has a protocol, an action and an optional compensation. Steps are persisted (`workflow_instances`, `workflow_steps`) with timings, details and errors.
- **AdmissionHAD.** A business refusal (CNAM `REFUSE`) ends as `REJECTED`. A technical failure runs the compensations in reverse (cancel the CNAM authorisation, cancel visits and deliveries, decommission the device) and ends as `COMPENSATED`. Every side-effecting call carries an idempotency key derived from the workflow ID.
- **DeteriorationEscalation.** Telemetry alerts arrive over a replayable gRPC stream whose cursor (`event_seq`) is persisted, so a restart neither loses nor double-handles alerts. A ladder L1 → L2 → L3 advances on persisted timers.
  - One escalation per patient: repeat alerts are absorbed.
  - A more severe alert supersedes the running escalation, so a patient never gets two ambulances.
  - Acknowledging an alert stops the escalation.

## Consequences
- The whole workflow is readable in one place and visible in the UI as a timeline.
- Compensation order is deterministic.
- The orchestrator is a single point of coordination. It is stateless apart from its own Postgres database, and it resumes timers and the alert cursor after a restart.
- Choreography would have scattered the ladder's timing rules across services and made "why did the ambulance leave?" hard to answer.
