"""Saga store: workflow instances, their steps, escalations and the alert stream cursor."""
import json
import time
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import (Boolean, Column, DateTime, Float, Index, Integer, MetaData, String, Table, Text, create_engine,
                        func, insert, select, text, update)
from sqlalchemy.engine import Engine
from sqlalchemy.exc import IntegrityError

metadata = MetaData()

workflow_instances = Table(
    "workflow_instances", metadata,
    Column("id", String(64), primary_key=True),
    Column("type", String(40), nullable=False),
    Column("status", String(20), nullable=False),
    Column("patient_id", String(64)),
    Column("alert_id", Integer),
    Column("context", Text, nullable=False, default="{}"),
    Column("correlation_id", String(64)),
    Column("created_at", DateTime(timezone=True), nullable=False),
    Column("updated_at", DateTime(timezone=True), nullable=False),
)
# At most one RUNNING admission per patient (guards double-clicks / concurrent requests).
Index("one_running_admission_per_patient", workflow_instances.c.patient_id, unique=True,
      sqlite_where=text("type = 'AdmissionHAD' AND status = 'RUNNING'"),
      postgresql_where=text("type = 'AdmissionHAD' AND status = 'RUNNING'"))

workflow_steps = Table(
    "workflow_steps", metadata,
    Column("id", Integer, primary_key=True, autoincrement=True),
    Column("workflow_id", String(64), nullable=False, index=True),
    Column("name", String(80), nullable=False),
    Column("protocol", String(10), nullable=False),
    Column("status", String(20), nullable=False),
    Column("started_at", DateTime(timezone=True), nullable=False),
    Column("finished_at", DateTime(timezone=True)),
    Column("error", Text),
    Column("detail", Text),
    Column("compensated", Boolean, nullable=False, default=False),
)

escalations = Table(
    "escalations", metadata,
    Column("alert_id", Integer, primary_key=True, autoincrement=False),
    Column("workflow_id", String(64), nullable=False),
    Column("patient_id", String(64), nullable=False),
    Column("alert_type", String(40), nullable=False),
    Column("news2_total", Integer),
    Column("level", Integer, nullable=False),
    Column("max_level", Integer, nullable=False),
    Column("due_at", Float),  # epoch seconds; NULL when no further escalation
    Column("status", String(20), nullable=False),  # RUNNING | STOPPED | DONE | ABSORBED | SUPERSEDED
    Column("context", Text, nullable=False, default="{}"),
    Column("created_at", Float),  # epoch seconds
)

cursors = Table(
    "alert_cursor", metadata,
    Column("name", String(40), primary_key=True),
    Column("last_seq", Integer, nullable=False),
)


class DuplicateWorkflow(Exception):
    pass


def make_engine(url: str) -> Engine:
    if url.startswith("sqlite"):
        return create_engine(url, connect_args={"check_same_thread": False})
    return create_engine(url, pool_pre_ping=True, pool_size=5)


def init_db(engine: Engine) -> None:
    metadata.create_all(engine)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(d: datetime | None) -> str | None:
    if d is None:
        return None
    if d.tzinfo is None:
        d = d.replace(tzinfo=timezone.utc)
    return d.isoformat()


class Store:
    def __init__(self, engine: Engine):
        self.engine = engine

    # ---- workflows ----
    def create_workflow(self, wf_id: str, type_: str, patient_id: str | None = None, alert_id: int | None = None,
                        context: dict | None = None, correlation_id: str | None = None) -> None:
        try:
            with self.engine.begin() as c:
                c.execute(insert(workflow_instances).values(
                    id=wf_id, type=type_, status="RUNNING", patient_id=patient_id, alert_id=alert_id,
                    context=json.dumps(context or {}), correlation_id=correlation_id, created_at=_now(), updated_at=_now()))
        except IntegrityError as e:
            raise DuplicateWorkflow(str(e)) from e

    def set_status(self, wf_id: str, status: str) -> None:
        with self.engine.begin() as c:
            c.execute(update(workflow_instances).where(workflow_instances.c.id == wf_id).values(status=status, updated_at=_now()))

    def start_step(self, wf_id: str, name: str, protocol: str) -> int:
        with self.engine.begin() as c:
            r = c.execute(insert(workflow_steps).values(
                workflow_id=wf_id, name=name, protocol=protocol, status="RUNNING", started_at=_now(), compensated=False))
            return int(r.inserted_primary_key[0])

    def finish_step(self, step_id: int, status: str, error: str | None = None, detail: Any = None) -> None:
        with self.engine.begin() as c:
            c.execute(update(workflow_steps).where(workflow_steps.c.id == step_id).values(
                status=status, finished_at=_now(), error=error, detail=json.dumps(detail, default=str) if detail is not None else None))

    def mark_compensated(self, step_id: int) -> None:
        with self.engine.begin() as c:
            c.execute(update(workflow_steps).where(workflow_steps.c.id == step_id).values(compensated=True))

    def _wf_dict(self, row, steps) -> dict:
        return {
            "id": row.id, "type": row.type, "status": row.status, "patientId": row.patient_id, "alertId": row.alert_id,
            "context": json.loads(row.context or "{}"), "correlationId": row.correlation_id,
            "createdAt": _iso(row.created_at), "updatedAt": _iso(row.updated_at),
            "steps": [{
                "id": s.id, "name": s.name, "protocol": s.protocol, "status": s.status, "startedAt": _iso(s.started_at),
                "finishedAt": _iso(s.finished_at), "error": s.error, "compensated": bool(s.compensated),
                "detail": json.loads(s.detail) if s.detail else None,
            } for s in steps],
        }

    def get_workflow(self, wf_id: str) -> dict | None:
        with self.engine.connect() as c:
            row = c.execute(select(workflow_instances).where(workflow_instances.c.id == wf_id)).first()
            if not row:
                return None
            steps = c.execute(select(workflow_steps).where(workflow_steps.c.workflow_id == wf_id).order_by(workflow_steps.c.id)).all()
            return self._wf_dict(row, steps)

    def list_workflows(self, type_: str | None = None, limit: int = 50) -> list[dict]:
        with self.engine.connect() as c:
            q = select(workflow_instances).order_by(workflow_instances.c.created_at.desc()).limit(limit)
            if type_:
                q = q.where(workflow_instances.c.type == type_)
            rows = c.execute(q).all()
            out = []
            for row in rows:
                steps = c.execute(select(workflow_steps).where(workflow_steps.c.workflow_id == row.id).order_by(workflow_steps.c.id)).all()
                out.append(self._wf_dict(row, steps))
            return out

    def running_workflow_ids(self, type_: str) -> list[str]:
        with self.engine.connect() as c:
            return [r.id for r in c.execute(select(workflow_instances.c.id).where(
                workflow_instances.c.type == type_, workflow_instances.c.status == "RUNNING")).all()]

    def running_admission(self, patient_id: str) -> bool:
        with self.engine.connect() as c:
            return c.execute(select(func.count()).select_from(workflow_instances).where(
                workflow_instances.c.patient_id == patient_id, workflow_instances.c.type == "AdmissionHAD",
                workflow_instances.c.status == "RUNNING")).scalar_one() > 0

    # ---- escalations ----
    def create_escalation(self, alert_id: int, workflow_id: str, patient_id: str, alert_type: str, news2_total: int | None,
                          level: int, max_level: int, due_at: float | None, context: dict, status: str = "RUNNING") -> bool:
        try:
            with self.engine.begin() as c:
                c.execute(insert(escalations).values(
                    alert_id=alert_id, workflow_id=workflow_id, patient_id=patient_id, alert_type=alert_type, news2_total=news2_total,
                    level=level, max_level=max_level, due_at=due_at, status=status, context=json.dumps(context, default=str),
                    created_at=time.time()))
            return True
        except IntegrityError:
            return False

    def get_escalation(self, alert_id: int) -> dict | None:
        with self.engine.connect() as c:
            r = c.execute(select(escalations).where(escalations.c.alert_id == alert_id)).first()
            if not r:
                return None
            d = dict(r._mapping)
            d["context"] = json.loads(d["context"] or "{}")
            return d

    def running_escalations(self, patient_id: str) -> list[dict]:
        with self.engine.connect() as c:
            rows = c.execute(select(escalations.c.alert_id).where(
                escalations.c.patient_id == patient_id, escalations.c.status == "RUNNING")).all()
        return [self.get_escalation(r.alert_id) for r in rows]

    def covering_escalation(self, patient_id: str, since: float, min_level: int, alert_types: list[str] | None = None) -> dict | None:
        """Most recent non-absorbed escalation for the patient and alert family, created after `since`, at level >= min_level."""
        with self.engine.connect() as c:
            q = select(escalations.c.alert_id).where(
                escalations.c.patient_id == patient_id, escalations.c.status != "ABSORBED",
                escalations.c.created_at >= since, escalations.c.level >= min_level)
            if alert_types is not None:
                q = q.where(escalations.c.alert_type.in_(alert_types))
            r = c.execute(q.order_by(escalations.c.created_at.desc()).limit(1)).first()
        return self.get_escalation(r.alert_id) if r else None

    def update_escalation(self, alert_id: int, **values) -> None:
        if "context" in values:
            values["context"] = json.dumps(values["context"], default=str)
        with self.engine.begin() as c:
            c.execute(update(escalations).where(escalations.c.alert_id == alert_id).values(**values))

    def due_escalations(self, now: float) -> list[dict]:
        with self.engine.connect() as c:
            rows = c.execute(select(escalations.c.alert_id).where(
                escalations.c.status.in_(("RUNNING", "RETRYING")), escalations.c.due_at.is_not(None), escalations.c.due_at <= now)).all()
        return [self.get_escalation(r.alert_id) for r in rows]

    # ---- alert cursor ----
    def get_cursor(self, name: str) -> int:
        with self.engine.connect() as c:
            r = c.execute(select(cursors.c.last_seq).where(cursors.c.name == name)).first()
            return int(r.last_seq) if r else 0

    def set_cursor(self, name: str, value: int) -> None:
        with self.engine.begin() as c:
            n = c.execute(update(cursors).where(cursors.c.name == name).values(last_seq=value)).rowcount
            if not n:
                c.execute(insert(cursors).values(name=name, last_seq=value))
