from datetime import date, datetime, timedelta, timezone

from conftest import CAREGIVER1, NURSE, P01, P02, P09, PATIENT1, SYSTEM


def _iso(dt: datetime) -> str:
    return dt.isoformat().replace("+00:00", "Z")


def _future(days=5, hour=9, minute=0) -> datetime:
    d = datetime.now(timezone.utc).date() + timedelta(days=days)
    return datetime(d.year, d.month, d.day, hour, minute, tzinfo=timezone.utc)


def test_seeded_planned_visits_exist(client):
    items = client.get(f"/api/v1/patients/{P01}/home-visits", headers=NURSE).json()["items"]
    assert items and all(v["status"] == "PLANNED" for v in items)


def test_create_patch_delete_visit(client):
    when = _future()
    r = client.post(f"/api/v1/patients/{P09}/home-visits", headers=SYSTEM,
                    json={"type": "NURSE", "scheduledAt": _iso(when), "notes": "Admission visit"})
    assert r.status_code == 201, r.text
    v = r.json()
    assert v["patientId"] == P09 and v["type"] == "NURSE" and v["status"] == "PLANNED"
    assert v["notes"] == "Admission visit"
    assert datetime.fromisoformat(v["scheduledAt"].replace("Z", "+00:00")) == when
    assert r.headers["Location"].endswith(f"/home-visits/{v['id']}")

    got = client.get(f"/api/v1/patients/{P09}/home-visits/{v['id']}", headers=NURSE)
    assert got.status_code == 200

    p = client.patch(f"/api/v1/patients/{P09}/home-visits/{v['id']}", headers=NURSE,
                     json={"status": "DONE", "notes": "All good"})
    assert p.status_code == 200 and p.json()["status"] == "DONE" and p.json()["notes"] == "All good"

    # Terminal status cannot move back.
    assert client.patch(f"/api/v1/patients/{P09}/home-visits/{v['id']}", headers=NURSE,
                        json={"status": "PLANNED"}).status_code == 409


def test_delete_is_soft_and_idempotent(client):
    v = client.post(f"/api/v1/patients/{P09}/home-visits", headers=SYSTEM,
                    json={"type": "DOCTOR", "scheduledAt": _iso(_future(hour=10))}).json()
    url = f"/api/v1/patients/{P09}/home-visits/{v['id']}"
    assert client.delete(url, headers=SYSTEM).status_code == 204
    assert client.delete(url, headers=SYSTEM).status_code == 204
    assert client.get(url, headers=NURSE).json()["status"] == "CANCELLED"
    assert client.delete(f"/api/v1/patients/{P09}/home-visits/nope", headers=SYSTEM).status_code == 404


def test_patient_books_own_visit_but_not_others(client):
    body = {"type": "TELECONSULT", "scheduledAt": _iso(_future(days=6, hour=11))}
    assert client.post(f"/api/v1/patients/{P01}/home-visits", headers=PATIENT1, json=body).status_code == 201
    assert client.post(f"/api/v1/patients/{P02}/home-visits", headers=PATIENT1, json=body).status_code == 403


def test_caregiver_with_visits_scope_can_book(client):
    body = {"type": "NURSE", "scheduledAt": _iso(_future(days=7, hour=13))}
    assert client.post(f"/api/v1/patients/{P01}/home-visits", headers=CAREGIVER1, json=body).status_code == 201


def test_patient_booking_on_taken_slot_is_409(client):
    when = _iso(_future(days=8, hour=9))
    assert client.post(f"/api/v1/patients/{P02}/home-visits", headers=NURSE,
                       json={"type": "NURSE", "scheduledAt": when}).status_code == 201
    r = client.post(f"/api/v1/patients/{P01}/home-visits", headers=PATIENT1,
                    json={"type": "NURSE", "scheduledAt": when})
    assert r.status_code == 409
    assert r.json()["status"] == 409


def test_invalid_visit_type_is_422(client):
    r = client.post(f"/api/v1/patients/{P01}/home-visits", headers=NURSE,
                    json={"type": "PLUMBER", "scheduledAt": _iso(_future())})
    assert r.status_code == 422


def test_visit_for_unknown_patient_is_404(client):
    r = client.post("/api/v1/patients/unknown/home-visits", headers=SYSTEM,
                    json={"type": "NURSE", "scheduledAt": _iso(_future())})
    assert r.status_code == 404


def test_equipment_delivery_lifecycle(client):
    r = client.post(f"/api/v1/patients/{P09}/equipment-deliveries", headers=SYSTEM,
                    json={"equipmentCode": "OXY_CONC", "scheduledAt": _iso(_future(days=1))})
    assert r.status_code == 201, r.text
    d = r.json()
    assert d["equipmentCode"] == "OXY_CONC" and d["status"] == "PLANNED" and d["patientId"] == P09
    url = f"/api/v1/patients/{P09}/equipment-deliveries/{d['id']}"
    assert client.patch(url, headers=NURSE, json={"status": "DELIVERED"}).json()["status"] == "DELIVERED"
    assert client.delete(url, headers=SYSTEM).status_code == 409  # delivered equipment cannot be cancelled

    d2 = client.post(f"/api/v1/patients/{P09}/equipment-deliveries", headers=SYSTEM,
                     json={"equipmentCode": "PULSE_OX", "scheduledAt": _iso(_future(days=1))}).json()
    url2 = f"/api/v1/patients/{P09}/equipment-deliveries/{d2['id']}"
    assert client.delete(url2, headers=SYSTEM).status_code == 204
    assert client.delete(url2, headers=SYSTEM).status_code == 204
    assert client.get(url2, headers=NURSE).json()["status"] == "CANCELLED"


def test_unknown_equipment_code_is_422(client):
    r = client.post(f"/api/v1/patients/{P09}/equipment-deliveries", headers=SYSTEM,
                    json={"equipmentCode": "TOASTER", "scheduledAt": _iso(_future(days=1))})
    assert r.status_code == 422


def test_patient_cannot_schedule_equipment(client):
    r = client.post(f"/api/v1/patients/{P01}/equipment-deliveries", headers=PATIENT1,
                    json={"equipmentCode": "PULSE_OX", "scheduledAt": _iso(_future(days=1))})
    assert r.status_code == 403
    assert client.get(f"/api/v1/patients/{P01}/equipment-deliveries", headers=PATIENT1).status_code == 200
    assert client.get(f"/api/v1/patients/{P01}/equipment-deliveries", headers=CAREGIVER1).status_code == 200


def test_availability_slots_and_booked_slot_unavailable(client):
    day = date.today() + timedelta(days=10)
    r = client.get(f"/api/v1/availability?date={day.isoformat()}&type=NURSE", headers=PATIENT1)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["date"] == day.isoformat() and body["type"] == "NURSE"
    slots = body["slots"]
    assert len(slots) == 18  # 08:00 .. 16:30, every 30 min
    assert all(s["available"] for s in slots)
    first = slots[0]
    assert "T08:00:00" in first["start"] and "T08:30:00" in first["end"]

    book = client.post(f"/api/v1/patients/{P01}/home-visits", headers=PATIENT1,
                       json={"type": "NURSE", "scheduledAt": first["start"]})
    assert book.status_code == 201, book.text
    slots = client.get(f"/api/v1/availability?date={day.isoformat()}&type=NURSE", headers=PATIENT1).json()["slots"]
    assert slots[0]["available"] is False
    assert all(s["available"] for s in slots[1:])
    # Other types are unaffected.
    doc = client.get(f"/api/v1/availability?date={day.isoformat()}&type=DOCTOR", headers=PATIENT1).json()["slots"]
    assert doc[0]["available"] is True
