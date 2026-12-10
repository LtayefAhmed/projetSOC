"""Authentication (Keycloak JWT or dev headers) and role/ownership/scope authorization.

AUTH_MODE=keycloak (default): ``Authorization: Bearer <JWT>`` validated with RS256 against the realm
JWKS (OIDC_JWKS_URL) and ``iss == OIDC_ISSUER``. Roles come from ``realm_access.roles``; the user id is
``preferred_username`` (falls back to ``sub``). Keycloak tokens carry no ``patient_id`` claim, so a patient's
record is found through seed ``users[]`` (``patient1`` -> P01); a ``patient_id`` claim wins if ever present.

AUTH_MODE=dev: trusts ``X-User-Id``, ``X-User-Roles`` (comma list) and ``X-Patient-Id``.
"""
from __future__ import annotations

import logging
import threading
import time
from dataclasses import dataclass, field
from typing import Iterable

import httpx
import jwt
from fastapi import Depends, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from .db import get_db
from .models import CaregiverDelegation
from .problems import Problem, forbidden, unauthorized

log = logging.getLogger("auth")

CLINICAL_READ = frozenset({"nurse", "doctor", "coordinator", "admin", "system"})
ANY_DELEGATION = "*"

JWKS_TTL_S = 300.0
JWKS_MIN_REFRESH_S = 10.0


@dataclass(frozen=True)
class Principal:
    user_id: str
    roles: frozenset[str] = field(default_factory=frozenset)
    patient_id: str | None = None

    def has_any(self, roles: Iterable[str]) -> bool:
        return bool(self.roles & frozenset(roles))


# --------------------------------------------------------------------------- JWKS
_jwks_lock = threading.Lock()
_jwks: dict[str, tuple[float, dict]] = {}  # url -> (fetched_at, jwks)


def fetch_jwks(url: str) -> dict:
    resp = httpx.get(url, timeout=5.0)
    resp.raise_for_status()
    return resp.json()


def clear_jwks_cache() -> None:
    with _jwks_lock:
        _jwks.clear()


def _find_key(jwks: dict, kid: str | None) -> dict | None:
    keys = [k for k in jwks.get("keys", []) if k.get("use", "sig") == "sig"]
    if kid is None:
        return keys[0] if len(keys) == 1 else None
    return next((k for k in keys if k.get("kid") == kid), None)


def _signing_key(url: str, kid: str | None):
    now = time.monotonic()
    with _jwks_lock:
        cached = _jwks.get(url)
    jwk = None
    if cached and now - cached[0] < JWKS_TTL_S:
        jwk = _find_key(cached[1], kid)
    # Unknown kid (key rotation) -> refetch, but not more often than every 10 s.
    if jwk is None and (cached is None or now - cached[0] >= JWKS_MIN_REFRESH_S or now - cached[0] >= JWKS_TTL_S):
        try:
            fresh = fetch_jwks(url)
        except Exception as exc:
            log.error("JWKS fetch failed: %s", exc.__class__.__name__)
            raise Problem(503, "The identity provider is unavailable; the token cannot be validated.",
                          slug="identity-provider-unavailable") from exc
        with _jwks_lock:
            _jwks[url] = (time.monotonic(), fresh)
        jwk = _find_key(fresh, kid)
    if jwk is None:
        raise unauthorized("The token was signed by an unknown key.")
    return jwt.PyJWK(jwk).key


# --------------------------------------------------------------------------- principal
def _seed_patient_for(request: Request, username: str | None) -> str | None:
    if not username:
        return None
    return request.app.state.seed_user_patients.get(username)


def _from_dev_headers(request: Request) -> Principal:
    roles = frozenset(r.strip().lower() for r in request.headers.get("X-User-Roles", "").split(",") if r.strip())
    if not roles:
        raise unauthorized("Missing X-User-Roles header (AUTH_MODE=dev).")
    user_id = request.headers.get("X-User-Id", "").strip() or "dev-user"
    patient_id = request.headers.get("X-Patient-Id", "").strip() or _seed_patient_for(request, user_id)
    return Principal(user_id=user_id, roles=roles, patient_id=patient_id)


def _from_bearer(request: Request) -> Principal:
    settings = request.app.state.settings
    header = request.headers.get("Authorization", "")
    scheme, _, token = header.partition(" ")
    if scheme.lower() != "bearer" or not token.strip():
        raise unauthorized("Missing bearer token.")
    token = token.strip()
    try:
        kid = jwt.get_unverified_header(token).get("kid")
        key = _signing_key(settings.oidc_jwks_url, kid)
        claims = jwt.decode(token, key, algorithms=["RS256"], issuer=settings.oidc_issuer, leeway=30,
                            options={"verify_aud": False, "require": ["exp", "iss"]})
    except Problem:
        raise
    except jwt.PyJWTError as exc:
        raise unauthorized(f"Invalid token: {exc}.") from exc
    roles = frozenset(str(r).lower() for r in (claims.get("realm_access") or {}).get("roles", []))
    username = claims.get("preferred_username") or claims.get("sub") or "unknown"
    patient_id = claims.get("patient_id") or _seed_patient_for(request, username)
    return Principal(user_id=username, roles=roles, patient_id=patient_id)


def get_principal(request: Request) -> Principal:
    cached = getattr(request.state, "principal", None)
    if cached is not None:
        return cached
    settings = request.app.state.settings
    principal = _from_dev_headers(request) if settings.auth_mode == "dev" else _from_bearer(request)
    request.state.principal = principal
    return principal


# --------------------------------------------------------------------------- authorization
def has_delegation(db: Session, caregiver_user_id: str, patient_id: str, scope: str) -> bool:
    rows = db.scalars(select(CaregiverDelegation).where(
        CaregiverDelegation.patient_id == patient_id,
        CaregiverDelegation.caregiver_user_id == caregiver_user_id,
        CaregiverDelegation.revoked_at.is_(None),
    )).all()
    return any(scope == ANY_DELEGATION or scope in (d.scopes or []) for d in rows)


def delegated_patient_ids(db: Session, caregiver_user_id: str) -> list[str]:
    return list(db.scalars(select(CaregiverDelegation.patient_id).where(
        CaregiverDelegation.caregiver_user_id == caregiver_user_id,
        CaregiverDelegation.revoked_at.is_(None),
    )).all())


def authorize_patient(db: Session, principal: Principal, patient_id: str, *,
                      staff: Iterable[str] = CLINICAL_READ, patient_self: bool = True,
                      caregiver_scope: str | None = None) -> None:
    """Allow if the principal has one of ``staff`` roles, is the patient (when ``patient_self``),
    or is a caregiver with an active delegation carrying ``caregiver_scope``. Else 403."""
    if principal.has_any(staff):
        return
    if patient_self and "patient" in principal.roles and principal.patient_id == patient_id:
        return
    if caregiver_scope and "caregiver" in principal.roles and has_delegation(db, principal.user_id, patient_id,
                                                                              caregiver_scope):
        return
    raise forbidden("You are not allowed to access this patient's records.")


def require_roles(principal: Principal, roles: Iterable[str]) -> None:
    if not principal.has_any(roles):
        raise forbidden("Your role does not allow this operation.")


CurrentPrincipal = Depends(get_principal)
DB = Depends(get_db)
