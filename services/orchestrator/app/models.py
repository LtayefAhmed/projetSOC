from dataclasses import dataclass


@dataclass(frozen=True)
class AlertEvent:
    """One event of telemetry's SubscribeAlerts stream (proto Alert, flattened)."""

    alert_id: int
    patient_id: str
    device_id: str
    type: str
    status: str  # OPEN | ACKNOWLEDGED | RESOLVED
    news2_total: int | None
    detail: str
    fall_movement_after: bool
    acknowledged_by: str
    event_seq: int
    raised_at: float | None = None  # epoch seconds; used to spot events replayed long after the fact
