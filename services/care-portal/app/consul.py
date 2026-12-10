"""Consul service discovery helper (dependency-light: httpx + stdlib only).

Copied verbatim by other Python services (orchestrator). Contract:

* ``resolve(name, default_port) -> "host:port"`` - asks Consul for a *passing* instance
  (``GET /v1/health/service/<name>?passing=true``, 1 s timeout), caches the answer 10 s,
  and falls back to the Docker DNS name ``"<name>:<default_port>"`` when Consul is down,
  slow, or has no healthy instance. Never raises.
* ``register_in_background(name, port, check_path="/health", tag="protocol=rest")`` - registers
  this container in Consul from a daemon thread, retrying every 5 s until it succeeds.
  Never blocks startup and never raises.

Env: ``CONSUL_HTTP_ADDR`` (default ``http://consul:8500``).
"""
from __future__ import annotations

import logging
import os
import random
import socket
import threading
import time

import httpx

log = logging.getLogger("consul")

CACHE_TTL_S = 10.0
RESOLVE_TIMEOUT_S = 1.0
REGISTER_TIMEOUT_S = 2.0
REGISTER_RETRY_S = 5.0

_cache: dict[str, tuple[float, str]] = {}
_cache_lock = threading.Lock()


def _consul_addr() -> str:
    return os.getenv("CONSUL_HTTP_ADDR", "http://consul:8500").rstrip("/")


def clear_cache() -> None:
    with _cache_lock:
        _cache.clear()


def resolve(name: str, default_port: int) -> str:
    """Return ``"host:port"`` of a healthy instance of ``name``; fall back to ``"name:default_port"``."""
    now = time.monotonic()
    with _cache_lock:
        hit = _cache.get(name)
    if hit and hit[0] > now:
        return hit[1]

    target = f"{name}:{default_port}"
    try:
        resp = httpx.get(f"{_consul_addr()}/v1/health/service/{name}",
                         params={"passing": "true"}, timeout=RESOLVE_TIMEOUT_S)
        resp.raise_for_status()
        entries = resp.json() or []
        if entries:
            entry = random.choice(entries)
            svc = entry.get("Service") or {}
            host = svc.get("Address") or (entry.get("Node") or {}).get("Address")
            port = svc.get("Port") or default_port
            if host:
                target = f"{host}:{port}"
        else:
            log.warning("consul: no passing instance of %s, falling back to %s", name, target)
    except Exception as exc:  # Consul down/slow/garbled: degrade to Docker DNS
        log.warning("consul: resolve %s failed (%s), falling back to %s", name, exc.__class__.__name__, target)

    # Cache fallbacks too, so a dead Consul costs at most one timeout per name per TTL.
    with _cache_lock:
        _cache[name] = (time.monotonic() + CACHE_TTL_S, target)
    return target


def _own_address() -> tuple[str, str]:
    """(hostname, address to advertise). Address is the container IP when resolvable."""
    hostname = socket.gethostname()
    try:
        address = socket.gethostbyname(hostname)
        if address.startswith("127."):
            address = hostname
    except OSError:
        address = hostname
    return hostname, address


def register_in_background(name: str, port: int, check_path: str = "/health",
                           tag: str = "protocol=rest") -> threading.Thread:
    """Register this instance in Consul from a daemon thread; retry every 5 s until it works."""
    hostname, address = _own_address()
    payload = {
        "Name": name,
        "ID": f"{name}-{hostname}",
        "Address": address,
        "Port": port,
        "Tags": [tag],
        "Check": {
            "HTTP": f"http://{address}:{port}{check_path}",
            "Interval": "5s",
            "Timeout": "2s",
            "DeregisterCriticalServiceAfter": "1m",
        },
    }

    def _loop() -> None:
        attempt = 0
        while True:
            attempt += 1
            try:
                resp = httpx.put(f"{_consul_addr()}/v1/agent/service/register",
                                 json=payload, timeout=REGISTER_TIMEOUT_S)
                resp.raise_for_status()
                log.info("consul: registered %s as %s (%s:%s)", name, payload["ID"], address, port)
                return
            except Exception as exc:
                if attempt == 1 or attempt % 12 == 0:
                    log.warning("consul: registration of %s failed (%s), retrying every %ss",
                                name, exc.__class__.__name__, REGISTER_RETRY_S)
                time.sleep(REGISTER_RETRY_S)

    thread = threading.Thread(target=_loop, name=f"consul-register-{name}", daemon=True)
    thread.start()
    return thread
