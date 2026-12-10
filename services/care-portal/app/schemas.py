"""Pydantic v2 API schemas. JSON is camelCase (alias_generator=to_camel); responses serialize by alias."""
from __future__ import annotations

import datetime as _dt
from datetime import date, datetime
from enum import Enum
from typing import Generic, TypeVar

from pydantic import BaseModel, ConfigDict, Field, field_validator
from pydantic.alias_generators import to_camel

T = TypeVar("T")

TIME_PATTERN = r"^([01]\d|2[0-3]):[0-5]\d$"


class CamelModel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, from_attributes=True)


class InputModel(CamelModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, extra="forbid")


class Page(CamelModel, Generic[T]):
    items: list[T]
    total: int
    limit: int
    offset: int


# --------------------------------------------------------------------------- enums
class VisitType(str, Enum):
    NURSE = "NURSE"
    DOCTOR = "DOCTOR"
    TELECONSULT = "TELECONSULT"


class VisitStatus(str, Enum):
    PLANNED = "PLANNED"
    DONE = "DONE"
    CANCELLED = "CANCELLED"


class DeliveryStatus(str, Enum):
    PLANNED = "PLANNED"
    DELIVERED = "DELIVERED"
    CANCELLED = "CANCELLED"


class Scope(str, Enum):
    VISITS = "VISITS"
    MEDICATION = "MEDICATION"
    VITALS_SUMMARY = "VITALS_SUMMARY"


class InterventionType(str, Enum):
    AMBULANCE = "AMBULANCE"
    URGENT_HOME_VISIT = "URGENT_HOME_VISIT"
    TELECONSULT = "TELECONSULT"


class InterventionStatus(str, Enum):
    REQUESTED = "REQUESTED"
    DISPATCHED = "DISPATCHED"
    DONE = "DONE"
    CANCELLED = "CANCELLED"


# --------------------------------------------------------------------------- patients
class EmergencyContact(CamelModel):
    name: str = Field(min_length=1, max_length=120)
    relationship: str = Field(min_length=1, max_length=60)
    phone: str = Field(min_length=1, max_length=32)


class PatientOut(CamelModel):
    id: str
    code: str
    first_name: str
    last_name: str
    birth_date: date
    pathology: str
    code_apci: str | None = Field(default=None, alias="codeAPCI")
    matricule_assure: str
    ward_id: str | None = None
    address: str | None = None
    phone: str | None = None
    emergency_contact: EmergencyContact | None = None


class PatientUpdate(InputModel):
    address: str | None = Field(default=None, max_length=255)
    phone: str | None = Field(default=None, max_length=32)
    emergency_contact: EmergencyContact | None = None


# --------------------------------------------------------------------------- caregivers
class DelegationIn(InputModel):
    caregiver_user_id: str = Field(min_length=1, max_length=128)
    scopes: list[Scope] = Field(min_length=1)


class DelegationOut(CamelModel):
    id: str
    patient_id: str
    caregiver_user_id: str
    scopes: list[Scope]
    created_at: datetime


# --------------------------------------------------------------------------- visits
class HomeVisitIn(InputModel):
    type: VisitType
    scheduled_at: datetime
    notes: str | None = Field(default=None, max_length=2000)


class HomeVisitPatch(InputModel):
    scheduled_at: datetime | None = None
    status: VisitStatus | None = None
    notes: str | None = Field(default=None, max_length=2000)


class HomeVisitOut(CamelModel):
    id: str
    patient_id: str
    type: VisitType
    scheduled_at: datetime
    status: VisitStatus
    notes: str | None = None


# --------------------------------------------------------------------------- deliveries
class DeliveryIn(InputModel):
    equipment_code: str = Field(min_length=1, max_length=32)
    scheduled_at: datetime


class DeliveryPatch(InputModel):
    scheduled_at: datetime | None = None
    status: DeliveryStatus | None = None


class DeliveryOut(CamelModel):
    id: str
    patient_id: str
    equipment_code: str
    scheduled_at: datetime
    status: DeliveryStatus


# --------------------------------------------------------------------------- medication
class MedicationItemIn(InputModel):
    id: str | None = None
    drug: str = Field(min_length=1, max_length=128)
    dose: str = Field(min_length=1, max_length=64)
    times: list[str] = Field(min_length=1, max_length=12)

    @field_validator("times")
    @classmethod
    def _times(cls, v: list[str]) -> list[str]:
        import re

        for t in v:
            if not re.match(TIME_PATTERN, t):
                raise ValueError(f"time {t!r} must be HH:MM (24h)")
        return sorted(set(v))


class MedicationItemOut(CamelModel):
    id: str
    drug: str
    dose: str
    times: list[str]


class MedicationPlanIn(InputModel):
    items: list[MedicationItemIn] = Field(max_length=30)


class MedicationPlanOut(CamelModel):
    patient_id: str
    items: list[MedicationItemOut]


class IntakeIn(InputModel):
    item_id: str
    taken_at: datetime | None = None


class IntakeOut(CamelModel):
    id: str
    patient_id: str
    item_id: str
    taken_at: datetime


class AdherenceOut(CamelModel):
    patient_id: str
    window_days: int
    expected: int
    taken: int
    rate: float


# --------------------------------------------------------------------------- interventions
class InterventionIn(InputModel):
    # alertId may arrive as a number (telemetry ids are int64); it is stored and returned as a string.
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, extra="forbid",
                              coerce_numbers_to_str=True)

    patient_id: str
    alert_id: str | None = Field(default=None, max_length=64)
    type: InterventionType
    notes: str | None = Field(default=None, max_length=2000)


class InterventionPatch(InputModel):
    status: InterventionStatus | None = None
    notes: str | None = Field(default=None, max_length=2000)


class InterventionOut(CamelModel):
    id: str
    patient_id: str
    alert_id: str | None = None
    type: InterventionType
    status: InterventionStatus
    notes: str | None = None
    created_at: datetime
    updated_at: datetime


# --------------------------------------------------------------------------- availability
class Slot(CamelModel):
    start: datetime
    end: datetime
    available: bool


class AvailabilityOut(CamelModel):
    date: _dt.date
    type: VisitType
    slots: list[Slot]
