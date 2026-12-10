"""Helpers shared by routers."""
from __future__ import annotations

from typing import TypeVar

from sqlalchemy import Select, func, select
from sqlalchemy.orm import Session

from ..models import Patient
from ..problems import not_found

T = TypeVar("T")

DEFAULT_LIMIT = 50
MAX_LIMIT = 200


def get_patient_or_404(db: Session, patient_id: str) -> Patient:
    patient = db.get(Patient, patient_id)
    if patient is None:
        raise not_found(f"Patient {patient_id} does not exist.")
    return patient


def paginate(db: Session, query: Select, limit: int, offset: int, order_by) -> tuple[list, int]:
    total = db.scalar(select(func.count()).select_from(query.order_by(None).subquery())) or 0
    rows = db.scalars(query.order_by(*order_by).limit(limit).offset(offset)).all()
    return list(rows), total
