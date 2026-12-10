"""Idempotent seeding from contracts/seed/seed.json (+ deterministic portal-specific demo data).

Rows get deterministic uuid5 ids and are only inserted when missing, so restarts never duplicate data and
never undo changes made through the API (PATCHed profiles, revoked delegations, cancelled visits).
"""
from __future__ import annotations

import json
import logging
import uuid
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .models import (CaregiverDelegation, EquipmentDelivery, HomeVisit, MedicationIntake, MedicationItem,
                     Patient)

log = logging.getLogger("seed")

NAMESPACE = uuid.UUID("6f1c2b8e-3a51-4f0a-9c55-2d1e0c7b9a01")


def sid(*parts: object) -> str:
    return str(uuid.uuid5(NAMESPACE, ":".join(str(p) for p in parts)))


# Medication plans appropriate to each pathology (drug, dose, times in clinic local time).
PLANS: dict[str, list[tuple[str, str, list[str]]]] = {
    "HEART_FAILURE": [
        ("Furosemide", "40 mg", ["08:00"]),
        ("Bisoprolol", "5 mg", ["08:00"]),
        ("Ramipril", "5 mg", ["08:00", "20:00"]),
        ("Spironolactone", "25 mg", ["08:00"]),
    ],
    "COPD": [
        ("Tiotropium (inhaled)", "18 mcg", ["08:00"]),
        ("Salmeterol/Fluticasone (inhaled)", "50/500 mcg", ["08:00", "20:00"]),
        ("Acetylcysteine", "600 mg", ["08:00"]),
    ],
    "DIABETES_T1": [
        ("Insulin glargine", "20 IU", ["22:00"]),
        ("Insulin aspart", "6 IU", ["07:30", "12:30", "19:30"]),
    ],
    "DIABETES_T2": [
        ("Metformin", "1000 mg", ["08:00", "20:00"]),
        ("Gliclazide MR", "60 mg", ["08:00"]),
        ("Atorvastatin", "20 mg", ["20:00"]),
    ],
    "POST_OP": [
        ("Paracetamol", "1 g", ["08:00", "14:00", "20:00"]),
        ("Enoxaparin", "4000 IU", ["20:00"]),
        ("Omeprazole", "20 mg", ["08:00"]),
    ],
}
DEFAULT_PLAN = [("Paracetamol", "1 g", ["08:00", "20:00"]), ("Omeprazole", "20 mg", ["08:00"])]

# A few planned home visits: (patient code, type, days from first boot, local time, notes).
SEED_VISITS = [
    ("P01", "NURSE", 1, "09:00", "Weekly nursing check: weight, oedema, blood pressure"),
    ("P01", "DOCTOR", 3, "10:00", "Cardiology follow-up"),
    ("P02", "TELECONSULT", 1, "14:00", "Diuretic dose review"),
    ("P04", "NURSE", 2, "11:00", "Insulin injection technique review"),
    ("P05", "NURSE", 1, "10:30", "Inhaler technique and oxygen check"),
    ("P07", "DOCTOR", 2, "15:00", "Diabetes follow-up"),
]

# Equipment already delivered to admitted patients.
PATHOLOGY_EQUIPMENT = {
    "HEART_FAILURE": "ECG_PATCH",
    "COPD": "OXY_CONC",
    "DIABETES_T1": "GLUCOMETER",
    "DIABETES_T2": "GLUCOMETER",
    "POST_OP": "FALL_SENSOR",
}

CONTACT_FIRST_NAMES = ["Ines", "Walid", "Sarra", "Mehdi", "Hela", "Anis", "Rania", "Bilel", "Asma", "Omar",
                       "Nour", "Tarek"]
RELATIONSHIPS = ["Daughter", "Son", "Spouse", "Brother", "Sister", "Son"]


def load_seed(path: str) -> dict:
    p = Path(path)
    if not p.exists():
        log.error("seed file %s not found; starting with an empty seed", path)
        return {"patients": [], "users": [], "equipment": [], "wards": []}
    return json.loads(p.read_text(encoding="utf-8"))


def seed_user_patients(seed: dict) -> dict[str, str]:
    """username -> patientId for seed users that are patients (Keycloak tokens carry no patient_id)."""
    return {u["username"]: u["patientId"] for u in seed.get("users", []) if u.get("patientId")}


def equipment_codes(seed: dict) -> set[str]:
    return {e["code"] for e in seed.get("equipment", [])}


def emergency_contact(p: dict) -> dict:
    n = int(p["code"][1:])
    if p["code"] == "P01":  # caregiver1 (Ines Ben Salah) is P01's daughter in the demo
        return {"name": f"Ines {p['lastName']}", "relationship": "Daughter", "phone": "+216 50 222 001"}
    return {"name": f"{CONTACT_FIRST_NAMES[(n - 1) % len(CONTACT_FIRST_NAMES)]} {p['lastName']}",
            "relationship": RELATIONSHIPS[(n - 1) % len(RELATIONSHIPS)],
            "phone": f"+216 50 222 {n:03d}"}


def _local(d: date, hhmm: str, tz: timezone) -> datetime:
    hh, mm = (int(x) for x in hhmm.split(":"))
    return datetime(d.year, d.month, d.day, hh, mm, tzinfo=tz)


def seed_database(db: Session, seed: dict, tz: timezone, now: datetime | None = None) -> None:
    now = now or datetime.now(timezone.utc)
    today = now.astimezone(tz).date()
    by_code: dict[str, dict] = {p["code"]: p for p in seed.get("patients", [])}

    # Patients
    for p in seed.get("patients", []):
        if db.get(Patient, p["id"]) is None:
            db.add(Patient(id=p["id"], code=p["code"], first_name=p["firstName"], last_name=p["lastName"],
                           birth_date=date.fromisoformat(p["birthDate"]), pathology=p["pathology"],
                           code_apci=p.get("codeAPCI"), matricule_assure=p["matriculeAssure"],
                           ward_id=p.get("wardId"), address=p.get("address"), phone=p.get("phone"),
                           emergency_contact=emergency_contact(p)))
    db.flush()

    # Caregiver delegations (revoked ones stay revoked: the row still exists)
    for u in seed.get("users", []):
        pid = u.get("delegatedPatientId")
        if pid and db.get(CaregiverDelegation, sid("delegation", u["username"], pid)) is None:
            db.add(CaregiverDelegation(id=sid("delegation", u["username"], pid), patient_id=pid,
                                       caregiver_user_id=u["username"], scopes=list(u.get("scopes", [])),
                                       created_at=now))

    # Medication plans (only for patients that never had one)
    for p in seed.get("patients", []):
        has_plan = db.scalar(select(func.count()).select_from(MedicationItem)
                             .where(MedicationItem.patient_id == p["id"]))
        if has_plan:
            continue
        for idx, (drug, dose, times) in enumerate(PLANS.get(p["pathology"], DEFAULT_PLAN)):
            db.add(MedicationItem(id=sid("med", p["code"], idx), patient_id=p["id"], position=idx, drug=drug,
                                  dose=dose, times=list(times), active=True, created_at=now))
    db.flush()

    # Past intakes for admitted patients (~83% adherence), only if they have none yet
    for p in seed.get("patients", []):
        if not p.get("admitted"):
            continue
        has_intakes = db.scalar(select(func.count()).select_from(MedicationIntake)
                                .where(MedicationIntake.patient_id == p["id"]))
        if has_intakes:
            continue
        n = int(p["code"][1:])
        items = db.scalars(select(MedicationItem).where(MedicationItem.patient_id == p["id"],
                                                        MedicationItem.active.is_(True))
                           .order_by(MedicationItem.position)).all()
        for day_offset in range(0, 8):
            d = today - timedelta(days=day_offset)
            for i_idx, item in enumerate(items):
                for t_idx, hhmm in enumerate(item.times):
                    due = _local(d, hhmm, tz)
                    if due > now or (day_offset + i_idx + t_idx + n) % 6 == 0:
                        continue
                    db.add(MedicationIntake(id=sid("intake", p["code"], d.isoformat(), item.id, hhmm),
                                            patient_id=p["id"], item_id=item.id,
                                            taken_at=due + timedelta(minutes=10), recorded_by="seed"))

    # Planned home visits
    for idx, (code, vtype, days, hhmm, notes) in enumerate(SEED_VISITS):
        p = by_code.get(code)
        if p and db.get(HomeVisit, sid("visit", code, idx)) is None:
            db.add(HomeVisit(id=sid("visit", code, idx), patient_id=p["id"], type=vtype,
                             scheduled_at=_local(today + timedelta(days=days), hhmm, tz), status="PLANNED",
                             notes=notes, created_at=now))

    # Equipment already delivered to admitted patients
    for p in seed.get("patients", []):
        if not p.get("admitted"):
            continue
        for code in ("PULSE_OX", PATHOLOGY_EQUIPMENT.get(p["pathology"])):
            if code and db.get(EquipmentDelivery, sid("delivery", p["code"], code)) is None:
                db.add(EquipmentDelivery(id=sid("delivery", p["code"], code), patient_id=p["id"],
                                         equipment_code=code,
                                         scheduled_at=_local(today - timedelta(days=3), "10:00", tz),
                                         status="DELIVERED", created_at=now))
    try:
        db.commit()
    except IntegrityError:  # another replica seeded concurrently
        db.rollback()
        log.warning("seed: concurrent seeding detected, skipped")
        return
    log.info("seed: %d patients present", db.scalar(select(func.count()).select_from(Patient)))
