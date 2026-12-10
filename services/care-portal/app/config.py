"""Environment-based configuration (read when the app is created, so tests can override env)."""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from datetime import timedelta, timezone


def _offset(value: str) -> timezone:
    sign = -1 if value.startswith("-") else 1
    hours, _, minutes = value.lstrip("+-").partition(":")
    return timezone(sign * timedelta(hours=int(hours or 0), minutes=int(minutes or 0)))


@dataclass(frozen=True)
class Settings:
    service_name: str = "care-portal"
    port: int = 8000
    database_url: str = "sqlite:///./care-portal.db"
    auth_mode: str = "keycloak"
    oidc_issuer: str = "http://localhost:8081/realms/had-connect"
    oidc_jwks_url: str = "http://keycloak:8080/realms/had-connect/protocol/openid-connect/certs"
    seed_file: str = "/contracts/seed/seed.json"
    consul_register: bool = True
    clinic_tz: timezone = field(default_factory=lambda: _offset("+01:00"))

    @classmethod
    def from_env(cls) -> "Settings":
        return cls(
            service_name=os.getenv("SERVICE_NAME", "care-portal"),
            port=int(os.getenv("SERVICE_PORT", "8000")),
            database_url=os.getenv("DATABASE_URL", "sqlite:///./care-portal.db"),
            auth_mode=os.getenv("AUTH_MODE", "keycloak").strip().lower(),
            oidc_issuer=os.getenv("OIDC_ISSUER", "http://localhost:8081/realms/had-connect"),
            oidc_jwks_url=os.getenv("OIDC_JWKS_URL",
                                    "http://keycloak:8080/realms/had-connect/protocol/openid-connect/certs"),
            seed_file=os.getenv("SEED_FILE", "/contracts/seed/seed.json"),
            consul_register=os.getenv("CONSUL_REGISTER", "true").lower() not in ("0", "false", "no"),
            # Africa/Tunis is UTC+1 all year; slots are generated in clinic local time.
            clinic_tz=_offset(os.getenv("CLINIC_UTC_OFFSET", "+01:00")),
        )
