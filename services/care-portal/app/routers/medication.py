"""Medication plan (daily checklist), intakes and 7-day adherence."""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone

from fastapi import APIRouter, Query, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..auth import CLINICAL_READ, DB, CurrentPrincipal, Principal, authorize_patient
from ..db import utcnow
from ..idempotency import idempotent_create
from ..models import MedicationIntake, MedicationItem
from ..problems import unprocessable
from ..schemas import (AdherenceOut, IntakeIn, IntakeOut, MedicationItemOut, MedicationPlanIn, MedicationPlanOut,
                       Page)
from .common import DEFAULT_LIMIT, MAX_LIMIT, get_patient_or_404, paginate

router = APIRouter(prefix="/api/v1/patients/{patient_id}", tags=["medication"])

SCOPE = "MEDICATION"
PRESCRIBERS = {"doctor", "coordinator", "admin"}
INTAKE_RECORDERS = {"nurse", "doctor", "coordinator", "admin"}
WINDOW_DAYS = 7


def _active_items(db: Session, patient_id: str) -> list[MedicationItem]:
    return list(db.scalars(select(MedicationItem).where(MedicationItem.patient_id == patient_id,
                                                        MedicationItem.active.is_(True))
                           .order_by(MedicationItem.position, MedicationItem.created_at)).all())


def _plan(patient_id: str, items: list[MedicationItem]) -> MedicationPlanOut:
    return MedicationPlanOut(patient_id=patient_id, items=[MedicationItemOut.model_validate(i) for i in items])


@router.get("/medication-plan", response_model=MedicationPlanOut)
def get_plan(patient_id: str, principal: Principal = CurrentPrincipal, db: Session = DB):
    authorize_patient(db, principal, patient_id, caregiver_scope=SCOPE)
    get_patient_or_404(db, patient_id)
    return _plan(patient_id, _active_items(db, patient_id))


@router.put("/medication-plan", response_model=MedicationPlanOut,
            summary="Replace the plan (items with a known id are updated, omitted items are retired)")
def put_plan(patient_id: str, body: MedicationPlanIn, principal: Principal = CurrentPrincipal, db: Session = DB):
    authorize_patient(db, principal, patient_id, staff=PRESCRIBERS, patient_self=False)
    get_patient_or_404(db, patient_id)
    existing = {i.id: i for i in _active_items(db, patient_id)}
    kept: set[str] = set()
    for position, item in enumerate(body.items):
        if item.id is not None:
            row = existing.get(item.id)
            if row is None:
                raise unprocessable(f"Medication item {item.id} is not part of this patient's active plan.")
            row.drug, row.dose, row.times, row.position = item.drug, item.dose, list(item.times), position
            kept.add(item.id)
        else:
            db.add(MedicationItem(patient_id=patient_id, position=position, drug=item.drug, dose=item.dose,
                                  times=list(item.times), active=True, created_at=utcnow()))
    for item_id, row in existing.items():
        if item_id not in kept:
            row.active = False  # retired, intakes keep their reference
    db.commit()
    return _plan(patient_id, _active_items(db, patient_id))


@router.post("/medication-intakes", status_code=201, response_model=IntakeOut,
             summary="Tick a dose as taken (Idempotency-Key)")
def record_intake(patient_id: str, body: IntakeIn, request: Request, principal: Principal = CurrentPrincipal,
                  db: Session = DB):
    authorize_patient(db, principal, patient_id, staff=INTAKE_RECORDERS, caregiver_scope=SCOPE)
    get_patient_or_404(db, patient_id)
    item = db.get(MedicationItem, body.item_id)
    if item is None or item.patient_id != patient_id or not item.active:
        raise unprocessable(f"itemId {body.item_id} is not part of this patient's active medication plan.")
    now = utcnow()
    taken_at = body.taken_at or now
    if taken_at.tzinfo is None:
        taken_at = taken_at.replace(tzinfo=timezone.utc)
    if taken_at > now + timedelta(minutes=5):
        raise unprocessable("takenAt cannot be in the future.")

    def create():
        intake = MedicationIntake(patient_id=patient_id, item_id=item.id, taken_at=taken_at,
                                  recorded_by=principal.user_id)
        db.add(intake)
        db.flush()
        return IntakeOut.model_validate(intake), None

    return idempotent_create(request, db, body, create)


@router.get("/medication-intakes", response_model=Page[IntakeOut])
def list_intakes(patient_id: str, principal: Principal = CurrentPrincipal, db: Session = DB,
                 from_: datetime | None = Query(None, alias="from", description="Default: 7 days ago"),
                 to: datetime | None = None,
                 limit: int = Query(MAX_LIMIT, ge=1, le=MAX_LIMIT), offset: int = Query(0, ge=0)):
    authorize_patient(db, principal, patient_id, caregiver_scope=SCOPE)
    get_patient_or_404(db, patient_id)
    start = from_ or (utcnow() - timedelta(days=WINDOW_DAYS))
    query = select(MedicationIntake).where(MedicationIntake.patient_id == patient_id,
                                           MedicationIntake.taken_at >= start)
    if to:
        query = query.where(MedicationIntake.taken_at < to)
    rows, total = paginate(db, query, limit, offset, [MedicationIntake.taken_at.desc()])
    return Page[IntakeOut](items=[IntakeOut.model_validate(r) for r in rows], total=total, limit=limit,
                           offset=offset)


def compute_adherence(items: list[MedicationItem], intakes: list[MedicationIntake], now: datetime,
                      tz: timezone, window_days: int = WINDOW_DAYS) -> tuple[int, int]:
    """expected = scheduled doses due in (now - window, now]; taken = intakes in that window,
    capped per item at its expected count (extra doses of one drug do not hide missed ones)."""
    start = now - timedelta(days=window_days)
    expected_per_item: dict[str, int] = {}
    first_day: date = start.astimezone(tz).date()
    last_day: date = now.astimezone(tz).date()
    for item in items:
        count = 0
        for hhmm in item.times:
            hh, mm = (int(x) for x in hhmm.split(":"))
            d = first_day
            while d <= last_day:
                due = datetime(d.year, d.month, d.day, hh, mm, tzinfo=tz)
                if start < due <= now:
                    count += 1
                d += timedelta(days=1)
        expected_per_item[item.id] = count
    taken_per_item: dict[str, int] = {}
    for intake in intakes:
        if intake.item_id in expected_per_item and start < intake.taken_at <= now:
            taken_per_item[intake.item_id] = taken_per_item.get(intake.item_id, 0) + 1
    expected = sum(expected_per_item.values())
    taken = sum(min(n, expected_per_item[i]) for i, n in taken_per_item.items())
    return expected, taken


@router.get("/adherence", response_model=AdherenceOut, summary="Adherence over the last 7 days")
def get_adherence(patient_id: str, request: Request, principal: Principal = CurrentPrincipal, db: Session = DB):
    authorize_patient(db, principal, patient_id, caregiver_scope=SCOPE)
    get_patient_or_404(db, patient_id)
    now = utcnow()
    items = _active_items(db, patient_id)
    intakes = list(db.scalars(select(MedicationIntake).where(
        MedicationIntake.patient_id == patient_id,
        MedicationIntake.taken_at > now - timedelta(days=WINDOW_DAYS))).all())
    expected, taken = compute_adherence(items, intakes, now, request.app.state.settings.clinic_tz)
    rate = round(taken / expected, 3) if expected else 0.0
    return AdherenceOut(patient_id=patient_id, window_days=WINDOW_DAYS, expected=expected, taken=taken, rate=rate)
