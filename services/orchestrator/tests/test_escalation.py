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
