"""Consul self-registration (background, never blocks) and healthy-instance resolution with Docker DNS fallback."""
import logging
import os
import socket
import threading
import time

import httpx

log = logging.getLogger("orchestrator.consul")
CONSUL = os.environ.get("CONSUL_HTTP_ADDR", "http://consul:8500")
_cache: dict[str, tuple[float, str]] = {}


def register_in_background(name: str, port: int, check_path: str = "/health", tag: str = "protocol=rest") -> str:
    hostname = socket.gethostname()
    try:
        host = socket.gethostbyname(hostname)  # IP, so Consul DNS answers A/SRV without a CNAME to Docker DNS (Kong)
    except OSError:
        host = hostname
    service_id = f"{name}-{hostname}"
    body = {
        "Name": name, "ID": service_id, "Address": host, "Port": port, "Tags": [tag],
        "Check": {"HTTP": f"http://{host}:{port}{check_path}", "Interval": "5s", "Timeout": "2s", "DeregisterCriticalServiceAfter": "1m"},
    }

    def loop():
        while True:
            try:
                httpx.put(f"{CONSUL}/v1/agent/service/register", json=body, timeout=2).raise_for_status()
                log.info("registered in consul", extra={"service_id": service_id})
                return
            except Exception as e:  # noqa: BLE001
                log.warning("consul registration failed, retrying in 5s", extra={"error": str(e)})
                time.sleep(5)

    threading.Thread(target=loop, daemon=True).start()
    return service_id


def deregister(service_id: str) -> None:
    try:
        httpx.put(f"{CONSUL}/v1/agent/service/deregister/{service_id}", timeout=1)
    except Exception:  # noqa: BLE001
        pass


def resolve(name: str, default_port: int) -> str:
    """Healthy instance 'host:port' (10 s cache); falls back to '<name>:<default_port>' when Consul is unreachable."""
    hit = _cache.get(name)
    if hit and time.time() - hit[0] < 10:
        return hit[1]
    try:
        r = httpx.get(f"{CONSUL}/v1/health/service/{name}", params={"passing": "true"}, timeout=1)
        entries = r.json()
        if entries:
            svc = entries[0]["Service"]
            value = f"{svc['Address']}:{svc['Port']}"
            _cache[name] = (time.time(), value)
            return value
    except Exception:  # noqa: BLE001
        pass
    return f"{name}:{default_port}"


async def services_health(expected: list[str]) -> list[dict]:
    """Aggregated health per service from Consul checks."""
    out: dict[str, dict] = {n: {"service": n, "status": "DOWN", "protocol": None, "instances": 0} for n in expected}
    try:
        async with httpx.AsyncClient(timeout=2) as c:
            services = (await c.get(f"{CONSUL}/v1/agent/services")).json()
            checks = (await c.get(f"{CONSUL}/v1/health/state/any")).json()
    except Exception:  # noqa: BLE001
        return [dict(v, status="UNKNOWN") for v in out.values()]
    status_by_id = {c["ServiceID"]: c["Status"] for c in checks if c.get("ServiceID")}
    for sid, svc in services.items():
        name = svc["Service"]
        entry = out.setdefault(name, {"service": name, "status": "DOWN", "protocol": None, "instances": 0})
        entry["instances"] += 1
        tag = next((t for t in svc.get("Tags", []) if t.startswith("protocol=")), None)
        entry["protocol"] = tag.split("=", 1)[1] if tag else entry["protocol"]
        if status_by_id.get(sid) == "passing":
            entry["status"] = "UP"
    return sorted(out.values(), key=lambda e: e["service"])
