from conftest import CAREGIVER1, NURSE, P01, P02, PATIENT1, SYSTEM

PROBLEM = "application/problem+json"


def test_health(client):
    r = client.get("/health")
    assert r.status_code == 200
    assert r.json() == {"status": "UP"}


def test_nurse_lists_all_twelve_patients_paginated(client):
    r = client.get("/api/v1/patients", headers=NURSE)
    assert r.status_code == 200
    body = r.json()
    assert body["total"] == 12
    assert len(body["items"]) == 12
    assert [p["code"] for p in body["items"]][:2] == ["P01", "P02"]

    page = client.get("/api/v1/patients?limit=5&offset=10", headers=NURSE).json()
    assert page["total"] == 12 and len(page["items"]) == 2 and page["offset"] == 10


def test_patient_shape_is_camel_case(client):
    p = client.get(f"/api/v1/patients/{P01}", headers=NURSE).json()
    for key in ("id", "code", "firstName", "lastName", "birthDate", "pathology", "codeAPCI",
                "matriculeAssure", "wardId", "address", "phone", "emergencyContact"):
        assert key in p, key
    assert p["code"] == "P01"
    assert p["codeAPCI"] == "APCI-08"
    assert p["matriculeAssure"] == "10234567-11"
    assert p["birthDate"] == "1951-03-14"
    assert set(p["emergencyContact"]) == {"name", "relationship", "phone"}


def test_filter_patients_by_ids(client):
    r = client.get(f"/api/v1/patients?ids={P01},{P02}", headers=SYSTEM)
    assert r.status_code == 200
    assert {p["id"] for p in r.json()["items"]} == {P01, P02}


def test_patient_reads_me_and_own_id(client):
    me = client.get("/api/v1/patients/me", headers=PATIENT1)
    assert me.status_code == 200
    assert me.json()["id"] == P01
    own = client.get(f"/api/v1/patients/{P01}", headers=PATIENT1)
    assert own.status_code == 200


def test_patient_gets_403_problem_on_another_patient(client):
    r = client.get(f"/api/v1/patients/{P02}", headers=PATIENT1)
    assert r.status_code == 403
    assert r.headers["content-type"].startswith(PROBLEM)
    body = r.json()
    assert body["status"] == 403
    assert body["title"] == "Forbidden"
    assert body["instance"] == f"/api/v1/patients/{P02}"
    assert {"type", "detail"} <= set(body)


def test_patient_list_only_contains_self(client):
    body = client.get("/api/v1/patients", headers=PATIENT1).json()
    assert [p["id"] for p in body["items"]] == [P01]


def test_caregiver_list_only_contains_delegated_patients(client):
    body = client.get("/api/v1/patients", headers=CAREGIVER1).json()
    assert [p["id"] for p in body["items"]] == [P01]


def test_x_patient_id_header_is_honoured_in_dev_mode(client):
    headers = {"X-User-Id": "someone", "X-User-Roles": "patient", "X-Patient-Id": P02}
    assert client.get("/api/v1/patients/me", headers=headers).json()["id"] == P02


def test_missing_identity_is_401_problem(client):
    r = client.get("/api/v1/patients")
    assert r.status_code == 401
    assert r.headers["content-type"].startswith(PROBLEM)


def test_unknown_patient_is_404_problem(client):
    r = client.get("/api/v1/patients/does-not-exist", headers=NURSE)
    assert r.status_code == 404
    assert r.json()["status"] == 404


def test_patient_can_patch_own_contact_details(client):
    r = client.patch(f"/api/v1/patients/{P01}", headers=PATIENT1,
                     json={"phone": "+216 99 000 000", "emergencyContact": {
                         "name": "Ines Ben Salah", "relationship": "Daughter", "phone": "+216 98 000 000"}})
    assert r.status_code == 200
    assert r.json()["phone"] == "+216 99 000 000"
    assert client.patch(f"/api/v1/patients/{P02}", headers=PATIENT1, json={"phone": "x"}).status_code == 403


def test_validation_error_is_422_problem(client):
    r = client.patch(f"/api/v1/patients/{P01}", headers=NURSE, json={"phone": 12})
    assert r.status_code == 422
    assert r.headers["content-type"].startswith(PROBLEM)
    assert r.json()["status"] == 422


def test_request_id_is_echoed_or_generated(client):
    r = client.get("/health", headers={"X-Request-ID": "abc-123"})
    assert r.headers["X-Request-ID"] == "abc-123"
    assert client.get("/health").headers["X-Request-ID"]


def test_openapi_is_served_under_api_v1(client):
    r = client.get("/api/v1/openapi.json")
    assert r.status_code == 200
    assert "/api/v1/patients/{patient_id}/home-visits" in r.json()["paths"]
    assert client.get("/api/v1/docs").status_code == 200
