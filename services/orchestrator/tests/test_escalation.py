import asyncio
import time

import pytest

from app.workflows.escalation import EscalationEngine, initial_level, max_level
from tests.conftest import alert



def test_initial_and_max_levels():
    assert initial_level(alert(1, "NEWS2_HIGH")) == 3
    assert initial_level(alert(1, "FALL", movement_after=False)) == 3
    assert initial_level(alert(1, "FALL", movement_after=True)) == 1
    assert initial_level(alert(1, "NEWS2_MEDIUM")) == 2
    assert initial_level(alert(1, "SINGLE_PARAMETER_RED")) == 1
    assert initial_level(alert(1, "DEVICE_SILENT")) == 1
    assert max_level(alert(1, "DEVICE_SILENT")) == 2
    assert max_level(alert(1, "HYPOGLYCEMIA")) == 3


async def test_news2_high_dispatches_ambulance_even_when_cnam_is_slow(deps):
    deps.cnam.transport_delay_s = 5
    engine = EscalationEngine(deps, timeout_s=0.1, soap_timeout_s=0.2)
    started = time.monotonic()
    await engine.handle_alert(alert(10, "NEWS2_HIGH", news2=8))
    assert time.monotonic() - started < 2
    assert ("create_intervention", "AMBULANCE", "10:L3:ambulance") in deps.portal.calls
    assert deps.ward.sheets["10"]["coverageStatus"] == "PENDING_VERIFICATION"
    assert deps.ward.sheets["10"]["level"] == 3


async def test_unacknowledged_level1_alert_escalates_to_2_then_3(deps):
    engine = EscalationEngine(deps, timeout_s=0.05, soap_timeout_s=1)
    await engine.handle_alert(alert(11, "SINGLE_PARAMETER_RED", news2=3))
    assert deps.ward.sheets["11"]["level"] == 1
    await asyncio.sleep(0.06)
    await engine.tick()
    assert deps.ward.sheets["11"]["level"] == 2
    assert ("create_intervention", "URGENT_HOME_VISIT", "11:L2:intervention") in deps.portal.calls
    await asyncio.sleep(0.06)
    await engine.tick()
    assert deps.ward.sheets["11"]["level"] == 3
    assert deps.ward.sheets["11"]["coverageStatus"] == "ACCORDED"
    assert deps.store.get_escalation(11)["status"] == "DONE"


async def test_acknowledgement_stops_escalation(deps):
    engine = EscalationEngine(deps, timeout_s=0.05, soap_timeout_s=1)
    await engine.handle_alert(alert(12, "SINGLE_PARAMETER_RED", seq=1))
    await engine.handle_alert(alert(12, "SINGLE_PARAMETER_RED", status="ACKNOWLEDGED", seq=2))
    await asyncio.sleep(0.06)
    await engine.tick()
    assert deps.ward.sheets["12"]["level"] == 1
    assert deps.store.get_escalation(12)["status"] == "STOPPED"
    # acknowledging again is harmless
    await engine.handle_alert(alert(12, "SINGLE_PARAMETER_RED", status="ACKNOWLEDGED", seq=3))
    assert deps.store.get_escalation(12)["status"] == "STOPPED"


async def test_device_silent_never_reaches_level_3(deps):
    engine = EscalationEngine(deps, timeout_s=0.02, soap_timeout_s=1)
    await engine.handle_alert(alert(13, "DEVICE_SILENT", news2=None))
    for _ in range(4):
        await asyncio.sleep(0.03)
        await engine.tick()
    assert deps.ward.sheets["13"]["level"] == 2
    assert ("create_intervention", "TELECONSULT", "13:L2:intervention") in deps.portal.calls
    assert not [c for c in deps.portal.calls if c[0] == "create_intervention" and c[1] == "AMBULANCE"]


async def test_cnam_refusal_or_outage_never_blocks_ambulance(deps):
    deps.cnam.fail_transport = True
    engine = EscalationEngine(deps, timeout_s=1, soap_timeout_s=1)
    await engine.handle_alert(alert(14, "FALL", movement_after=False))
    assert ("create_intervention", "AMBULANCE", "14:L3:ambulance") in deps.portal.calls
    assert deps.ward.sheets["14"]["coverageStatus"] == "PENDING_VERIFICATION"


async def test_repeat_alert_for_same_patient_is_absorbed_not_redispatched(deps):
    engine = EscalationEngine(deps, timeout_s=10, soap_timeout_s=0.5)
    await engine.handle_alert(alert(20, "NEWS2_HIGH", news2=8))
    await engine.handle_alert(alert(21, "NEWS2_HIGH", news2=9))  # telemetry re-raises after its 60 s dedup window
    ambulances = [c for c in deps.portal.calls if c[0] == "create_intervention" and c[1] == "AMBULANCE"]
    assert len(ambulances) == 1
    escalations = deps.store.list_workflows(type_="DeteriorationEscalation")
    assert len(escalations) == 1
    assert any(s["name"] == "absorb_repeat_alert" for s in escalations[0]["steps"])


async def test_higher_severity_alert_is_not_absorbed(deps):
    engine = EscalationEngine(deps, timeout_s=10, soap_timeout_s=0.5)
    await engine.handle_alert(alert(30, "SINGLE_PARAMETER_RED", news2=3))
    await engine.handle_alert(alert(31, "NEWS2_HIGH", news2=8))
    assert ("create_intervention", "AMBULANCE", "31:L3:ambulance") in deps.portal.calls


async def test_acknowledging_an_absorbed_alert_stops_the_covering_escalation(deps):
    engine = EscalationEngine(deps, timeout_s=10, soap_timeout_s=0.5)
    await engine.handle_alert(alert(40, "NEWS2_MEDIUM", news2=5))
    await engine.handle_alert(alert(41, "NEWS2_MEDIUM", news2=6))
    await engine.handle_alert(alert(41, "NEWS2_MEDIUM", status="ACKNOWLEDGED", seq=99))
    assert deps.store.get_escalation(40)["status"] == "STOPPED"


async def test_more_severe_alert_supersedes_running_escalation_so_only_one_ambulance(deps):
    engine = EscalationEngine(deps, timeout_s=0.05, soap_timeout_s=0.5)
    await engine.handle_alert(alert(50, "NEWS2_MEDIUM", news2=6))   # L2, timer running
    await engine.handle_alert(alert(51, "NEWS2_HIGH", news2=9))     # more severe: new escalation, L3 ambulance
    await asyncio.sleep(0.06)
    await engine.tick()                                             # the L2 timer must not climb to a second ambulance
    ambulances = [c for c in deps.portal.calls if c[0] == "create_intervention" and c[1] == "AMBULANCE"]
    assert len(ambulances) == 1
    assert deps.store.get_escalation(50)["status"] == "SUPERSEDED"


def _ambulances(deps):
    return [c for c in deps.portal.calls if c[0] == "create_intervention" and c[1] == "AMBULANCE"]


async def test_a_different_alert_after_an_acknowledgement_gets_its_own_escalation(deps):
    engine = EscalationEngine(deps, timeout_s=10, soap_timeout_s=0.5)
    await engine.handle_alert(alert(60, "SINGLE_PARAMETER_RED", news2=3, patient="P04", seq=1))
    await engine.handle_alert(alert(60, "SINGLE_PARAMETER_RED", status="ACKNOWLEDGED", patient="P04", seq=2))
    await engine.handle_alert(alert(61, "HYPOGLYCEMIA", news2=None, patient="P04", seq=3))
    esc = deps.store.get_escalation(61)
    assert esc["status"] == "RUNNING"
    assert deps.ward.sheets["61"]["level"] == 1


async def test_custom_threshold_with_news2_high_is_one_deterioration_so_one_ambulance(deps):
    # Seen live: sepsis on a heart-failure patient breaches hr_high (110) and NEWS2 HIGH in the same second.
    engine = EscalationEngine(deps, timeout_s=0.05, soap_timeout_s=0.5)
    await engine.handle_alert(alert(70, "NEWS2_HIGH", news2=8))          # L3: ambulance
    await engine.handle_alert(alert(71, "CUSTOM_THRESHOLD", news2=8))    # same deterioration: absorbed
    for _ in range(3):
        await asyncio.sleep(0.06)
        await engine.tick()
    assert len(_ambulances(deps)) == 1
    assert deps.store.get_escalation(71)["status"] == "ABSORBED"
    assert [c for c in deps.portal.calls if c[1] == "URGENT_HOME_VISIT"] == []


async def test_custom_glucose_threshold_and_hypoglycemia_climb_one_ladder_so_one_ambulance(deps):
    # Seen live on P04: glucose crosses the patient's 0.70 g/L threshold, then the hypoglycaemia limit 4 s later.
    engine = EscalationEngine(deps, timeout_s=0.05, soap_timeout_s=0.5)
    await engine.handle_alert(alert(74, "CUSTOM_THRESHOLD", news2=1, patient="P04"))
    await engine.handle_alert(alert(75, "HYPOGLYCEMIA", news2=1, patient="P04"))
    for _ in range(3):
        await asyncio.sleep(0.06)
        await engine.tick()
    assert len(_ambulances(deps)) == 1
    assert deps.store.get_escalation(75)["status"] == "ABSORBED"


async def test_news2_high_supersedes_a_custom_threshold_ladder_so_one_ambulance(deps):
    engine = EscalationEngine(deps, timeout_s=0.05, soap_timeout_s=0.5)
    await engine.handle_alert(alert(72, "CUSTOM_THRESHOLD", news2=4))    # L1, timer running
    await engine.handle_alert(alert(73, "NEWS2_HIGH", news2=8))          # worse: takes over at L3
    for _ in range(3):
        await asyncio.sleep(0.06)
        await engine.tick()
    assert len(_ambulances(deps)) == 1
    assert deps.store.get_escalation(72)["status"] == "SUPERSEDED"


async def test_an_unrelated_alert_does_not_supersede_a_running_ladder(deps):
    engine = EscalationEngine(deps, timeout_s=10, soap_timeout_s=0.5)
    await engine.handle_alert(alert(62, "NEWS2_MEDIUM", news2=6))
    await engine.handle_alert(alert(63, "FALL", movement_after=True))
    assert deps.store.get_escalation(62)["status"] == "RUNNING"
    assert deps.store.get_escalation(63)["status"] == "RUNNING"


async def test_ambulance_dispatch_is_retried_until_it_succeeds(deps):
    deps.portal.fail_interventions["AMBULANCE"] = 5          # ~ care-portal down for a few seconds
    engine = EscalationEngine(deps, timeout_s=10, soap_timeout_s=0.5, retry_s=0.01)
    await engine.handle_alert(alert(70, "NEWS2_HIGH", news2=9))
    assert deps.store.get_escalation(70)["status"] == "RETRYING"
    assert "AMBULANCE_REQUEST_FAILED" in deps.ward.sheets["70"]["actions"]
    for _ in range(10):
        await asyncio.sleep(0.02)
        await engine.tick()
    assert deps.store.get_escalation(70)["status"] == "DONE"
    assert "DISPATCH_AMBULANCE" in deps.ward.sheets["70"]["actions"]
    assert all(c[2] == "70:L3:ambulance" for c in _ambulances(deps))   # same key: at most one ambulance


async def test_acknowledgement_does_not_cancel_a_pending_ambulance(deps):
    deps.portal.fail_interventions["AMBULANCE"] = 1
    engine = EscalationEngine(deps, timeout_s=10, soap_timeout_s=0.5, retry_s=0.01)
    await engine.handle_alert(alert(71, "NEWS2_HIGH", news2=9, seq=1))
    await engine.handle_alert(alert(71, "NEWS2_HIGH", status="ACKNOWLEDGED", seq=2))
    await asyncio.sleep(0.02)
    await engine.tick()
    assert deps.store.get_escalation(71)["status"] == "DONE"
    assert len(_ambulances(deps)) == 2   # one failed attempt, one that went through


async def test_replayed_alert_that_was_already_acknowledged_dispatches_nothing(deps):
    engine = EscalationEngine(deps, timeout_s=10, soap_timeout_s=0.5, replay_grace_s=0.05)
    old = time.time() - 20 * 60
    await engine.handle_alert(alert(80, "NEWS2_HIGH", news2=9, seq=1, raised_at=old))
    await engine.handle_alert(alert(80, "NEWS2_HIGH", status="ACKNOWLEDGED", seq=2, raised_at=old))
    await asyncio.sleep(0.06)
    await engine.tick()
    assert not _ambulances(deps)
    assert deps.store.get_escalation(80)["status"] == "STOPPED"


async def test_replayed_alert_still_open_escalates_after_the_grace_period(deps):
    engine = EscalationEngine(deps, timeout_s=10, soap_timeout_s=0.5, replay_grace_s=0.02)
    await engine.handle_alert(alert(81, "NEWS2_HIGH", news2=9, raised_at=time.time() - 20 * 60))
    assert not _ambulances(deps)
    await asyncio.sleep(0.03)
    await engine.tick()
    assert ("create_intervention", "AMBULANCE", "81:L3:ambulance") in deps.portal.calls
    assert deps.store.get_escalation(81)["status"] == "DONE"
