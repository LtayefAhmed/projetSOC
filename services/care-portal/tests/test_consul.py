"""Review Focus 5: Consul down at startup -> service still starts, callers fall back to Docker DNS names."""
import time

import httpx
import pytest
from fastapi.testclient import TestClient

from app import consul


@pytest.fixture(autouse=True)
def _clear_cache():
    consul.clear_cache()
    yield
    consul.clear_cache()


def test_resolve_falls_back_quickly_when_consul_is_down(monkeypatch):
    monkeypatch.setenv("CONSUL_HTTP_ADDR", "http://127.0.0.1:1")
    t0 = time.monotonic()
    assert consul.resolve("ward-command", 4000) == "ward-command:4000"
    assert time.monotonic() - t0 < 1.0


def test_resolve_falls_back_when_consul_hangs(monkeypatch):
    # A blackholed Consul must not stall callers for more than ~1 s.
    def slow_get(*args, **kwargs):
        raise httpx.ConnectTimeout("timed out")

    monkeypatch.setattr(consul.httpx, "get", slow_get)
    assert consul.resolve("cnam-soap", 8080) == "cnam-soap:8080"


def test_resolve_uses_passing_instance_and_caches(monkeypatch):
    calls = []

    class Resp:
        status_code = 200

        def raise_for_status(self):
            pass

        def json(self):
            return [{"Node": {"Address": "10.0.0.1"},
                     "Service": {"Address": "172.28.0.42", "Port": 4000}}]

    def fake_get(url, params=None, timeout=None):
        calls.append((url, params, timeout))
        return Resp()

    monkeypatch.setattr(consul.httpx, "get", fake_get)
    assert consul.resolve("ward-command", 4000) == "172.28.0.42:4000"
    assert consul.resolve("ward-command", 4000) == "172.28.0.42:4000"
    assert len(calls) == 1
    url, params, timeout = calls[0]
    assert url.endswith("/v1/health/service/ward-command")
    assert params == {"passing": "true"}
    assert timeout == 1.0


def test_resolve_with_no_passing_instance_falls_back(monkeypatch):
    class Resp:
        status_code = 200

        def raise_for_status(self):
            pass

        def json(self):
            return []

    monkeypatch.setattr(consul.httpx, "get", lambda *a, **k: Resp())
    assert consul.resolve("telemetry", 50051) == "telemetry:50051"


def test_register_in_background_never_raises_and_does_not_block(monkeypatch):
    monkeypatch.setenv("CONSUL_HTTP_ADDR", "http://127.0.0.1:1")
    t0 = time.monotonic()
    thread = consul.register_in_background("care-portal", 8000)
    assert time.monotonic() - t0 < 0.5
    assert thread.daemon
    time.sleep(0.2)
    assert thread.is_alive()  # still retrying, did not crash


def test_register_payload(monkeypatch):
    sent = []

    class Resp:
        status_code = 200

        def raise_for_status(self):
            pass

    def fake_put(url, json=None, timeout=None):
        sent.append((url, json))
        return Resp()

    monkeypatch.setattr(consul.httpx, "put", fake_put)
    thread = consul.register_in_background("care-portal", 8000)
    thread.join(timeout=2)
    assert not thread.is_alive()
    url, payload = sent[0]
    assert url.endswith("/v1/agent/service/register")
    assert payload["Name"] == "care-portal"
    assert payload["ID"].startswith("care-portal-")
    assert payload["Port"] == 8000
    assert payload["Tags"] == ["protocol=rest"]
    assert payload["Check"]["HTTP"].endswith(":8000/health")
    assert payload["Check"]["Interval"] == "5s"
    assert payload["Check"]["DeregisterCriticalServiceAfter"] == "1m"


def test_app_starts_and_serves_with_consul_down(env):
    from app.main import create_app

    t0 = time.monotonic()
    with TestClient(create_app()) as c:
        assert c.get("/health").json() == {"status": "UP"}
    assert time.monotonic() - t0 < 5
