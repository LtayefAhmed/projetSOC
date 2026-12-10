"""ward-command GraphQL client (service account `system`)."""
import httpx

from app.clients.http_util import UpstreamError, correlation_headers, with_retry
from app.consul import resolve


class GraphQLError(Exception):
    pass


class WardClient:
    def __init__(self, token, timeout: float = 5.0):
        self.token, self.timeout = token, timeout

    async def _gql(self, query: str, variables: dict) -> dict:
        async def call():
            headers = {**await self.token.headers(), **correlation_headers()}
            async with httpx.AsyncClient(timeout=self.timeout) as c:
                r = await c.post(f"http://{resolve('ward-command', 4000)}/graphql", json={"query": query, "variables": variables}, headers=headers)
            if r.status_code >= 500:
                raise UpstreamError("ward-command", r.status_code, r.text)
            body = r.json()
            if body.get("errors"):
                raise GraphQLError("; ".join(f"{e.get('extensions', {}).get('code')}: {e.get('message')}" for e in body["errors"]))
            return body["data"]
        return await with_retry(call)

    async def is_admitted(self, patient_id: str) -> bool:
        d = await self._gql("query($id: ID!) { patient(id: $id) { admission { id status } } }", {"id": patient_id})
        adm = (d.get("patient") or {}).get("admission")
        return bool(adm and adm["status"] == "ACTIVE")

    async def admit(self, patient_id: str, ward_id: str, device_id: str, workflow_id: str) -> dict:
        d = await self._gql(
            "mutation($i: AdmitPatientInput!) { admitPatient(input: $i) { id wardId bedNumber status } }",
            {"i": {"patientId": patient_id, "wardId": ward_id, "deviceId": device_id, "workflowId": workflow_id}})
        return d["admitPatient"]

    async def discharge(self, admission_id: str) -> None:
        await self._gql("mutation($id: ID!) { dischargePatient(admissionId: $id) { id status } }", {"id": admission_id})

    async def upsert_sheet(self, sheet: dict) -> dict:
        d = await self._gql(
            "mutation($i: InterventionSheetInput!) { upsertInterventionSheet(input: $i) { id level coverageStatus } }", {"i": sheet})
        return d["upsertInterventionSheet"]
