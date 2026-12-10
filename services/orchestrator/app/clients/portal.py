"""care-portal REST client (service account `system`)."""
import httpx

from app.clients.http_util import UpstreamError, correlation_headers, with_retry
from app.consul import resolve


class PortalClient:
    def __init__(self, token, timeout: float = 5.0):
        self.token, self.timeout = token, timeout

    async def _req(self, method: str, path: str, json=None, idempotency_key: str | None = None, ok404: bool = False):
        async def call():
            headers = {**await self.token.headers(), **correlation_headers()}
            if idempotency_key:
                headers["Idempotency-Key"] = idempotency_key
            async with httpx.AsyncClient(base_url=f"http://{resolve('care-portal', 8000)}", timeout=self.timeout) as c:
                r = await c.request(method, path, json=json, headers=headers)
            if r.status_code == 404 and ok404:
                return None
            if r.status_code >= 400:
                raise UpstreamError("care-portal", r.status_code, r.text)
            return r.json() if r.content else None
        return await with_retry(call)

    async def get_patient(self, patient_id: str) -> dict:
        return await self._req("GET", f"/api/v1/patients/{patient_id}")

    async def create_home_visit(self, patient_id: str, body: dict, idempotency_key: str) -> dict:
        return await self._req("POST", f"/api/v1/patients/{patient_id}/home-visits", json=body, idempotency_key=idempotency_key)

    async def cancel_home_visit(self, patient_id: str, visit_id: str) -> None:
        await self._req("DELETE", f"/api/v1/patients/{patient_id}/home-visits/{visit_id}", ok404=True)

    async def create_delivery(self, patient_id: str, body: dict, idempotency_key: str) -> dict:
        return await self._req("POST", f"/api/v1/patients/{patient_id}/equipment-deliveries", json=body, idempotency_key=idempotency_key)

    async def cancel_delivery(self, patient_id: str, delivery_id: str) -> None:
        await self._req("DELETE", f"/api/v1/patients/{patient_id}/equipment-deliveries/{delivery_id}", ok404=True)

    async def create_intervention(self, body: dict, idempotency_key: str) -> dict:
        return await self._req("POST", "/api/v1/interventions", json=body, idempotency_key=idempotency_key)
