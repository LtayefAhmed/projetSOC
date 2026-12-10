from __future__ import annotations

from fastapi import APIRouter, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..auth import CLINICAL_READ, DB, CurrentPrincipal, Principal, authorize_patient, delegated_patient_ids
from ..models import Patient
from ..problems import forbidden, not_found
from ..schemas import Page, PatientOut, PatientUpdate
from .common import DEFAULT_LIMIT, MAX_LIMIT, get_patient_or_404, paginate

router = APIRouter(prefix="/api/v1/patients", tags=["patients"])

PROFILE_EDITORS = {"nurse", "doctor", "coordinator", "admin"}


@router.get("", response_model=Page[PatientOut], summary="List patients visible to the caller")
def list_patients(principal: Principal = CurrentPrincipal, db: Session = DB,
                  limit: int = Query(DEFAULT_LIMIT, ge=1, le=MAX_LIMIT), offset: int = Query(0, ge=0),
                  ids: str | None = Query(None, description="Comma-separated patient ids (batch lookup)"),
                  ward_id: str | None = Query(None, alias="wardId")):
    query = select(Patient)
    if not principal.has_any(CLINICAL_READ):
        allowed: set[str] = set()
        if "patient" in principal.roles and principal.patient_id:
            allowed.add(principal.patient_id)
        if "caregiver" in principal.roles:
            allowed.update(delegated_patient_ids(db, principal.user_id))
        if not principal.roles & {"patient", "caregiver"}:
            raise forbidden("Your role does not allow listing patients.")
        query = query.where(Patient.id.in_(allowed))
    if ids:
        query = query.where(Patient.id.in_([i.strip() for i in ids.split(",") if i.strip()]))
    if ward_id:
        query = query.where(Patient.ward_id == ward_id)
    rows, total = paginate(db, query, limit, offset, [Patient.code])
    return Page[PatientOut](items=[PatientOut.model_validate(r) for r in rows], total=total, limit=limit,
                            offset=offset)


@router.get("/me", response_model=PatientOut, summary="The caller's own patient profile")
def get_me(principal: Principal = CurrentPrincipal, db: Session = DB):
    if "patient" not in principal.roles or not principal.patient_id:
        raise forbidden("No patient record is linked to this account.")
    patient = db.get(Patient, principal.patient_id)
    if patient is None:
        raise not_found("The patient record linked to this account does not exist.")
    return patient


@router.get("/{patient_id}", response_model=PatientOut)
def get_patient(patient_id: str, principal: Principal = CurrentPrincipal, db: Session = DB):
    authorize_patient(db, principal, patient_id, caregiver_scope="*")
    return get_patient_or_404(db, patient_id)


@router.patch("/{patient_id}", response_model=PatientOut, summary="Update contact details")
def patch_patient(patient_id: str, body: PatientUpdate, principal: Principal = CurrentPrincipal, db: Session = DB):
    authorize_patient(db, principal, patient_id, staff=PROFILE_EDITORS)
    patient = get_patient_or_404(db, patient_id)
    changes = body.model_dump(exclude_unset=True)
    for field_name in ("address", "phone"):
        if field_name in changes:
            setattr(patient, field_name, changes[field_name])
    if "emergency_contact" in changes:
        patient.emergency_contact = (body.emergency_contact.model_dump() if body.emergency_contact else None)
    db.commit()
    return patient
