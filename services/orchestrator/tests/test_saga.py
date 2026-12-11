import pytest

from app.saga import BusinessRejection, Step, run_saga



def make_steps(log, fail_at=None, reject_at=None, failing_compensation=None):
    steps = []
    for i in range(1, 5):
        async def action(ctx, i=i):
            if i == reject_at:
                raise BusinessRejection("REFUSE")
            if i == fail_at:
                raise ConnectionError("boom")
            log.append(f"do{i}")
            return {"step": i}

        async def compensate(ctx, i=i):
            if i == failing_compensation:
                raise ConnectionError("cannot undo")
            log.append(f"undo{i}")

        steps.append(Step(name=f"step{i}", protocol="REST", action=action, compensate=compensate))
    return steps


async def test_happy_path_completes_with_steps_done_in_order(store):
    log = []
    store.create_workflow("wf1", "AdmissionHAD", patient_id="p1")
    status = await run_saga(store, "wf1", make_steps(log), {})
    assert status == "COMPLETED"
    assert log == ["do1", "do2", "do3", "do4"]
    wf = store.get_workflow("wf1")
    assert wf["status"] == "COMPLETED"
    assert [s["status"] for s in wf["steps"]] == ["DONE"] * 4
    assert [s["name"] for s in wf["steps"]] == ["step1", "step2", "step3", "step4"]


async def test_technical_failure_compensates_in_reverse_order(store):
    log = []
    store.create_workflow("wf2", "AdmissionHAD", patient_id="p1")
    status = await run_saga(store, "wf2", make_steps(log, fail_at=4), {})
    assert status == "COMPENSATED"
    assert log == ["do1", "do2", "do3", "undo4", "undo3", "undo2", "undo1"]
    steps = store.get_workflow("wf2")["steps"]
    assert steps[3]["status"] == "FAILED" and "boom" in steps[3]["error"]
    assert all(s["compensated"] for s in steps[:3])


async def test_business_rejection_ends_rejected_and_compensates_previous_steps(store):
    log = []
    store.create_workflow("wf3", "AdmissionHAD", patient_id="p1")
    status = await run_saga(store, "wf3", make_steps(log, reject_at=3), {})
    assert status == "REJECTED"
    assert log == ["do1", "do2", "undo2", "undo1"]
    assert store.get_workflow("wf3")["status"] == "REJECTED"


async def test_failing_compensation_marks_workflow_failed(store):
    log = []
    store.create_workflow("wf4", "AdmissionHAD", patient_id="p1")
    status = await run_saga(store, "wf4", make_steps(log, fail_at=3, failing_compensation=2), {})
    assert status == "FAILED"
    assert "undo1" in log  # keeps compensating the rest


async def test_failed_step_is_itself_compensated_because_it_may_have_committed(store):
    log = []
    store.create_workflow("wf5", "AdmissionHAD", patient_id="p1")
    status = await run_saga(store, "wf5", make_steps(log, fail_at=2), {})
    assert status == "COMPENSATED"
    assert log == ["do1", "undo2", "undo1"]
    steps = store.get_workflow("wf5")["steps"]
    assert steps[1]["status"] == "FAILED" and steps[1]["compensated"]


async def test_rejected_step_is_not_compensated(store):
    log = []
    store.create_workflow("wf6", "AdmissionHAD", patient_id="p1")
    await run_saga(store, "wf6", make_steps(log, reject_at=2), {})
    assert "undo2" not in log
