from conftest import CAREGIVER1, DOCTOR, NURSE, P01, P02, PATIENT1, SYSTEM


def _create(client, patient_id=P01, type_="AMBULANCE", alert_id="42", headers=SYSTEM):
    return client.post("/api/v1/interventions", headers=headers,
                       json={"patientId": patient_id, "alertId": alert_id, "type": type_})


def test_system_can_create_intervention(client):
    r = _create(client)
    assert r.status_code == 201, r.text
    i = r.json()
    assert i["patientId"] == P01 and i["alertId"] == "42" and i["type"] == "AMBULANCE"
    assert i["status"] == "REQUESTED" and i["createdAt"] and i["id"]


def test_patient_cannot_create_intervention(client):
    r = _create(client, headers=PATIENT1)
    assert r.status_code == 403
    assert r.headers["content-type"].startswith("application/problem+json")


def test_nurse_cannot_create_but_can_read(client):
    assert _create(client, headers=NURSE).status_code == 403
    _create(client)
    assert client.get("/api/v1/interventions", headers=NURSE).json()["total"] == 1


def test_filter_by_patient_id(client):
    _create(client, P01, "AMBULANCE", "1")
    _create(client, P02, "TELECONSULT", "2")
    _create(client, P01, "URGENT_HOME_VISIT", None)
    body = client.get(f"/api/v1/interventions?patientId={P01}", headers=DOCTOR).json()
    assert body["total"] == 2
    assert {i["type"] for i in body["items"]} == {"AMBULANCE", "URGENT_HOME_VISIT"}
    assert all(i["patientId"] == P01 for i in body["items"])
    # Newest first.
    assert body["items"][0]["type"] == "URGENT_HOME_VISIT"
    assert body["items"][0]["alertId"] is None


def test_patient_sees_only_own_interventions(client):
    _create(client, P01, "AMBULANCE", "1")
    _create(client, P02, "AMBULANCE", "2")
    mine = client.get("/api/v1/interventions", headers=PATIENT1).json()
    assert [i["patientId"] for i in mine["items"]] == [P01]
    assert client.get(f"/api/v1/interventions?patientId={P02}", headers=PATIENT1).status_code == 403
    assert client.get("/api/v1/interventions", headers=CAREGIVER1).status_code == 403


def test_patch_status_and_get_by_id(client):
    i = _create(client).json()
    r = client.patch(f"/api/v1/interventions/{i['id']}", headers=SYSTEM, json={"status": "DISPATCHED"})
    assert r.status_code == 200 and r.json()["status"] == "DISPATCHED"
    assert client.get(f"/api/v1/interventions/{i['id']}", headers=NURSE).json()["status"] == "DISPATCHED"
    assert client.patch(f"/api/v1/interventions/{i['id']}", headers=PATIENT1,
                        json={"status": "DONE"}).status_code == 403


def test_invalid_type_and_unknown_patient(client):
    assert _create(client, type_="HELICOPTER").status_code == 422
    assert _create(client, patient_id="nope").status_code == 404
