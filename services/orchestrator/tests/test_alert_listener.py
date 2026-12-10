import asyncio

import pytest

from app.alert_listener import AlertListener
from app.workflows.escalation import EscalationEngine
from tests.conftest import alert



async def test_reconnects_from_cursor_and_does_not_double_handle_replayed_alerts(deps):
    t = deps.telemetry
    t.streams = [
        [alert(1, "SINGLE_PARAMETER_RED", seq=1), alert(2, "SINGLE_PARAMETER_RED", seq=2, patient="P02"), ConnectionError("stream dropped")],
        [alert(2, "SINGLE_PARAMETER_RED", seq=2, patient="P02"), alert(3, "NEWS2_MEDIUM", seq=3)],
    ]
    engine = EscalationEngine(deps, timeout_s=60, soap_timeout_s=1)
    listener = AlertListener(deps.telemetry, deps.store, engine.handle_alert, min_backoff_s=0.01, max_backoff_s=0.05)
    task = asyncio.create_task(listener.run())
    for _ in range(100):
        await asyncio.sleep(0.01)
        if deps.store.get_cursor("alerts") >= 3:
            break
    task.cancel()
    assert t.subscribe_args[:2] == [0, 2]
    assert deps.store.get_cursor("alerts") == 3
    escalation_workflows = deps.store.list_workflows(type_="DeteriorationEscalation")
    assert sorted(w["alertId"] for w in escalation_workflows) == [1, 2, 3]
    assert len([c for c in deps.ward.calls if c[0] == "upsertInterventionSheet" and c[1] == "2"]) == 1
