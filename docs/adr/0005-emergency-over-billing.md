# ADR 0005: Emergency care is never blocked by billing

**Status:** accepted, 2026-12-10

## Context
At level 3 the orchestrator must both dispatch an ambulance (REST, care-portal) and obtain CNAM emergency-transport cover (SOAP). The CNAM service can be slow or down. Waiting on it would delay an ambulance for a patient with NEWS2 ≥ 7.

## Decision
The ambulance dispatch and the CNAM `TRANSPORT_URGENCE` authorisation run concurrently. The SOAP call has its own short timeout:
- If CNAM answers in time, the intervention sheet records `ACCORDED` (CNAM always grants emergency transport at 100%).
- If it times out or fails, the ambulance is still dispatched and the sheet records `PENDING_VERIFICATION` for the billing team to regularise.

## Consequences
- Clinical safety does not depend on the slowest, most external dependency.
- `test_news2_high_dispatches_ambulance_even_when_cnam_is_slow` pins the rule: a 5 s CNAM delay still dispatches in under 2 s.
- Some coverage is settled after the fact. The sheet's `coverageStatus` makes those cases visible rather than silent.
