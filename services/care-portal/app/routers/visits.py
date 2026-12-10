"""Home visits. DELETE is a soft cancel and idempotent (saga compensation)."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Query, Request, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..auth import CLINICAL_READ, DB, CurrentPrincipal, Principal, authorize_patient
from ..db import utcnow
from ..idempotency import idempotent_create
from ..models import HomeVisit
from ..problems import conflict, forbidden, not_found, unprocessable
from ..schemas import HomeVisitIn, HomeVisitOut, HomeVisitPatch, Page, VisitStatus
from .availability import is_slot_taken
from .common import DEFAULT_LIMIT, MAX_LIMIT, get_patient_or_404, paginate

router = APIRouter(prefix="/api/v1/patients/{patient_id}/home-visits", tags=["home-visits"])

SCOPE = "VISITS"
CLINICIANS = {"nurse", "doctor", "coordinator", "admin", "system"}


def _aware(dt: datetime) -> datetime:
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def _get_visit(db: Session, patient_id: str, visit_id: str) -> HomeVisit:
    v = db.get(HomeVisit, visit_id)
    if v is None or v.patient_id != patient_id:
        raise not_found(f"Home visit {visit_id} does not exist for this patient.")
    return v


def _check_self_booking(request: Request, db: Session, principal: Principal, visit_type: str, at: datetime,
                        exclude_id: str | None = None) -> None:
    """Patients/caregivers book through availability: no past slots, no double booking.
    Clinical staff and the orchestrator (system) plan freely."""
    if principal.has_any(CLINICIANS):
        return
    if at < utcnow() - timedelta(minutes=5):
        raise unprocessable("A visit cannot be booked in the past.")
    if is_slot_taken(db, visit_type, at, request.app.state.settings.clinic_tz, exclude_id):
        raise conflict("This slot is no longer available; pick another one from /api/v1/availability.")


@router.get("", response_model=Page[HomeVisitOut])
def list_visits(patient_id: str, principal: Principal = CurrentPrincipal, db: Session = DB,
                status: VisitStatus | None = None,
                from_: datetime | None = Query(None, alias="from"), to: datetime | None = None,
                limit: int = Query(DEFAULT_LIMIT, ge=1, le=MAX_LIMIT), offset: int = Query(0, ge=0)):
    authorize_patient(db, principal, patient_id, caregiver_scope=SCOPE)
    get_patient_or_404(db, patient_id)
    query = select(HomeVisit).where(HomeVisit.patient_id == patient_id)
    if status:
        query = query.where(HomeVisit.status == status.value)
    if from_:
        query = query.where(HomeVisit.scheduled_at >= _aware(from_))
    if to:
        query = query.where(HomeVisit.scheduled_at < _aware(to))
    rows, total = paginate(db, query, limit, offset, [HomeVisit.scheduled_at])
    return Page[HomeVisitOut](items=[HomeVisitOut.model_validate(r) for r in rows], total=total, limit=limit,
                              offset=offset)


@router.get("/{visit_id}", response_model=HomeVisitOut)
def get_visit(patient_id: str, visit_id: str, principal: Principal = CurrentPrincipal, db: Session = DB):
    authorize_patient(db, principal, patient_id, caregiver_scope=SCOPE)
    return _get_visit(db, patient_id, visit_id)


@router.post("", status_code=201, response_model=HomeVisitOut, summary="Plan a home visit (Idempotency-Key)")
def create_visit(patient_id: str, body: HomeVisitIn, request: Request, principal: Principal = CurrentPrincipal,
                 db: Session = DB):
    authorize_patient(db, principal, patient_id, staff=CLINICAL_READ, caregiver_scope=SCOPE)
    get_patient_or_404(db, patient_id)

    def create():
        at = _aware(body.scheduled_at)
        _check_self_booking(request, db, principal, body.type.value, at)
        v = HomeVisit(patient_id=patient_id, type=body.type.value, scheduled_at=at, status="PLANNED",
                      notes=body.notes, created_at=utcnow())
        db.add(v)
        db.flush()
        return HomeVisitOut.model_validate(v), f"{request.url.path}/{v.id}"

    return idempotent_create(request, db, body, create)


@router.patch("/{visit_id}", response_model=HomeVisitOut, summary="Reschedule, annotate or close a visit")
def patch_visit(patient_id: str, visit_id: str, body: HomeVisitPatch, request: Request,
                principal: Principal = CurrentPrincipal, db: Session = DB):
    authorize_patient(db, principal, patient_id, staff=CLINICAL_READ, caregiver_scope=SCOPE)
    v = _get_visit(db, patient_id, visit_id)
    changes = body.model_dump(exclude_unset=True)
    new_status = changes.get("status")
    if new_status is not None and new_status.value != v.status:
        if v.status != "PLANNED":
            raise conflict(f"Visit is {v.status}; its status can no longer change.")
        if new_status == VisitStatus.DONE and not principal.has_any(CLINICIANS):
            raise forbidden("Only clinical staff can mark a visit as done.")
        v.status = new_status.value
    if changes.get("scheduled_at") is not None:
        at = _aware(body.scheduled_at)
        if v.status != "PLANNED":
            raise conflict(f"Visit is {v.status}; it can no longer be rescheduled.")
        _check_self_booking(request, db, principal, v.type, at, exclude_id=v.id)
        v.scheduled_at = at
    if "notes" in changes:
        v.notes = body.notes
    db.commit()
    return v


@router.delete("/{visit_id}", status_code=204, summary="Cancel a visit (soft, idempotent)")
def cancel_visit(patient_id: str, visit_id: str, principal: Principal = CurrentPrincipal, db: Session = DB):
    authorize_patient(db, principal, patient_id, staff=CLINICAL_READ, caregiver_scope=SCOPE)
    v = _get_visit(db, patient_id, visit_id)
    if v.status == "DONE":
        raise conflict("A visit that took place cannot be cancelled.")
    if v.status != "CANCELLED":
        v.status = "CANCELLED"
        db.commit()
    return Response(status_code=204)
