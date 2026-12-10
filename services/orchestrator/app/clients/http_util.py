import asyncio

import httpx

from app.logging_setup import request_id_var


class UpstreamError(Exception):
    def __init__(self, service: str, status: int, body: str):
        super().__init__(f"{service} -> HTTP {status}: {body[:300]}")
        self.status = status


async def with_retry(fn, attempts: int = 3, base_delay: float = 0.2):
    """Retry transport errors and 5xx (callers only use this for idempotent requests or requests with Idempotency-Key)."""
    for i in range(attempts):
        try:
            return await fn()
        except (httpx.TransportError, UpstreamError) as e:
            retriable = isinstance(e, httpx.TransportError) or (isinstance(e, UpstreamError) and e.status >= 500)
            if not retriable or i == attempts - 1:
                raise
            await asyncio.sleep(base_delay * (2 ** i))


def correlation_headers() -> dict[str, str]:
    rid = request_id_var.get()
    return {"X-Request-ID": rid} if rid else {}
