"""Equipment deliveries. Planned by staff/orchestrator; patient and VISITS-scoped caregivers can read.
DELETE is a soft cancel and idempotent (saga compensation)."""
from __future__ import annotations

from datetime import datetime, timezone

from fastapi import APIRouter, Query, Request, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..auth import CLINICAL_READ, DB, CurrentPrincipal, Principal, authorize_patient
from ..db import utcnow
from ..idempotency import idempotent_create
from ..models import EquipmentDelivery
from ..problems import conflict, not_found, unprocessable
from ..schemas import DeliveryIn, DeliveryOut, DeliveryPatch, DeliveryStatus, Page
from .common import DEFAULT_LIMIT, MAX_LIMIT, get_patient_or_404, paginate

router = APIRouter(prefix="/api/v1/patients/{patient_id}/equipment-deliveries", tags=["equipment-deliveries"])

SCOPE = "VISITS"


def _aware(dt: datetime) -> datetime:
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def _get(db: Session, patient_id: str, delivery_id: str) -> EquipmentDelivery:
    d = db.get(EquipmentDelivery, delivery_id)
    if d is None or d.patient_id != patient_id:
        raise not_found(f"Equipment delivery {delivery_id} does not exist for this patient.")
    return d


@router.get("", response_model=Page[DeliveryOut])
def list_deliveries(patient_id: str, principal: Principal = CurrentPrincipal, db: Session = DB,
                    status: DeliveryStatus | None = None,
                    limit: int = Query(DEFAULT_LIMIT, ge=1, le=MAX_LIMIT), offset: int = Query(0, ge=0)):
    authorize_patient(db, principal, patient_id, caregiver_scope=SCOPE)
    get_patient_or_404(db, patient_id)
    query = select(EquipmentDelivery).where(EquipmentDelivery.patient_id == patient_id)
    if status:
        query = query.where(EquipmentDelivery.status == status.value)
    rows, total = paginate(db, query, limit, offset, [EquipmentDelivery.scheduled_at])
    return Page[DeliveryOut](items=[DeliveryOut.model_validate(r) for r in rows], total=total, limit=limit,
                             offset=offset)


@router.get("/{delivery_id}", response_model=DeliveryOut)
def get_delivery(patient_id: str, delivery_id: str, principal: Principal = CurrentPrincipal, db: Session = DB):
    authorize_patient(db, principal, patient_id, caregiver_scope=SCOPE)
    return _get(db, patient_id, delivery_id)


@router.post("", status_code=201, response_model=DeliveryOut, summary="Schedule a delivery (Idempotency-Key)")
def create_delivery(patient_id: str, body: DeliveryIn, request: Request, principal: Principal = CurrentPrincipal,
                    db: Session = DB):
    authorize_patient(db, principal, patient_id, staff=CLINICAL_READ, patient_self=False)
    get_patient_or_404(db, patient_id)
    codes: set[str] = request.app.state.equipment_codes
    if body.equipment_code not in codes:
        raise unprocessable(f"Unknown equipmentCode {body.equipment_code!r}; expected one of {sorted(codes)}.")

    def create():
        d = EquipmentDelivery(patient_id=patient_id, equipment_code=body.equipment_code,
                              scheduled_at=_aware(body.scheduled_at), status="PLANNED", created_at=utcnow())
        db.add(d)
        db.flush()
        return DeliveryOut.model_validate(d), f"{request.url.path}/{d.id}"

    return idempotent_create(request, db, body, create)


@router.patch("/{delivery_id}", response_model=DeliveryOut)
def patch_delivery(patient_id: str, delivery_id: str, body: DeliveryPatch, principal: Principal = CurrentPrincipal,
                   db: Session = DB):
    authorize_patient(db, principal, patient_id, staff=CLINICAL_READ, patient_self=False)
    d = _get(db, patient_id, delivery_id)
    changes = body.model_dump(exclude_unset=True)
    new_status = changes.get("status")
    if new_status is not None and new_status.value != d.status:
        if d.status != "PLANNED":
            raise conflict(f"Delivery is {d.status}; its status can no longer change.")
        d.status = new_status.value
    if changes.get("scheduled_at") is not None:
        if d.status != "PLANNED":
            raise conflict(f"Delivery is {d.status}; it can no longer be rescheduled.")
        d.scheduled_at = _aware(body.scheduled_at)
    db.commit()
    return d


@router.delete("/{delivery_id}", status_code=204, summary="Cancel a delivery (soft, idempotent)")
def cancel_delivery(patient_id: str, delivery_id: str, principal: Principal = CurrentPrincipal, db: Session = DB):
    authorize_patient(db, principal, patient_id, staff=CLINICAL_READ, patient_self=False)
    d = _get(db, patient_id, delivery_id)
    if d.status == "DELIVERED":
        raise conflict("Delivered equipment cannot be cancelled.")
    if d.status != "CANCELLED":
        d.status = "CANCELLED"
        db.commit()
    return Response(status_code=204)
