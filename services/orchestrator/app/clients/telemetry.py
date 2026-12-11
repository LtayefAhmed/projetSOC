"""telemetry gRPC client (grpc.aio). Stubs are generated from /contracts/proto at image build into app/gen."""
import os
import sys
from typing import AsyncIterator

import grpc

from app.consul import resolve
from app.logging_setup import request_id_var
from app.models import AlertEvent

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(__file__)), "gen"))
from telemetry.v1 import telemetry_pb2 as pb  # noqa: E402
from telemetry.v1 import telemetry_pb2_grpc as pb_grpc  # noqa: E402

UNARY_DEADLINE_S = 3.0


def _md() -> list[tuple[str, str]]:
    rid = request_id_var.get()
    return [("x-request-id", rid)] if rid else []


def to_event(a) -> AlertEvent:
    return AlertEvent(
        alert_id=int(a.alert_id), patient_id=a.patient_id, device_id=a.device_id, type=pb.AlertType.Name(a.type),
        status=pb.AlertStatus.Name(a.status), news2_total=a.news2.total if a.HasField("news2") else None, detail=a.detail,
        fall_movement_after=a.fall_movement_after, acknowledged_by=a.acknowledged_by, event_seq=int(a.event_seq),
        raised_at=a.raised_at.ToSeconds() + a.raised_at.nanos / 1e9 if a.HasField("raised_at") else None)


class TelemetryClient:
    def __init__(self):
        self._channel: grpc.aio.Channel | None = None
        self._target: str | None = None

    def _stub(self) -> pb_grpc.TelemetryServiceStub:
        target = resolve("telemetry", 50051)
        if self._channel is None or target != self._target:
            self._channel = grpc.aio.insecure_channel(target)
            self._target = target
        return pb_grpc.TelemetryServiceStub(self._channel)

    async def provision(self, patient_id: str, device_type: str, thresholds: dict, idempotency_key: str) -> dict:
        d = await self._stub().ProvisionDevice(pb.ProvisionDeviceRequest(
            patient_id=patient_id, device_type=device_type, thresholds=pb.Thresholds(**thresholds), idempotency_key=idempotency_key),
            timeout=UNARY_DEADLINE_S, metadata=_md())
        return {"device_id": d.device_id, "device_token": d.device_token}

    async def decommission(self, device_id: str) -> None:
        await self._stub().DecommissionDevice(pb.DecommissionDeviceRequest(device_id=device_id), timeout=UNARY_DEADLINE_S, metadata=_md())

    async def latest_vitals(self, patient_id: str) -> dict:
        v = await self._stub().GetLatestVitals(pb.GetLatestVitalsRequest(patient_id=patient_id), timeout=UNARY_DEADLINE_S, metadata=_md())
        s = v.sample
        return {"heartRate": s.heart_rate, "respRate": s.resp_rate, "spo2": s.spo2, "systolicBp": s.systolic_bp,
                "temperature": s.temperature, "news2Total": v.news2.total, "risk": pb.RiskLevel.Name(v.news2.risk)}

    async def subscribe_alerts(self, since_event_seq: int) -> AsyncIterator[AlertEvent]:
        stream = self._stub().SubscribeAlerts(pb.SubscribeAlertsRequest(since_event_seq=since_event_seq))
        async for a in stream:
            yield to_event(a)
