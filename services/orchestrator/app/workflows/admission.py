"""Workflow 1 — AdmissionHAD: admit a patient into a virtual bed (saga with compensation).

1 REST  load_patient_profile
2 SOAP  verify_apci_eligibility
3 SOAP  request_prior_authorization      (REFUSE -> REJECTED)        compensate: annulerAccordPrealable
4 REST  book_home_visit_and_equipment                                  compensate: cancel visit + deliveries
5 gRPC  provision_device (pathology thresholds)                        compensate: DecommissionDevice
6 GraphQL admit_to_virtual_bed                                         compensate: dischargePatient
"""
from datetime import datetime, timedelta, timezone

from pydantic import BaseModel, Field

import logging

from app.saga import BusinessRejection, Step, compensate, run_saga

log = logging.getLogger("orchestrator.admission")

DEFAULT_EQUIPMENT = {
    "COPD": ["OXY_CONC", "PULSE_OX"],
    "HEART_FAILURE": ["ECG_PATCH", "PULSE_OX"],
    "DIABETES_T1": ["GLUCOMETER", "PULSE_OX"],
    "DIABETES_T2": ["GLUCOMETER", "PULSE_OX"],
    "POST_OP": ["PULSE_OX", "FALL_SENSOR"],
}


class AdmissionRequest(BaseModel):
    patientId: str
    wardId: str
    durationDays: int = Field(default=14, ge=1, le=90)
    equipment: list[str] = Field(default_factory=list)


def thresholds_for(pathology: str) -> dict:
    return {
        "spo2_low": 88 if pathology == "COPD" else 92,
        "hr_high": 110 if pathology == "HEART_FAILURE" else 120,
        "hr_low": 45,
        "glucose_low_g_l": 0.70 if pathology.startswith("DIABETES") else 0,
    }


def acts_for(duration_days: int) -> list[dict]:
    """Initial doctor home visit + one nurse act per day."""
    return [
        {"lettreCle": "V", "coefficient": 1, "quantite": 1},
        {"lettreCle": "AMI", "coefficient": 3, "quantite": duration_days},
    ]


def build_admission_steps(deps, wf_id: str, req: AdmissionRequest, started_at: datetime | None = None) -> list[Step]:
    """Every request body is derived from (wf_id, req, started_at) so a replay with the same idempotency key
    is byte-identical: compensation and restart recovery can replay an in-flight call to learn its id."""
    cnam, portal, ward, telemetry = deps.cnam, deps.portal, deps.ward, deps.telemetry
    t0 = started_at or datetime.now(timezone.utc)
    book_step = "book_home_visit_and_equipment"
    visit_key = f"{wf_id}:{book_step}:visit"

    def delivery_key(code: str) -> str:
        return f"{wf_id}:{book_step}:delivery:{code}"

    def replay_allowed(ctx) -> bool:
        return ctx.get("_maybe_committed", True)

    async def ensure_patient(ctx):
        if "patient" not in ctx:
            p = await portal.get_patient(req.patientId)
            ctx["patient"] = p
            ctx["equipment"] = req.equipment or DEFAULT_EQUIPMENT.get(p["pathology"], ["PULSE_OX"])
        return ctx["patient"]

    async def load_profile(ctx):
        p = await ensure_patient(ctx)
        return {"code": p["code"], "pathology": p["pathology"], "codeAPCI": p.get("codeAPCI")}

    async def verify_eligibility(ctx):
        p = ctx["patient"]
        return await cnam.verifier_eligibilite(p["matriculeAssure"], p.get("codeAPCI"))

    async def demand(ctx):
        p = await ensure_patient(ctx)
        return await cnam.demander_accord(
            p["matriculeAssure"], "HAD", p.get("codeAPCI"), req.durationDays, acts_for(req.durationDays),
            [{"code": e, "joursLocation": req.durationDays} for e in ctx["equipment"]], f"{wf_id}:accord")

    async def request_authorization(ctx):
        res = await demand(ctx)
        ctx["accord"] = res
        if res["statut"] == "REFUSE":
            raise BusinessRejection(res.get("motifRefus") or "REFUSE")
        return res

    async def cancel_authorization(ctx):
        accord = ctx.get("accord")
        if accord is None:
            if not replay_allowed(ctx):
                return
            accord = await demand(ctx)          # same referenceDemande: returns the existing accord, if any
        if accord.get("statut") == "REFUSE" or not accord.get("numeroAccord"):
            return
        await cnam.annuler_accord(accord["numeroAccord"], f"Admission {wf_id} annulée (compensation)")

    def visit_body():
        day = (t0 + timedelta(days=1)).replace(hour=9, minute=0, second=0, microsecond=0)
        return {"type": "NURSE", "scheduledAt": day.isoformat(), "notes": f"HAD admission {wf_id} — first nurse visit"}

    def delivery_body(code: str):
        return {"equipmentCode": code, "scheduledAt": t0.isoformat()}

    async def call_booking(ctx, key: str):
        if key == visit_key:
            return await portal.create_home_visit(req.patientId, visit_body(), key)
        code = key.rsplit(":", 1)[1]
        return await portal.create_delivery(req.patientId, delivery_body(code), key)

    async def book(ctx):
        await ensure_patient(ctx)
        booked: dict[str, str] = ctx.setdefault("booked", {})
        ctx["booking_attempted"] = []
        for key in [visit_key, *[delivery_key(c) for c in ctx["equipment"]]]:
            ctx["booking_attempted"].append(key)
            booked[key] = (await call_booking(ctx, key))["id"]
        return {"visitId": booked[visit_key], "deliveryIds": [booked[delivery_key(c)] for c in ctx["equipment"]]}

    async def cancel_booking(ctx):
        await ensure_patient(ctx)
        booked: dict[str, str] = ctx.get("booked", {})
        attempted = ctx.get("booking_attempted") or [visit_key, *[delivery_key(c) for c in ctx["equipment"]]]
        for key in reversed(attempted):
            rid = booked.get(key)
            if rid is None:
                if not replay_allowed(ctx):
                    continue
                rid = (await call_booking(ctx, key))["id"]
            if key == visit_key:
                await portal.cancel_home_visit(req.patientId, rid)
            else:
                await portal.cancel_delivery(req.patientId, rid)

    async def provision_call(ctx):
        p = await ensure_patient(ctx)
        return await telemetry.provision(req.patientId, "MULTI_PARAM_MONITOR", thresholds_for(p["pathology"]), f"{wf_id}:device")

    async def provision(ctx):
        dev = await provision_call(ctx)
        ctx["device_id"] = dev["device_id"]
        return {"deviceId": dev["device_id"], "thresholds": thresholds_for(ctx["patient"]["pathology"])}

    async def decommission(ctx):
        device_id = ctx.get("device_id")
        if device_id is None:
            if not replay_allowed(ctx):
                return
            device_id = (await provision_call(ctx))["device_id"]   # same key: returns the device created before the timeout
        await telemetry.decommission(device_id)

    async def admit(ctx):
        adm = await ward.admit(req.patientId, req.wardId, ctx["device_id"], wf_id)
        ctx["admission_id"] = adm["id"]
        return adm

    async def discharge(ctx):
        admission_id = ctx.get("admission_id")
        if admission_id is None:
            if not replay_allowed(ctx) or "device_id" not in ctx:
                return
            admission_id = (await ward.admit(req.patientId, req.wardId, ctx["device_id"], wf_id))["id"]  # idempotent by workflowId
        await ward.discharge(admission_id)

    return [
        Step("load_patient_profile", "REST", load_profile),
        Step("verify_apci_eligibility", "SOAP", verify_eligibility),
        Step("request_prior_authorization", "SOAP", request_authorization, cancel_authorization),
        Step("book_home_visit_and_equipment", "REST", book, cancel_booking),
        Step("provision_device", "gRPC", provision, decommission),
        Step("admit_to_virtual_bed", "GraphQL", admit, discharge),
    ]


def _restore(ctx: dict, wf_id: str, name: str, detail: dict, equipment_of) -> None:
    """Rebuild what a DONE step put in ctx, from the detail stored with it."""
    if name == "request_prior_authorization":
        ctx["accord"] = detail
    elif name == "book_home_visit_and_equipment":
        prefix = f"{wf_id}:book_home_visit_and_equipment"
        booked = {f"{prefix}:visit": detail["visitId"]}
        booked.update({f"{prefix}:delivery:{c}": d for c, d in zip(equipment_of(), detail["deliveryIds"])})
        ctx["booked"], ctx["booking_attempted"] = booked, list(booked)
    elif name == "provision_device":
        ctx["device_id"] = detail["deviceId"]
    elif name == "admit_to_virtual_bed":
        ctx["admission_id"] = detail["id"]


def _started_at(wf: dict | None) -> datetime | None:
    return datetime.fromisoformat(wf["createdAt"]) if wf and wf.get("createdAt") else None


async def run_admission(deps, wf_id: str, req: AdmissionRequest) -> str:
    started = _started_at(deps.store.get_workflow(wf_id))   # same clock as restart recovery, so replays match
    return await run_saga(deps.store, wf_id, build_admission_steps(deps, wf_id, req, started), {})


async def recover_admissions(deps) -> list[str]:
    """Startup pass: an admission still RUNNING was interrupted by a restart. Undo everything it may have done."""
    recovered = []
    for wf_id in deps.store.running_workflow_ids("AdmissionHAD"):
        try:
            wf = deps.store.get_workflow(wf_id)
            req = AdmissionRequest(**wf["context"])
            steps = {s.name: s for s in build_admission_steps(deps, wf_id, req, _started_at(wf))}
            ctx: dict = {"_maybe_committed": True}
            try:
                await steps["load_patient_profile"].action(ctx)
            except Exception:  # noqa: BLE001 - compensations retry the lookup themselves
                pass
            pairs = []
            for row in wf["steps"]:
                if row["compensated"] or row["name"] not in steps:
                    continue
                if row["status"] == "RUNNING":
                    deps.store.finish_step(row["id"], "FAILED", error="Interrupted: the orchestrator restarted during this step")
                elif row["status"] == "DONE" and row["detail"]:
                    _restore(ctx, wf_id, row["name"], row["detail"], lambda: ctx.get("equipment", []))
                elif row["status"] != "DONE":
                    continue
                pairs.append((steps[row["name"]], row["id"]))
            ok = await compensate(deps.store, wf_id, pairs, ctx)
            deps.store.set_status(wf_id, "COMPENSATED" if ok else "FAILED")
            recovered.append(wf_id)
        except Exception:  # noqa: BLE001 - one broken record must not block the others
            log.exception("admission recovery failed", extra={"workflow_id": wf_id})
            deps.store.set_status(wf_id, "FAILED")
    return recovered
