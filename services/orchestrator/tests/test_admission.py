import pytest

import asyncio

from app.workflows.admission import AdmissionRequest, recover_admissions, run_admission, thresholds_for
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


async def test_provision_timeout_after_commit_still_decommissions_the_device(deps):
    p = PATIENTS["P09"]
    deps.telemetry.provision_commits_then_fails = True
    deps.store.create_workflow("wf-pt", "AdmissionHAD", patient_id=p["id"])
    status = await run_admission(deps, "wf-pt", AdmissionRequest(patientId=p["id"], wardId=p["wardId"]))
    assert status == "COMPENSATED"
    # the device id is recovered by replaying ProvisionDevice with the same idempotency key
    assert ("DecommissionDevice", f"dev-{p['id'][-4:]}") in deps.telemetry.calls
    assert not deps.ward.calls


async def test_admit_timeout_after_commit_discharges_the_bed(deps):
    p = PATIENTS["P09"]
    deps.ward.admit_commits_then_fails = True
    deps.store.create_workflow("wf-at", "AdmissionHAD", patient_id=p["id"])
    status = await run_admission(deps, "wf-at", AdmissionRequest(patientId=p["id"], wardId=p["wardId"]))
    assert status == "COMPENSATED"
    assert ("dischargePatient", "adm-wf-at") in deps.ward.calls
    assert any(c[0] == "DecommissionDevice" for c in deps.telemetry.calls)


async def test_partial_booking_cancels_what_was_created(deps):
    p = PATIENTS["P09"]
    deps.portal.fail_delivery_after = 1
    deps.store.create_workflow("wf-pb", "AdmissionHAD", patient_id=p["id"])
    status = await run_admission(deps, "wf-pb", AdmissionRequest(patientId=p["id"], wardId=p["wardId"]))
    assert status == "COMPENSATED"
    assert any(c[0] == "cancel_home_visit" for c in deps.portal.calls)
    assert any(c[0] == "cancel_delivery" for c in deps.portal.calls)


async def test_admission_interrupted_by_restart_is_compensated_at_startup(deps):
    p = PATIENTS["P09"]
    deps.ward.admit_hangs = asyncio.Event()
    deps.store.create_workflow("wf-rs", "AdmissionHAD", patient_id=p["id"],
                               context=AdmissionRequest(patientId=p["id"], wardId=p["wardId"]).model_dump())
    task = asyncio.create_task(run_admission(deps, "wf-rs", AdmissionRequest(patientId=p["id"], wardId=p["wardId"])))
    for _ in range(50):
        await asyncio.sleep(0.01)
        if any(c[0] == "admitPatient" for c in deps.ward.calls):
            break
    task.cancel()                      # orchestrator shutdown mid-step
    try:
        await task
    except asyncio.CancelledError:
        pass
    assert deps.store.get_workflow("wf-rs")["status"] == "RUNNING"
    deps.ward.admit_hangs = None

    recovered = await recover_admissions(deps)   # next startup
    assert recovered == ["wf-rs"]
    wf = deps.store.get_workflow("wf-rs")
    assert wf["status"] == "COMPENSATED"
    assert not deps.store.running_admission(p["id"])   # a new admission is possible again
    assert any(c[0] == "annulerAccordPrealable" for c in deps.cnam.calls)
    assert any(c[0] == "DecommissionDevice" for c in deps.telemetry.calls)
    assert ("dischargePatient", "adm-wf-rs") in deps.ward.calls
    assert any(c[0] == "cancel_home_visit" for c in deps.portal.calls)
