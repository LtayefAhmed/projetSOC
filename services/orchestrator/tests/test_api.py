import asyncio

import httpx
import pytest

from app.main import create_app
from tests.conftest import PATIENTS


COORD = {"X-User-Id": "coordinator1", "X-User-Roles": "coordinator"}


def client(app):
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


async def test_concurrent_admissions_for_same_patient_one_accepted_one_conflict(deps):
    gate = asyncio.Event()
    orig = deps.portal.get_patient

    async def slow_get_patient(pid):
        await gate.wait()
        return await orig(pid)

    deps.portal.get_patient = slow_get_patient
    app = create_app(deps)
    body = {"patientId": PATIENTS["P09"]["id"], "wardId": "ward-cardio"}
    async with client(app) as c:
        r1, r2 = await asyncio.gather(
            c.post("/api/v1/workflows/admissions", json=body, headers=COORD),
            c.post("/api/v1/workflows/admissions", json=body, headers=COORD),
        )
        gate.set()
    codes = sorted([r1.status_code, r2.status_code])
    assert codes == [202, 409]
    assert r2.headers["content-type"].startswith("application/problem+json") or r1.headers["content-type"].startswith("application/problem+json")


async def test_already_admitted_patient_gets_409(deps):
    deps.ward.admitted.add(PATIENTS["P01"]["id"])
    async with client(create_app(deps)) as c:
        r = await c.post("/api/v1/workflows/admissions", json={"patientId": PATIENTS["P01"]["id"], "wardId": "ward-cardio"}, headers=COORD)
    assert r.status_code == 409


async def test_nurse_cannot_start_admission_but_can_read(deps):
    async with client(create_app(deps)) as c:
        r = await c.post("/api/v1/workflows/admissions", json={"patientId": PATIENTS["P09"]["id"], "wardId": "ward-cardio"},
                         headers={"X-User-Roles": "nurse"})
        assert r.status_code == 403
        r = await c.get("/api/v1/workflows", headers={"X-User-Roles": "nurse"})
        assert r.status_code == 200


async def test_workflow_timeline_is_exposed(deps):
    async with client(create_app(deps)) as c:
        r = await c.post("/api/v1/workflows/admissions", json={"patientId": PATIENTS["P10"]["id"], "wardId": "ward-pneumo"}, headers=COORD)
        wf_id = r.json()["workflowId"]
        for _ in range(100):
            wf = (await c.get(f"/api/v1/workflows/{wf_id}", headers=COORD)).json()
            if wf["status"] != "RUNNING":
                break
            await asyncio.sleep(0.01)
    assert wf["status"] == "COMPLETED"
    assert wf["type"] == "AdmissionHAD"
    assert len(wf["steps"]) == 6
    assert {"name", "protocol", "status", "startedAt", "finishedAt", "error", "compensated"} <= set(wf["steps"][0])


async def test_quote_for_non_apci_patient_returns_80_percent(deps):
    async with client(create_app(deps)) as c:
        r = await c.post("/api/v1/quotes", json={"patientId": PATIENTS["P12"]["id"], "equipment": ["PULSE_OX"], "durationDays": 14}, headers=COORD)
    assert r.status_code == 200
    assert r.json()["taux"] == 80


async def test_system_config_exposes_escalation_timeout(deps):
    async with client(create_app(deps)) as c:
        r = await c.get("/api/v1/system/config", headers={"X-User-Roles": "nurse"})
    assert r.json() == {"escalationTimeoutS": 0.1}


async def test_unauthenticated_requests_are_rejected(deps):
    async with client(create_app(deps)) as c:
        r = await c.get("/api/v1/workflows")
    assert r.status_code == 401
