"""Minimal persisted saga engine: run steps in order, compensate in reverse on failure.

The failing step is compensated too: a timeout says nothing about whether the remote side committed.
Compensations read `ctx["_maybe_committed"]` to decide whether to replay an in-flight call (same
idempotency key) to learn the id they must undo.
"""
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


def maybe_committed(exc: BaseException) -> bool:
    """False only when the request certainly never reached the other service (connection refused/unreachable)."""
    if isinstance(exc, (BusinessRejection, ConnectionError)):
        return False
    if type(exc).__name__ in ("ConnectError", "ConnectTimeout"):   # httpx: no connection was made
        return False
    code = getattr(exc, "code", None)
    if callable(code):                                             # grpc.aio.AioRpcError
        try:
            return getattr(code(), "name", "") != "UNAVAILABLE"
        except Exception:  # noqa: BLE001
            return True
    return True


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
            if not isinstance(e, BusinessRejection):
                done.append((step, step_id))   # it may have committed part or all of its work
            break

    if failure is None:
        store.set_status(workflow_id, "COMPLETED")
        return "COMPLETED"

    ctx["_maybe_committed"] = maybe_committed(failure)
    compensation_failed = not await compensate(store, workflow_id, done, ctx)

    if compensation_failed:
        final: SagaStatus = "FAILED"
    elif isinstance(failure, BusinessRejection):
        final = "REJECTED"
    else:
        final = "COMPENSATED"
    store.set_status(workflow_id, final)
    return final


async def compensate(store, workflow_id: str, pairs: list[tuple[Step, int]], ctx: dict) -> bool:
    """Undo `pairs` in reverse order; keep going past failures. True when every compensation succeeded."""
    ok = True
    for step, step_id in reversed(pairs):
        if step.compensate is None:
            continue
        try:
            await step.compensate(ctx)
            store.mark_compensated(step_id)
        except Exception as e:  # noqa: BLE001
            ok = False
            log.error("compensation failed", extra={"workflow_id": workflow_id, "step": step.name, "error": str(e)})
    return ok
