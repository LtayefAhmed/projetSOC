from datetime import datetime, timedelta, timezone

from conftest import CAREGIVER1, DOCTOR, NURSE, P01, P02, P09, PATIENT1


def test_every_patient_has_a_seeded_plan_of_2_to_4_items(client):
    for code in range(1, 13):
        pid = f"a0000000-0000-4000-8000-{code:012d}"
        plan = client.get(f"/api/v1/patients/{pid}/medication-plan", headers=NURSE).json()
        assert plan["patientId"] == pid
        assert 2 <= len(plan["items"]) <= 4, (pid, plan)
        for item in plan["items"]:
            assert set(item) == {"id", "drug", "dose", "times"}
            assert item["times"] and all(len(t) == 5 and t[2] == ":" for t in item["times"])


def test_heart_failure_plan_contains_a_diuretic(client):
    drugs = [i["drug"] for i in client.get(f"/api/v1/patients/{P01}/medication-plan", headers=NURSE).json()["items"]]
    assert "Furosemide" in drugs


def test_put_replaces_plan_keeping_ids_of_kept_items(client):
    plan = client.get(f"/api/v1/patients/{P09}/medication-plan", headers=DOCTOR).json()
    kept = plan["items"][0]
    r = client.put(f"/api/v1/patients/{P09}/medication-plan", headers=DOCTOR, json={"items": [
        {"id": kept["id"], "drug": kept["drug"], "dose": "80 mg", "times": ["08:00"]},
        {"drug": "Potassium chloride", "dose": "600 mg", "times": ["08:00", "20:00"]},
    ]})
    assert r.status_code == 200, r.text
    items = r.json()["items"]
    assert len(items) == 2
    assert items[0]["id"] == kept["id"] and items[0]["dose"] == "80 mg"
    assert client.put(f"/api/v1/patients/{P09}/medication-plan", headers=PATIENT1,
                      json={"items": []}).status_code == 403


def test_put_rejects_bad_time_format(client):
    r = client.put(f"/api/v1/patients/{P09}/medication-plan", headers=DOCTOR,
                   json={"items": [{"drug": "X", "dose": "1", "times": ["8am"]}]})
    assert r.status_code == 422


def test_intake_and_adherence(client):
    # P09 is not admitted: no seeded intakes, so adherence starts at 0 taken.
    before = client.get(f"/api/v1/patients/{P09}/adherence", headers=NURSE).json()
    assert before["patientId"] == P09 and before["windowDays"] == 7
    assert before["expected"] > 0 and before["taken"] == 0 and before["rate"] == 0

    item = client.get(f"/api/v1/patients/{P09}/medication-plan", headers=NURSE).json()["items"][0]
    taken_at = (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat()
    r = client.post(f"/api/v1/patients/{P09}/medication-intakes", headers=NURSE,
                    json={"itemId": item["id"], "takenAt": taken_at})
    assert r.status_code == 201, r.text
    assert r.json()["itemId"] == item["id"]

    after = client.get(f"/api/v1/patients/{P09}/adherence", headers=NURSE).json()
    assert after["taken"] == 1
    assert after["rate"] == round(1 / after["expected"], 3)

    listed = client.get(f"/api/v1/patients/{P09}/medication-intakes", headers=NURSE).json()["items"]
    assert len(listed) == 1


def test_seeded_admitted_patient_has_realistic_adherence(client):
    a = client.get(f"/api/v1/patients/{P01}/adherence", headers=PATIENT1).json()
    assert 0.5 < a["rate"] < 1.0


def test_patient_and_caregiver_record_intake(client):
    item = client.get(f"/api/v1/patients/{P01}/medication-plan", headers=PATIENT1).json()["items"][0]
    assert client.post(f"/api/v1/patients/{P01}/medication-intakes", headers=PATIENT1,
                       json={"itemId": item["id"]}).status_code == 201
    assert client.post(f"/api/v1/patients/{P01}/medication-intakes", headers=CAREGIVER1,
                       json={"itemId": item["id"]}).status_code == 201


def test_intake_for_item_of_other_patient_is_422(client):
    other = client.get(f"/api/v1/patients/{P02}/medication-plan", headers=NURSE).json()["items"][0]
    r = client.post(f"/api/v1/patients/{P01}/medication-intakes", headers=PATIENT1, json={"itemId": other["id"]})
    assert r.status_code == 422


def test_patient_cannot_read_other_adherence(client):
    assert client.get(f"/api/v1/patients/{P02}/adherence", headers=PATIENT1).status_code == 403
