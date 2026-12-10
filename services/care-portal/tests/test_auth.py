"""Keycloak mode: RS256 JWT validated against a (monkeypatched) JWKS; issuer checked."""
import json
import time

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient

from conftest import P01

ISSUER = "http://localhost:8081/realms/had-connect"


@pytest.fixture
def rsa_key():
    return rsa.generate_private_key(public_exponent=65537, key_size=2048)


@pytest.fixture
def kc_client(env, rsa_key):
    env.setenv("AUTH_MODE", "keycloak")
    from app import auth
    from app.main import create_app

    jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(rsa_key.public_key()))
    jwk.update({"kid": "test-kid", "use": "sig", "alg": "RS256"})
    env.setattr(auth, "fetch_jwks", lambda url: {"keys": [jwk]})
    auth.clear_jwks_cache()
    with TestClient(create_app()) as c:
        yield c
    auth.clear_jwks_cache()


def _token(key, **claims):
    now = int(time.time())
    payload = {"iss": ISSUER, "sub": "f3b0c2d4-0000-0000-0000-000000000001", "iat": now, "exp": now + 300,
               "preferred_username": "patient1", "realm_access": {"roles": ["patient"]}, "azp": "web"}
    payload.update(claims)
    return jwt.encode(payload, key, algorithm="RS256", headers={"kid": "test-kid"})


def test_valid_token_maps_preferred_username_to_patient(kc_client, rsa_key):
    r = kc_client.get("/api/v1/patients/me", headers={"Authorization": f"Bearer {_token(rsa_key)}"})
    assert r.status_code == 200, r.text
    assert r.json()["id"] == P01


def test_staff_token_lists_patients(kc_client, rsa_key):
    tok = _token(rsa_key, preferred_username="nurse1", realm_access={"roles": ["nurse"]})
    r = kc_client.get("/api/v1/patients", headers={"Authorization": f"Bearer {tok}"})
    assert r.status_code == 200 and r.json()["total"] == 12


def test_system_service_account_token_creates_intervention(kc_client, rsa_key):
    tok = _token(rsa_key, preferred_username="service-account-orchestrator", realm_access={"roles": ["system"]})
    r = kc_client.post("/api/v1/interventions", headers={"Authorization": f"Bearer {tok}"},
                       json={"patientId": P01, "type": "TELECONSULT"})
    assert r.status_code == 201, r.text


def test_missing_token_is_401(kc_client):
    r = kc_client.get("/api/v1/patients/me")
    assert r.status_code == 401
    assert r.headers["content-type"].startswith("application/problem+json")
    assert r.headers.get("WWW-Authenticate", "").startswith("Bearer")


def test_dev_headers_are_ignored_in_keycloak_mode(kc_client):
    r = kc_client.get("/api/v1/patients", headers={"X-User-Roles": "nurse", "X-User-Id": "nurse1"})
    assert r.status_code == 401


def test_wrong_issuer_is_401(kc_client, rsa_key):
    tok = _token(rsa_key, iss="http://evil.example/realms/had-connect")
    assert kc_client.get("/api/v1/patients/me", headers={"Authorization": f"Bearer {tok}"}).status_code == 401


def test_expired_token_is_401(kc_client, rsa_key):
    tok = _token(rsa_key, exp=int(time.time()) - 60)
    assert kc_client.get("/api/v1/patients/me", headers={"Authorization": f"Bearer {tok}"}).status_code == 401


def test_token_signed_by_other_key_is_401(kc_client):
    other = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    assert kc_client.get("/api/v1/patients/me",
                         headers={"Authorization": f"Bearer {_token(other)}"}).status_code == 401
