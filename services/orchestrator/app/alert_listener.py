"""Consumes telemetry's gRPC SubscribeAlerts stream from the persisted event_seq cursor."""
import asyncio
import logging
from typing import Awaitable, Callable

from app.models import AlertEvent

log = logging.getLogger("orchestrator.alerts")


class AlertListener:
    def __init__(self, telemetry, store, handler: Callable[[AlertEvent], Awaitable[None]],
                 min_backoff_s: float = 1.0, max_backoff_s: float = 10.0, cursor_name: str = "alerts"):
        self.telemetry, self.store, self.handler = telemetry, store, handler
        self.min_backoff_s, self.max_backoff_s, self.cursor_name = min_backoff_s, max_backoff_s, cursor_name

    async def run(self) -> None:
        backoff = self.min_backoff_s
        while True:
            since = self.store.get_cursor(self.cursor_name)
            try:
                async for event in self.telemetry.subscribe_alerts(since):
                    backoff = self.min_backoff_s
                    try:
                        await self.handler(event)
                    except Exception:  # noqa: BLE001 - one bad event must not kill the stream
                        log.exception("alert handler failed", extra={"alert_id": event.alert_id})
                    if event.event_seq > self.store.get_cursor(self.cursor_name):
                        self.store.set_cursor(self.cursor_name, event.event_seq)
                log.warning("alert stream ended, reconnecting")
            except asyncio.CancelledError:
                raise
            except Exception as e:  # noqa: BLE001
                log.warning("alert stream error, reconnecting", extra={"error": str(e), "backoff_s": backoff})
            await asyncio.sleep(backoff)
            backoff = min(backoff * 2, self.max_backoff_s)
