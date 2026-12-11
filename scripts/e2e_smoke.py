#!/usr/bin/env python3
"""HAD Connect end-to-end smoke test, run against the full stack through Kong.

    docker compose up -d --build && python scripts/e2e_smoke.py

Standard library only. Prints PASS/FAIL per check; exit code 1 if any check fails.
"""
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

API = os.environ.get("API_URL", "http://localhost:8000")
KC = os.environ.get("OIDC_TOKEN_URL", "http://localhost:8081/realms/had-connect/protocol/openid-connect/token")
PASSWORD = os.environ.get("DEMO_PASSWORD", "Passw0rd!")
ESCALATION_TIMEOUT_S = int(os.environ.get("ESCALATION_TIMEOUT_S", "60"))

P01 = "a0000000-0000-4000-8000-000000000001"
P10 = "a0000000-0000-4000-8000-000000000010"
P11 = "a0000000-0000-4000-8000-000000000011"
P12 = "a0000000-0000-4000-8000-000000000012"

results: list[tuple[str, bool, str]] = []


def check(name: str, ok: bool, detail: str = "") -> bool:
    results.append((name, ok, detail))
    print(f"{'PASS' if ok else 'FAIL'}  {name}{f'  ({detail})' if detail else ''}", flush=True)
    return ok


def http(method: str, url: str, token: str | None = None, body=None, form: dict | None = None):
    headers = {"X-Request-ID": f"e2e-{uuid.uuid4().hex[:12]}"}
    data = None
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if form is not None:
        data = urllib.parse.urlencode(form).encode()
        headers["Content-Type"] = "application/x-www-form-urlencoded"
    elif body is not None:
        data = json.dumps(body).encode()
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            raw = r.read()
            return r.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, json.loads(raw)
        except ValueError:
            return e.code, raw.decode(errors="replace")


def token(user: str, wait_s: float = 180) -> str:
    """Password grant; waits for Keycloak to finish starting (it is the slowest container)."""
    deadline = time.monotonic() + wait_s
    while True:
        try:
            status, body = http("POST", KC, form={"grant_type": "password", "client_id": "web", "username": user, "password": PASSWORD})
            if status == 200:
                return body["access_token"]
            problem = f"HTTP {status} {body}"
        except OSError as e:  # connection refused/reset while Keycloak boots
            problem = str(e)
        if time.monotonic() > deadline:
            raise SystemExit(f"cannot get a token for {user}: {problem}")
        time.sleep(3)


def gql(tok: str, query: str, variables: dict | None = None) -> dict:
    status, body = http("POST", f"{API}/graphql", tok, {"query": query, "variables": variables or {}})
    if status != 200 or body.get("errors"):
        raise RuntimeError(f"GraphQL HTTP {status}: {body}")
    return body["data"]


def wait_for(fn, timeout_s: float, every_s: float = 2.0):
    """Poll fn() until it returns a truthy value or the timeout elapses; returns the last value."""
    deadline = time.monotonic() + timeout_s
    value = None
    while time.monotonic() < deadline:
        try:
            value = fn()
        except Exception as e:  # noqa: BLE001 - keep polling through transient errors
            value = None
            last_error = e  # noqa: F841
        if value:
            return value
        time.sleep(every_s)
    return value


def admit(tok: str, patient_id: str, ward_id: str):
    status, body = http("POST", f"{API}/api/v1/workflows/admissions", tok, {"patientId": patient_id, "wardId": ward_id})
    return status, body


def workflow(tok: str, wf_id: str) -> dict:
    return http("GET", f"{API}/api/v1/workflows/{wf_id}", tok)[1]


def main() -> int:
    print(f"HAD Connect E2E smoke against {API}\n")
    coord, doctor, nurse = token("coordinator1"), token("doctor1"), token("nurse1")
    check("Keycloak issues tokens for coordinator1, doctor1, nurse1", True)

    # --- gateway + RBAC
    status, _ = http("GET", f"{API}/api/v1/workflows")
    check("Kong rejects an anonymous call to the orchestrator", status == 401, f"HTTP {status}")
    status, _ = http("POST", f"{API}/api/v1/workflows/admissions", nurse, {"patientId": P10, "wardId": "ward-pneumo"})
    check("A nurse cannot start an admission", status == 403, f"HTTP {status}")

    # --- SOAP quote through the orchestrator
    status, q = http("POST", f"{API}/api/v1/quotes", coord, {"patientId": P12, "equipment": [], "durationDays": 14})
    check("CNAM quote for P12 (no APCI) is 80%", status == 200 and q.get("taux") == 80, f"HTTP {status} {q}")

    # --- Workflow 1: AdmissionHAD
    status, body = admit(coord, P10, "ward-pneumo")
    if status == 409:
        check("P10 admission COMPLETED (already admitted earlier, 409)", True, "re-run on a non-fresh stack")
    else:
        wf_id = body.get("workflowId") if isinstance(body, dict) else None
        wf = wait_for(lambda: (w := workflow(coord, wf_id)) and w["status"] != "RUNNING" and w, 30, 1) if wf_id else None
        steps = [f"{s['protocol']}:{s['name']}" for s in (wf or {}).get("steps", [])]
        check("P10 admission COMPLETED within 30 s across REST, SOAP, gRPC and GraphQL",
              bool(wf) and wf["status"] == "COMPLETED" and {"REST", "SOAP", "gRPC", "GraphQL"} <= {s.split(":")[0] for s in steps},
              f"{(wf or {}).get('status')} {steps}")
    dev = wait_for(lambda: next((d for d in http("GET", f"{API}/api/v1/sim/devices", coord)[1] if d["patientId"] == P10 and d["streaming"]), None), 30)
    check("P10's provisioned device is streaming in the simulator", bool(dev), str(dev))
    on_ward = wait_for(lambda: (gql(doctor, "query($id: ID!){ patient(id:$id){ admission { status bedNumber } latestVitals { heartRate } } }", {"id": P10})["patient"] or {}).get("latestVitals"), 30)
    check("P10 appears on the virtual ward with live vitals", bool(on_ward), str(on_ward))

    status, body = admit(coord, P11, "ward-cardio")
    wf11 = wait_for(lambda: (w := workflow(coord, body["workflowId"])) and w["status"] != "RUNNING" and w, 30, 1) if status == 202 else None
    check("P11 admission (expired rights) is REJECTED by CNAM", bool(wf11) and wf11["status"] == "REJECTED", f"HTTP {status} {(wf11 or {}).get('status')}")

    # --- Workflow 2: DeteriorationEscalation
    p01_device = next(d for d in http("GET", f"{API}/api/v1/sim/devices", coord)[1] if d["patientId"] == P01)
    started = time.time()
    status, _ = http("POST", f"{API}/api/v1/sim/devices/{p01_device['deviceId']}/scenario", coord, {"scenario": "sepsis"})
    check("Sepsis scenario applied to P01's device", status == 200, f"HTTP {status}")
    try:
        alert = wait_for(lambda: next((a for a in gql(doctor, "{ alerts(filter:{status:OPEN}, limit:100){ id patientId type raisedAt } }")["alerts"]
                                       if a["patientId"] == P01), None), 90)
        check("An OPEN alert for P01 reaches the ward (GraphQL) within 90 s", bool(alert), f"{alert} after {time.time() - started:.0f}s")

        def escalated():
            for w in http("GET", f"{API}/api/v1/workflows?type=DeteriorationEscalation&limit=20", coord)[1]:
                names = [s["name"] for s in w["steps"]]
                if w["patientId"] == P01 and any(n.startswith(("L2_", "L3_")) for n in names):
                    return w["id"], names
            return None
        esc = wait_for(escalated, ESCALATION_TIMEOUT_S + 30)
        check("P01's escalation reached level 2 or higher (urgent visit / ambulance)", bool(esc), str(esc))

        ambulances = http("GET", f"{API}/api/v1/interventions?patientId={P01}&type=AMBULANCE", coord)[1]
        n = ambulances.get("total", 0) if isinstance(ambulances, dict) else 0
        check("At most one ambulance dispatched for P01", n <= 1, f"{n} ambulance interventions")

        open_ids = [a["id"] for a in gql(nurse, "{ alerts(filter:{status:OPEN}, limit:100){ id patientId } }")["alerts"] if a["patientId"] == P01]
        for i in open_ids:
            gql(nurse, "mutation($id: ID!){ acknowledgeAlert(alertId:$id){ id status } }", {"id": i})
        left = [a for a in gql(nurse, "{ alerts(filter:{status:OPEN}, limit:100){ patientId } }")["alerts"] if a["patientId"] == P01]
        check("A nurse acknowledges P01's alerts", bool(open_ids) and not left, f"{len(open_ids)} acknowledged, {len(left)} left")
    finally:
        http("POST", f"{API}/api/v1/sim/devices/{p01_device['deviceId']}/scenario", coord, {"scenario": "stable"})

    failed = [r for r in results if not r[1]]
    print(f"\n{len(results) - len(failed)}/{len(results)} checks passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
