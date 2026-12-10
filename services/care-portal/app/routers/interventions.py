"""Interventions (AMBULANCE / URGENT_HOME_VISIT / TELECONSULT), created by the orchestrator's escalation."""
from __future__ import annotations

from fastapi import APIRouter, Query, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..auth import CLINICAL_READ, DB, CurrentPrincipal, Principal, require_roles
from ..db import utcnow
from ..idempotency import idempotent_create
from ..models import Intervention
from ..problems import conflict, forbidden, not_found
from ..schemas import (InterventionIn, InterventionOut, InterventionPatch, InterventionStatus, InterventionType,
                       Page)
from .common import DEFAULT_LIMIT, MAX_LIMIT, get_patient_or_404, paginate

router = APIRouter(prefix="/api/v1/interventions", tags=["interventions"])

CREATORS = {"system", "coordinator", "admin"}
UPDATERS = {"system", "coordinator", "admin", "nurse", "doctor"}
TERMINAL = {"DONE", "CANCELLED"}


def _visible_patient_filter(principal: Principal, requested: str | None) -> str | None:
    """Clinical roles see everything (optional filter); a patient only their own; others nothing."""
    if principal.has_any(CLINICAL_READ):
        return requested
    if "patient" in principal.roles and principal.patient_id:
        if requested and requested != principal.patient_id:
            raise forbidden("You can only see your own interventions.")
        return principal.patient_id
    raise forbidden("Your role does not allow reading interventions.")


@router.get("", response_model=Page[InterventionOut], summary="List interventions (newest first)")
def list_interventions(principal: Principal = CurrentPrincipal, db: Session = DB,
                       patient_id: str | None = Query(None, alias="patientId"),
                       status: InterventionStatus | None = None,
                       type_: InterventionType | None = Query(None, alias="type"),
                       alert_id: str | None = Query(None, alias="alertId"),
                       limit: int = Query(DEFAULT_LIMIT, ge=1, le=MAX_LIMIT), offset: int = Query(0, ge=0)):
    patient_id = _visible_patient_filter(principal, patient_id)
    query = select(Intervention)
    if patient_id:
        query = query.where(Intervention.patient_id == patient_id)
    if status:
        query = query.where(Intervention.status == status.value)
    if type_:
        query = query.where(Intervention.type == type_.value)
    if alert_id:
        query = query.where(Intervention.alert_id == alert_id)
    rows, total = paginate(db, query, limit, offset, [Intervention.created_at.desc(), Intervention.id])
    return Page[InterventionOut](items=[InterventionOut.model_validate(r) for r in rows], total=total, limit=limit,
                                 offset=offset)


@router.get("/{intervention_id}", response_model=InterventionOut)
def get_intervention(intervention_id: str, principal: Principal = CurrentPrincipal, db: Session = DB):
    i = db.get(Intervention, intervention_id)
    if i is None:
        raise not_found(f"Intervention {intervention_id} does not exist.")
    _visible_patient_filter(principal, i.patient_id)
    return i


@router.post("", status_code=201, response_model=InterventionOut,
             summary="Request an intervention (roles: system, coordinator, admin; Idempotency-Key)")
def create_intervention(body: InterventionIn, request: Request, principal: Principal = CurrentPrincipal,
                        db: Session = DB):
    require_roles(principal, CREATORS)
    get_patient_or_404(db, body.patient_id)

    def create():
        now = utcnow()
        i = Intervention(patient_id=body.patient_id, alert_id=body.alert_id, type=body.type.value,
                         status="REQUESTED", notes=body.notes, created_at=now, updated_at=now)
        db.add(i)
        db.flush()
        return InterventionOut.model_validate(i), f"{request.url.path}/{i.id}"

    return idempotent_create(request, db, body, create)


@router.patch("/{intervention_id}", response_model=InterventionOut)
def patch_intervention(intervention_id: str, body: InterventionPatch, principal: Principal = CurrentPrincipal,
                       db: Session = DB):
    require_roles(principal, UPDATERS)
    i = db.get(Intervention, intervention_id)
    if i is None:
        raise not_found(f"Intervention {intervention_id} does not exist.")
    changes = body.model_dump(exclude_unset=True)
    new_status = changes.get("status")
    if new_status is not None and new_status.value != i.status:
        if i.status in TERMINAL:
            raise conflict(f"Intervention is {i.status}; its status can no longer change.")
        i.status = new_status.value
    if "notes" in changes:
        i.notes = body.notes
    i.updated_at = utcnow()
    db.commit()
    return i
