from conftest import NURSE, P09, SYSTEM

BODY = {"type": "NURSE", "scheduledAt": "2030-01-15T09:00:00Z", "notes": "saga step"}


def test_same_key_returns_same_resource_and_one_row(client):
    url = f"/api/v1/patients/{P09}/home-visits"
    h = {**SYSTEM, "Idempotency-Key": "wf-123:schedule-visit"}
    r1 = client.post(url, headers=h, json=BODY)
    r2 = client.post(url, headers=h, json=BODY)
    assert r1.status_code == 201 and r2.status_code == 201
    assert r1.json() == r2.json()
    assert r2.headers.get("Idempotent-Replayed") == "true"
    visits = client.get(url, headers=NURSE).json()["items"]
    assert [v["id"] for v in visits].count(r1.json()["id"]) == 1
    assert len([v for v in visits if v["notes"] == "saga step"]) == 1


def test_same_key_different_body_is_422(client):
    url = f"/api/v1/patients/{P09}/home-visits"
    h = {**SYSTEM, "Idempotency-Key": "wf-456:schedule-visit"}
    assert client.post(url, headers=h, json=BODY).status_code == 201
    r = client.post(url, headers=h, json={**BODY, "type": "DOCTOR"})
    assert r.status_code == 422
    assert r.headers["content-type"].startswith("application/problem+json")


def test_same_key_on_another_route_is_independent(client):
    h = {**SYSTEM, "Idempotency-Key": "shared-key"}
    a = client.post(f"/api/v1/patients/{P09}/home-visits", headers=h, json=BODY)
    b = client.post(f"/api/v1/patients/{P09}/equipment-deliveries", headers=h,
                    json={"equipmentCode": "PULSE_OX", "scheduledAt": "2030-01-14T09:00:00Z"})
    assert a.status_code == 201 and b.status_code == 201


def test_without_key_each_post_creates(client):
    url = f"/api/v1/patients/{P09}/home-visits"
    a = client.post(url, headers=SYSTEM, json=BODY).json()
    b = client.post(url, headers=SYSTEM, json=BODY).json()
    assert a["id"] != b["id"]


def test_interventions_post_is_idempotent(client):
    h = {**SYSTEM, "Idempotency-Key": "esc-77:level2"}
    body = {"patientId": P09, "alertId": "77", "type": "URGENT_HOME_VISIT"}
    a = client.post("/api/v1/interventions", headers=h, json=body)
    b = client.post("/api/v1/interventions", headers=h, json=body)
    assert a.status_code == 201 and a.json()["id"] == b.json()["id"]
    listed = client.get(f"/api/v1/interventions?patientId={P09}", headers=NURSE).json()
    assert listed["total"] == 1
