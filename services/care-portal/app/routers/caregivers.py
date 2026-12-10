"""Caregiver delegation = the patient's consent. The patient (or coordinator/admin) grants and revokes it."""
from __future__ import annotations

from fastapi import APIRouter, Request, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..auth import CLINICAL_READ, DB, CurrentPrincipal, Principal, authorize_patient
from ..db import utcnow
from ..idempotency import idempotent_create
from ..models import CaregiverDelegation
from ..problems import conflict, not_found
from ..schemas import DelegationIn, DelegationOut, Page
from .common import get_patient_or_404

router = APIRouter(prefix="/api/v1/patients/{patient_id}/caregivers", tags=["caregivers"])

DELEGATION_ADMINS = {"coordinator", "admin"}


def _active(db: Session, patient_id: str) -> list[CaregiverDelegation]:
    return list(db.scalars(select(CaregiverDelegation).where(
        CaregiverDelegation.patient_id == patient_id, CaregiverDelegation.revoked_at.is_(None))
        .order_by(CaregiverDelegation.created_at)).all())


@router.get("", response_model=Page[DelegationOut])
def list_delegations(patient_id: str, principal: Principal = CurrentPrincipal, db: Session = DB):
    authorize_patient(db, principal, patient_id, staff=CLINICAL_READ)
    get_patient_or_404(db, patient_id)
    rows = _active(db, patient_id)
    return Page[DelegationOut](items=[DelegationOut.model_validate(r) for r in rows], total=len(rows),
                               limit=len(rows), offset=0)


@router.post("", status_code=201, response_model=DelegationOut, summary="Grant a caregiver scoped access")
def create_delegation(patient_id: str, body: DelegationIn, request: Request,
                      principal: Principal = CurrentPrincipal, db: Session = DB):
    authorize_patient(db, principal, patient_id, staff=DELEGATION_ADMINS)
    get_patient_or_404(db, patient_id)

    def create():
        if any(d.caregiver_user_id == body.caregiver_user_id for d in _active(db, patient_id)):
            raise conflict(f"{body.caregiver_user_id} already has an active delegation; revoke it first.")
        d = CaregiverDelegation(patient_id=patient_id, caregiver_user_id=body.caregiver_user_id,
                                scopes=sorted({s.value for s in body.scopes}), created_at=utcnow())
        db.add(d)
        db.flush()
        return DelegationOut.model_validate(d), f"{request.url.path}/{d.id}"

    return idempotent_create(request, db, body, create)


@router.delete("/{delegation_id}", status_code=204, summary="Revoke a delegation (idempotent)")
def revoke_delegation(patient_id: str, delegation_id: str, principal: Principal = CurrentPrincipal,
                      db: Session = DB):
    authorize_patient(db, principal, patient_id, staff=DELEGATION_ADMINS)
    d = db.get(CaregiverDelegation, delegation_id)
    if d is None or d.patient_id != patient_id:
        raise not_found(f"Delegation {delegation_id} does not exist for this patient.")
    if d.revoked_at is None:
        d.revoked_at = utcnow()
        db.commit()
    return Response(status_code=204)
