import os
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

P01 = "a0000000-0000-4000-8000-000000000001"
P02 = "a0000000-0000-4000-8000-000000000002"
P09 = "a0000000-0000-4000-8000-000000000009"

NURSE = {"X-User-Id": "nurse1", "X-User-Roles": "nurse"}
DOCTOR = {"X-User-Id": "doctor1", "X-User-Roles": "doctor"}
COORDINATOR = {"X-User-Id": "coordinator1", "X-User-Roles": "coordinator"}
SYSTEM = {"X-User-Id": "service-account-orchestrator", "X-User-Roles": "system"}
# patient1 is mapped to P01 through seed users[]; X-Patient-Id is optional in dev mode.
PATIENT1 = {"X-User-Id": "patient1", "X-User-Roles": "patient"}
CAREGIVER1 = {"X-User-Id": "caregiver1", "X-User-Roles": "caregiver"}


def _seed_file() -> str:
    env = os.environ.get("SEED_FILE")
    if env and Path(env).exists():
        return env
    # Local run from services/care-portal: repo-root/contracts/seed/seed.json
    here = Path(__file__).resolve()
    for parent in here.parents:
        candidate = parent / "contracts" / "seed" / "seed.json"
        if candidate.exists():
            return str(candidate)
    raise RuntimeError("seed.json not found; set SEED_FILE")


@pytest.fixture
def env(monkeypatch, tmp_path):
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'portal.db'}")
    monkeypatch.setenv("AUTH_MODE", "dev")
    monkeypatch.setenv("SEED_FILE", _seed_file())
    # Closed port: registration must fail quietly in the background.
    monkeypatch.setenv("CONSUL_HTTP_ADDR", "http://127.0.0.1:1")
    monkeypatch.setenv("OIDC_ISSUER", "http://localhost:8081/realms/had-connect")
    monkeypatch.setenv("OIDC_JWKS_URL", "http://127.0.0.1:1/certs")
    return monkeypatch


@pytest.fixture
def client(env):
    from app.main import create_app

    with TestClient(create_app()) as c:
        yield c
