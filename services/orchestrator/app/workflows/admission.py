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

from app.saga import BusinessRejection, Step, run_saga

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


def build_admission_steps(deps, wf_id: str, req: AdmissionRequest) -> list[Step]:
    cnam, portal, ward, telemetry = deps.cnam, deps.portal, deps.ward, deps.telemetry

    async def load_profile(ctx):
        p = await portal.get_patient(req.patientId)
        ctx["patient"] = p
        ctx["equipment"] = req.equipment or DEFAULT_EQUIPMENT.get(p["pathology"], ["PULSE_OX"])
        return {"code": p["code"], "pathology": p["pathology"], "codeAPCI": p.get("codeAPCI")}

    async def verify_eligibility(ctx):
        p = ctx["patient"]
        return await cnam.verifier_eligibilite(p["matriculeAssure"], p.get("codeAPCI"))

    async def request_authorization(ctx):
        p = ctx["patient"]
        res = await cnam.demander_accord(
            p["matriculeAssure"], "HAD", p.get("codeAPCI"), req.durationDays, acts_for(req.durationDays),
            [{"code": e, "joursLocation": req.durationDays} for e in ctx["equipment"]], f"{wf_id}:accord")
        ctx["accord"] = res
        if res["statut"] == "REFUSE":
            raise BusinessRejection(res.get("motifRefus") or "REFUSE")
        return res

    async def cancel_authorization(ctx):
        await cnam.annuler_accord(ctx["accord"]["numeroAccord"], f"Admission {wf_id} annulée (compensation)")

    async def book(ctx):
        step = "book_home_visit_and_equipment"
        tomorrow = (datetime.now(timezone.utc) + timedelta(days=1)).replace(hour=9, minute=0, second=0, microsecond=0)
        visit = await portal.create_home_visit(req.patientId, {
            "type": "NURSE", "scheduledAt": tomorrow.isoformat(), "notes": f"HAD admission {wf_id} — first nurse visit"},
            f"{wf_id}:{step}:visit")
        ctx["visit_id"] = visit["id"]
        ctx["delivery_ids"] = []
        for code in ctx["equipment"]:
            d = await portal.create_delivery(req.patientId, {"equipmentCode": code, "scheduledAt": datetime.now(timezone.utc).isoformat()},
                                             f"{wf_id}:{step}:delivery:{code}")
            ctx["delivery_ids"].append(d["id"])
        return {"visitId": visit["id"], "deliveryIds": ctx["delivery_ids"]}

    async def cancel_booking(ctx):
        for d in ctx.get("delivery_ids", []):
            await portal.cancel_delivery(req.patientId, d)
        if ctx.get("visit_id"):
            await portal.cancel_home_visit(req.patientId, ctx["visit_id"])

    async def provision(ctx):
        th = thresholds_for(ctx["patient"]["pathology"])
        dev = await telemetry.provision(req.patientId, "MULTI_PARAM_MONITOR", th, f"{wf_id}:device")
        ctx["device_id"] = dev["device_id"]
        return {"deviceId": dev["device_id"], "thresholds": th}

    async def decommission(ctx):
        await telemetry.decommission(ctx["device_id"])

    async def admit(ctx):
        adm = await ward.admit(req.patientId, req.wardId, ctx["device_id"], wf_id)
        ctx["admission_id"] = adm["id"]
        return adm

    async def discharge(ctx):
        await ward.discharge(ctx["admission_id"])

    return [
        Step("load_patient_profile", "REST", load_profile),
        Step("verify_apci_eligibility", "SOAP", verify_eligibility),
        Step("request_prior_authorization", "SOAP", request_authorization, cancel_authorization),
        Step("book_home_visit_and_equipment", "REST", book, cancel_booking),
        Step("provision_device", "gRPC", provision, decommission),
        Step("admit_to_virtual_bed", "GraphQL", admit, discharge),
    ]


async def run_admission(deps, wf_id: str, req: AdmissionRequest) -> str:
    return await run_saga(deps.store, wf_id, build_admission_steps(deps, wf_id, req), {})
