"""Free nurse/doctor/teleconsult slots. Deterministic: 08:00-17:00 clinic local time, every 30 min, one
provider per type; a slot is unavailable when a non-cancelled visit of that type starts inside it."""
from __future__ import annotations

from datetime import date, datetime, time, timedelta, timezone

from fastapi import APIRouter, Query, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..auth import DB, CurrentPrincipal, Principal
from ..models import HomeVisit
from ..schemas import AvailabilityOut, Slot, VisitType

router = APIRouter(prefix="/api/v1/availability", tags=["availability"])

DAY_START = time(8, 0)
DAY_END = time(17, 0)
SLOT = timedelta(minutes=30)


def slot_start(at: datetime, tz: timezone) -> datetime:
    local = at.astimezone(tz)
    floored = local.replace(minute=(local.minute // 30) * 30, second=0, microsecond=0)
    return floored


def booked_slot_starts(db: Session, visit_type: str, start: datetime, end: datetime, tz: timezone,
                       exclude_id: str | None = None) -> set[datetime]:
    rows = db.scalars(select(HomeVisit).where(HomeVisit.type == visit_type, HomeVisit.status != "CANCELLED",
                                              HomeVisit.scheduled_at >= start, HomeVisit.scheduled_at < end)).all()
    return {slot_start(v.scheduled_at, tz) for v in rows if v.id != exclude_id}


def is_slot_taken(db: Session, visit_type: str, at: datetime, tz: timezone, exclude_id: str | None = None) -> bool:
    start = slot_start(at, tz)
    return start in booked_slot_starts(db, visit_type, start, start + SLOT, tz, exclude_id)


@router.get("", response_model=AvailabilityOut, summary="Slots for a day and visit type")
def get_availability(request: Request, principal: Principal = CurrentPrincipal, db: Session = DB,
                     day: date | None = Query(None, alias="date", description="YYYY-MM-DD (default: today)"),
                     visit_type: VisitType = Query(VisitType.NURSE, alias="type")):
    tz: timezone = request.app.state.settings.clinic_tz
    day = day or datetime.now(tz).date()
    first = datetime.combine(day, DAY_START, tzinfo=tz)
    last = datetime.combine(day, DAY_END, tzinfo=tz)
    booked = booked_slot_starts(db, visit_type.value, first, last, tz)
    slots = []
    cursor = first
    while cursor < last:
        slots.append(Slot(start=cursor, end=cursor + SLOT, available=cursor not in booked))
        cursor += SLOT
    return AvailabilityOut(date=day, type=visit_type, slots=slots)
