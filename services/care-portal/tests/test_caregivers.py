from conftest import CAREGIVER1, NURSE, P01, P02, PATIENT1


def test_seeded_delegation_is_listed_for_the_patient(client):
    r = client.get(f"/api/v1/patients/{P01}/caregivers", headers=PATIENT1)
    assert r.status_code == 200
    items = r.json()["items"]
    assert len(items) == 1
    d = items[0]
    assert d["caregiverUserId"] == "caregiver1"
    assert d["patientId"] == P01
    assert sorted(d["scopes"]) == ["MEDICATION", "VISITS"]
    assert "createdAt" in d and "id" in d


def test_caregiver_with_visits_scope_reads_visits_but_not_medication_without_scope(client):
    # Re-delegate with VISITS only to exercise the scope boundary.
    seeded = client.get(f"/api/v1/patients/{P01}/caregivers", headers=PATIENT1).json()["items"][0]
    assert client.delete(f"/api/v1/patients/{P01}/caregivers/{seeded['id']}", headers=PATIENT1).status_code == 204
    created = client.post(f"/api/v1/patients/{P01}/caregivers", headers=PATIENT1,
                          json={"caregiverUserId": "caregiver1", "scopes": ["VISITS"]})
    assert created.status_code == 201, created.text

    assert client.get(f"/api/v1/patients/{P01}/home-visits", headers=CAREGIVER1).status_code == 200
    r = client.get(f"/api/v1/patients/{P01}/medication-plan", headers=CAREGIVER1)
    assert r.status_code == 403
    assert r.headers["content-type"].startswith("application/problem+json")


def test_seeded_caregiver_reads_medication_and_adherence(client):
    assert client.get(f"/api/v1/patients/{P01}/medication-plan", headers=CAREGIVER1).status_code == 200
    assert client.get(f"/api/v1/patients/{P01}/adherence", headers=CAREGIVER1).status_code == 200


def test_caregiver_has_no_access_to_non_delegated_patient(client):
    assert client.get(f"/api/v1/patients/{P02}/home-visits", headers=CAREGIVER1).status_code == 403
    assert client.get(f"/api/v1/patients/{P02}", headers=CAREGIVER1).status_code == 403


def test_patient_revokes_then_caregiver_gets_403(client):
    assert client.get(f"/api/v1/patients/{P01}/home-visits", headers=CAREGIVER1).status_code == 200
    d = client.get(f"/api/v1/patients/{P01}/caregivers", headers=PATIENT1).json()["items"][0]
    assert client.delete(f"/api/v1/patients/{P01}/caregivers/{d['id']}", headers=PATIENT1).status_code == 204
    # Revocation is idempotent.
    assert client.delete(f"/api/v1/patients/{P01}/caregivers/{d['id']}", headers=PATIENT1).status_code == 204
    assert client.get(f"/api/v1/patients/{P01}/home-visits", headers=CAREGIVER1).status_code == 403
    assert client.get(f"/api/v1/patients/{P01}/caregivers", headers=PATIENT1).json()["items"] == []


def test_duplicate_active_delegation_is_409(client):
    r = client.post(f"/api/v1/patients/{P01}/caregivers", headers=PATIENT1,
                    json={"caregiverUserId": "caregiver1", "scopes": ["VISITS"]})
    assert r.status_code == 409


def test_patient_cannot_delegate_someone_elses_record(client):
    r = client.post(f"/api/v1/patients/{P02}/caregivers", headers=PATIENT1,
                    json={"caregiverUserId": "x", "scopes": ["VISITS"]})
    assert r.status_code == 403


def test_invalid_scope_is_422(client):
    r = client.post(f"/api/v1/patients/{P01}/caregivers", headers=PATIENT1,
                    json={"caregiverUserId": "x", "scopes": ["EVERYTHING"]})
    assert r.status_code == 422


def test_caregiver_cannot_read_interventions(client):
    assert client.get(f"/api/v1/interventions?patientId={P01}", headers=CAREGIVER1).status_code == 403
    assert client.get(f"/api/v1/patients/{P01}/caregivers", headers=NURSE).status_code == 200
