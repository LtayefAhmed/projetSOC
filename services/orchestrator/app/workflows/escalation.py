"""Workflow 2 — DeteriorationEscalation: alert handling with a timed escalation ladder.

L1 nurse   : intervention sheet on the ward (GraphQL).
L2 doctor  : + urgent home visit or teleconsultation (REST /interventions).
L3 SAMU    : + in parallel: CNAM TRANSPORT_URGENCE authorisation (SOAP) and AMBULANCE intervention (REST).
             Billing never blocks an emergency: on CNAM timeout/error the ambulance still leaves and
             coverage is PENDING_VERIFICATION.
An unacknowledged alert climbs one level every `timeout_s`; acknowledgement (status != OPEN on the gRPC stream) stops it.

Safety rules:
- repeats are absorbed, and more severe alerts supersede, only within one alert family (vital-sign alerts, else same type);
- a failed ambulance request keeps the escalation RETRYING until it goes through, even if the alert is acknowledged;
- an OPEN event replayed long after it was raised waits a short grace period first, so an ACK later in the
  same replay stops it before anything is dispatched.
"""
import asyncio
import logging
import os
import time
import uuid

from app.models import AlertEvent

log = logging.getLogger("orchestrator.escalation")

ABSORB_WINDOW_S = float(os.environ.get("ESCALATION_ABSORB_WINDOW_S", "900"))
RETRY_S = float(os.environ.get("ESCALATION_RETRY_S", "5"))
REPLAY_STALE_S = float(os.environ.get("ESCALATION_REPLAY_STALE_S", "30"))
REPLAY_GRACE_S = float(os.environ.get("ESCALATION_REPLAY_GRACE_S", "5"))
NEWS2_FAMILY = ["SINGLE_PARAMETER_RED", "NEWS2_MEDIUM", "NEWS2_HIGH"]
# A per-patient threshold breach (hr_high 110 for heart failure, glucose_low 0.70 g/L for diabetes...) fires
# alongside the patient's NEWS2 or hypoglycaemia alert during one deterioration. It belongs to whichever of the two
# is under way; otherwise it climbs its own ladder and sends a second ambulance to the same home.
CUSTOM = "CUSTOM_THRESHOLD"


def family(alert_type: str) -> list[str]:
    """Alerts that describe the same deterioration. NEWS2 and hypoglycaemia stay separate problems."""
    if alert_type == CUSTOM:
        return NEWS2_FAMILY + ["HYPOGLYCEMIA", CUSTOM]
    if alert_type in NEWS2_FAMILY:
        return NEWS2_FAMILY + [CUSTOM]
    if alert_type == "HYPOGLYCEMIA":
        return ["HYPOGLYCEMIA", CUSTOM]
    return [alert_type]
TRIGGERS = {"NEWS2_MEDIUM", "NEWS2_HIGH", "SINGLE_PARAMETER_RED", "HYPOGLYCEMIA", "FALL", "DEVICE_SILENT", "CUSTOM_THRESHOLD"}


def initial_level(a: AlertEvent) -> int:
    if a.type == "NEWS2_HIGH" or (a.type == "FALL" and not a.fall_movement_after):
        return 3
    if a.type == "NEWS2_MEDIUM":
        return 2
    return 1


def max_level(a: AlertEvent) -> int:
    return 2 if a.type == "DEVICE_SILENT" else 3


class EscalationEngine:
    def __init__(self, deps, timeout_s: float | None = None, soap_timeout_s: float | None = None,
                 retry_s: float = RETRY_S, replay_grace_s: float = REPLAY_GRACE_S, replay_stale_s: float = REPLAY_STALE_S):
        self.deps = deps
        self.retry_s, self.replay_grace_s, self.replay_stale_s = retry_s, replay_grace_s, replay_stale_s
        self.timeout_s = timeout_s if timeout_s is not None else deps.settings.escalation_timeout_s
        self.soap_timeout_s = soap_timeout_s if soap_timeout_s is not None else deps.settings.soap_timeout_s
        self._lock = asyncio.Lock()

    # ------------------------------------------------------------------ stream events
    async def handle_alert(self, a: AlertEvent) -> None:
        async with self._lock:
            if a.status == "OPEN":
                await self._start(a)
            else:
                self._stop(a)

    async def _start(self, a: AlertEvent) -> None:
        if a.type not in TRIGGERS:
            return
        store = self.deps.store
        if store.get_escalation(a.alert_id):
            return  # replayed event: already handled (idempotent per alert_id)
        # Telemetry re-raises a sustained deterioration as a new alert_id after its dedup window:
        # absorb it into the patient's recent escalation unless it is more severe (no second ambulance).
        cover = store.covering_escalation(a.patient_id, since=time.time() - ABSORB_WINDOW_S, min_level=initial_level(a),
                                          alert_types=family(a.type))
        if cover:
            store.create_escalation(a.alert_id, cover["workflow_id"], a.patient_id, a.type, a.news2_total, 0, 0, None,
                                    {"absorbedBy": cover["alert_id"]}, status="ABSORBED")
            step = store.start_step(cover["workflow_id"], "absorb_repeat_alert", "gRPC")
            store.finish_step(step, "DONE", detail={"alertId": a.alert_id, "type": a.type, "news2": a.news2_total,
                                                    "coveredBy": cover["alert_id"], "eventSeq": a.event_seq})
            return
        # A more severe alert takes over: stop the patient's running ladder so its timer cannot dispatch a second ambulance.
        for old in store.running_escalations(a.patient_id):
            if old["alert_type"] not in family(a.type):
                continue   # a different problem keeps its own ladder
            store.update_escalation(old["alert_id"], status="SUPERSEDED", due_at=None)
            step = store.start_step(old["workflow_id"], "superseded_by_alert", "gRPC")
            store.finish_step(step, "DONE", detail={"alertId": a.alert_id, "type": a.type, "news2": a.news2_total})
            store.set_status(old["workflow_id"], "COMPLETED")
        wf_id = f"esc-{a.alert_id}-{uuid.uuid4().hex[:6]}"
        store.create_workflow(wf_id, "DeteriorationEscalation", patient_id=a.patient_id, alert_id=a.alert_id,
                              context={"alertType": a.type, "news2": a.news2_total})
        level, top = initial_level(a), max_level(a)
        stale = a.raised_at is not None and time.time() - a.raised_at > self.replay_stale_s
        if stale:
            # replayed after downtime: park one level below, the timer starts the real level after the grace period
            level, due = level - 1, time.time() + self.replay_grace_s
        else:
            due = None if level >= top else time.time() + self.timeout_s
        if not store.create_escalation(a.alert_id, wf_id, a.patient_id, a.type, a.news2_total, level, top, due, {"actions": []}):
            return
        step = store.start_step(wf_id, "receive_alert", "gRPC")
        store.finish_step(step, "DONE", detail={"alertId": a.alert_id, "type": a.type, "news2": a.news2_total, "eventSeq": a.event_seq,
                                                **({"replayedAfterS": round(time.time() - a.raised_at)} if stale else {})})
        await self._enrich(wf_id, a)
        if stale:
            return
        await self._run_level(a.alert_id, level)
        self._settle(a.alert_id, wf_id, level, top)

    def _stop(self, a: AlertEvent) -> None:
        store = self.deps.store
        esc = store.get_escalation(a.alert_id)
        if esc and esc["status"] == "ABSORBED":
            esc = store.get_escalation(esc["context"]["absorbedBy"])
        if not esc or esc["status"] != "RUNNING":
            return
        store.update_escalation(esc["alert_id"], status="STOPPED", due_at=None)
        step = store.start_step(esc["workflow_id"], f"alert_{a.status.lower()}", "gRPC")
        store.finish_step(step, "DONE", detail={"by": a.acknowledged_by, "level": esc["level"]})
        store.set_status(esc["workflow_id"], "COMPLETED")

    # ------------------------------------------------------------------ timer
    async def tick(self, now: float | None = None) -> None:
        now = now if now is not None else time.time()
        async with self._lock:
            for esc in self.deps.store.due_escalations(now):
                if esc["status"] == "RETRYING":
                    await self._retry_ambulance(esc, now)
                    continue
                level = esc["level"] + 1
                top = esc["max_level"]
                self.deps.store.update_escalation(esc["alert_id"], level=level,
                                                  due_at=None if level >= top else now + self.timeout_s)
                await self._run_level(esc["alert_id"], level)
                self._settle(esc["alert_id"], esc["workflow_id"], level, top, now)

    def _settle(self, alert_id: int, wf_id: str, level: int, top: int, now: float | None = None) -> None:
        store = self.deps.store
        if store.get_escalation(alert_id)["context"].get("retry") == "ambulance":
            store.update_escalation(alert_id, status="RETRYING", due_at=(now or time.time()) + self.retry_s)
        elif level >= top:
            store.update_escalation(alert_id, status="DONE", due_at=None)
            store.set_status(wf_id, "COMPLETED")

    async def _retry_ambulance(self, esc: dict, now: float) -> None:
        store, alert_id = self.deps.store, esc["alert_id"]
        try:
            await self._step(esc["workflow_id"], "L3_dispatch_ambulance", "REST", self._ambulance_call(esc))
        except Exception:  # noqa: BLE001
            store.update_escalation(alert_id, due_at=now + self.retry_s)
            return
        ctx = esc["context"]
        ctx.pop("retry", None)
        ctx["actions"] = [a for a in ctx.get("actions", []) if a != "AMBULANCE_REQUEST_FAILED"] + ["DISPATCH_AMBULANCE"]
        store.update_escalation(alert_id, context=ctx, status="DONE", due_at=None)
        await self._publish_sheet(store.get_escalation(alert_id), esc["level"])
        store.set_status(esc["workflow_id"], "COMPLETED")

    def _ambulance_call(self, esc: dict):
        return self.deps.portal.create_intervention(
            {"patientId": esc["patient_id"], "alertId": str(esc["alert_id"]), "type": "AMBULANCE"}, f"{esc['alert_id']}:L3:ambulance")

    # ------------------------------------------------------------------ actions
    async def _step(self, wf_id: str, name: str, protocol: str, coro):
        sid = self.deps.store.start_step(wf_id, name, protocol)
        try:
            res = await coro
            self.deps.store.finish_step(sid, "DONE", detail=res)
            return res
        except Exception as e:  # noqa: BLE001
            self.deps.store.finish_step(sid, "FAILED", error=f"{type(e).__name__}: {e}")
            raise

    async def _enrich(self, wf_id: str, a: AlertEvent) -> None:
        esc = self.deps.store.get_escalation(a.alert_id)
        ctx = esc["context"]
        try:
            ctx["vitals"] = await self._step(wf_id, "get_latest_vitals", "gRPC", self.deps.telemetry.latest_vitals(a.patient_id))
        except Exception:  # noqa: BLE001 - enrichment is best effort
            pass
        try:
            ctx["patient"] = await self._step(wf_id, "load_patient_profile", "REST", self.deps.portal.get_patient(a.patient_id))
        except Exception:  # noqa: BLE001
            pass
        self.deps.store.update_escalation(a.alert_id, context=ctx)

    async def _run_level(self, alert_id: int, level: int) -> None:
        store, portal = self.deps.store, self.deps.portal
        esc = store.get_escalation(alert_id)
        wf_id, ctx, atype = esc["workflow_id"], esc["context"], esc["alert_type"]
        actions: list[str] = ctx.get("actions", [])
        coverage = ctx.get("coverage", "NOT_REQUIRED")

        if level == 1:
            actions.append("CALL_PATIENT_OR_CAREGIVER" if atype == "DEVICE_SILENT" else "NOTIFY_NURSE")
        elif level == 2:
            itype = "TELECONSULT" if atype in ("DEVICE_SILENT", "HYPOGLYCEMIA") else "URGENT_HOME_VISIT"
            try:
                await self._step(wf_id, "L2_book_urgent_care", "REST", portal.create_intervention(
                    {"patientId": esc["patient_id"], "alertId": str(alert_id), "type": itype}, f"{alert_id}:L2:intervention"))
                actions += ["NOTIFY_DOCTOR", itype]
            except Exception:  # noqa: BLE001
                actions.append(f"{itype}_FAILED")
        elif level >= 3:
            coverage, ambulance_ok = await self._level3(wf_id, alert_id, esc, ctx)
            actions += ["NOTIFY_DOCTOR", "DISPATCH_AMBULANCE" if ambulance_ok else "AMBULANCE_REQUEST_FAILED"]
            if not ambulance_ok:
                ctx["retry"] = "ambulance"

        ctx["actions"], ctx["coverage"] = actions, coverage
        store.update_escalation(alert_id, context=ctx)
        await self._publish_sheet(store.get_escalation(alert_id), level)

    async def _publish_sheet(self, esc: dict, level: int) -> None:
        alert_id, wf_id, atype, ctx = esc["alert_id"], esc["workflow_id"], esc["alert_type"], esc["context"]
        actions, coverage = ctx.get("actions", []), ctx.get("coverage", "NOT_REQUIRED")
        patient = ctx.get("patient") or {}
        name = f"{patient.get('firstName', '')} {patient.get('lastName', '')}".strip() or esc["patient_id"]
        sheet = {
            "alertId": str(alert_id), "patientId": esc["patient_id"], "level": level, "alertType": atype,
            "news2Total": esc["news2_total"], "coverageStatus": coverage, "actions": actions,
            "summary": f"Level {level} — {atype.replace('_', ' ').title()} for {name}",
        }
        try:
            await self._step(wf_id, f"L{level}_intervention_sheet", "GraphQL", self.deps.ward.upsert_sheet(sheet))
        except Exception:  # noqa: BLE001
            log.error("could not publish intervention sheet", extra={"alert_id": alert_id})

    async def _level3(self, wf_id: str, alert_id: int, esc: dict, ctx: dict) -> tuple[str, bool]:
        patient = ctx.get("patient") or {}

        async def authorise():
            if not patient.get("matriculeAssure"):
                raise RuntimeError("no insured number")
            return await asyncio.wait_for(self.deps.cnam.demander_accord(
                patient["matriculeAssure"], "TRANSPORT_URGENCE", patient.get("codeAPCI"), 1, [], [], f"{alert_id}:L3:transport"),
                timeout=self.soap_timeout_s)

        async def ambulance():
            return await self._ambulance_call(esc)

        auth_res, amb_res = await asyncio.gather(
            self._step(wf_id, "L3_emergency_transport_authorization", "SOAP", authorise()),
            self._step(wf_id, "L3_dispatch_ambulance", "REST", ambulance()),
            return_exceptions=True)
        if isinstance(auth_res, BaseException):
            coverage = "PENDING_VERIFICATION"
        else:
            coverage = {"ACCORDE": "ACCORDED", "REFUSE": "REFUSED"}.get(auth_res.get("statut"), "PENDING_VERIFICATION")
        return coverage, not isinstance(amb_res, BaseException)
