import pytest

from app.workflows.admission import AdmissionRequest, run_admission, thresholds_for
from tests.conftest import PATIENTS



async def test_eligible_patient_completes_all_six_steps(deps):
    p = PATIENTS["P09"]
    deps.store.create_workflow("wf-ok", "AdmissionHAD", patient_id=p["id"])
    status = await run_admission(deps, "wf-ok", AdmissionRequest(patientId=p["id"], wardId=p["wardId"]))
    assert status == "COMPLETED"
    wf = deps.store.get_workflow("wf-ok")
    assert [(s["name"], s["protocol"]) for s in wf["steps"]] == [
        ("load_patient_profile", "REST"),
        ("verify_apci_eligibility", "SOAP"),
        ("request_prior_authorization", "SOAP"),
        ("book_home_visit_and_equipment", "REST"),
        ("provision_device", "gRPC"),
        ("admit_to_virtual_bed", "GraphQL"),
    ]
    assert ("admitPatient", p["id"], "wf-ok") in deps.ward.calls
    # idempotency keys are derived from the workflow id
    assert ("create_home_visit", p["id"], "wf-ok:book_home_visit_and_equipment:visit") in deps.portal.calls


async def test_expired_rights_are_rejected_without_booking_or_provisioning(deps):
    p = PATIENTS["P11"]
    deps.store.create_workflow("wf-exp", "AdmissionHAD", patient_id=p["id"])
    status = await run_admission(deps, "wf-exp", AdmissionRequest(patientId=p["id"], wardId=p["wardId"]))
    assert status == "REJECTED"
    assert not [c for c in deps.portal.calls if c[0] in ("create_home_visit", "create_delivery")]
    assert not deps.telemetry.calls
    assert not deps.ward.calls


async def test_provisioning_failure_compensates_soap_and_rest(deps):
    p = PATIENTS["P10"]
    deps.telemetry.fail_provision = True
    deps.store.create_workflow("wf-comp", "AdmissionHAD", patient_id=p["id"])
    status = await run_admission(deps, "wf-comp", AdmissionRequest(patientId=p["id"], wardId=p["wardId"]))
    assert status == "COMPENSATED"
    assert any(c[0] == "annulerAccordPrealable" for c in deps.cnam.calls)
    assert any(c[0] == "cancel_home_visit" for c in deps.portal.calls)
    assert any(c[0] == "cancel_delivery" for c in deps.portal.calls)
    assert not deps.ward.calls


def test_thresholds_follow_pathology():
    assert thresholds_for("COPD") == {"spo2_low": 88, "hr_high": 120, "hr_low": 45, "glucose_low_g_l": 0}
    assert thresholds_for("HEART_FAILURE") == {"spo2_low": 92, "hr_high": 110, "hr_low": 45, "glucose_low_g_l": 0}
    assert thresholds_for("DIABETES_T1")["glucose_low_g_l"] == 0.70
    assert thresholds_for("POST_OP")["spo2_low"] == 92
