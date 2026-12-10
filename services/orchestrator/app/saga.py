"""Minimal persisted saga engine: run steps in order, compensate completed steps in reverse on failure."""
import logging
from dataclasses import dataclass
from typing import Any, Awaitable, Callable, Literal

log = logging.getLogger("orchestrator.saga")

Protocol = Literal["SOAP", "REST", "GraphQL", "gRPC"]
SagaStatus = Literal["COMPLETED", "REJECTED", "COMPENSATED", "FAILED"]


class BusinessRejection(Exception):
    """A business outcome that ends the workflow as REJECTED (e.g. insurer refused)."""

    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


@dataclass
class Step:
    name: str
    protocol: Protocol
    action: Callable[[dict], Awaitable[Any]]
    compensate: Callable[[dict], Awaitable[None]] | None = None


async def run_saga(store, workflow_id: str, steps: list[Step], ctx: dict) -> SagaStatus:
    done: list[tuple[Step, int]] = []
    failure: Exception | None = None
    for step in steps:
        step_id = store.start_step(workflow_id, step.name, step.protocol)
        try:
            result = await step.action(ctx)
            ctx[step.name] = result
            store.finish_step(step_id, "DONE", detail=result)
            done.append((step, step_id))
        except Exception as e:  # noqa: BLE001 - every failure must lead to compensation
            failure = e
            status = "REJECTED" if isinstance(e, BusinessRejection) else "FAILED"
            store.finish_step(step_id, status, error=f"{type(e).__name__}: {e}")
            log.warning("saga step failed", extra={"workflow_id": workflow_id, "step": step.name, "error": str(e)})
            break

    if failure is None:
        store.set_status(workflow_id, "COMPLETED")
        return "COMPLETED"

    compensation_failed = False
    for step, step_id in reversed(done):
        if step.compensate is None:
            continue
        try:
            await step.compensate(ctx)
            store.mark_compensated(step_id)
        except Exception as e:  # noqa: BLE001
            compensation_failed = True
            log.error("compensation failed", extra={"workflow_id": workflow_id, "step": step.name, "error": str(e)})

    if compensation_failed:
        final: SagaStatus = "FAILED"
    elif isinstance(failure, BusinessRejection):
        final = "REJECTED"
    else:
        final = "COMPENSATED"
    store.set_status(workflow_id, final)
    return final
