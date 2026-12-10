import os
from dataclasses import dataclass, field
from typing import Any


@dataclass
class Settings:
    escalation_timeout_s: float = float(os.environ.get("ESCALATION_TIMEOUT_S", "60"))
    soap_timeout_s: float = 3.0
    auth_mode: str = os.environ.get("AUTH_MODE", "keycloak")
    oidc_issuer: str = os.environ.get("OIDC_ISSUER", "http://localhost:8081/realms/had-connect")
    oidc_jwks_url: str = os.environ.get("OIDC_JWKS_URL", "http://keycloak:8080/realms/had-connect/protocol/openid-connect/certs")
    oidc_token_url: str = os.environ.get("OIDC_TOKEN_URL", "http://keycloak:8080/realms/had-connect/protocol/openid-connect/token")
    client_id: str = os.environ.get("ORCHESTRATOR_CLIENT_ID", "orchestrator")
    client_secret: str = os.environ.get("ORCHESTRATOR_CLIENT_SECRET", "orchestrator-dev-secret")
    cnam_ws_user: str = os.environ.get("CNAM_WS_USER", "orchestrator")
    cnam_ws_password: str = os.environ.get("CNAM_WS_PASSWORD", "cnam-dev-secret")
    consul_addr: str = os.environ.get("CONSUL_HTTP_ADDR", "http://consul:8500")
    database_url: str = os.environ.get("DATABASE_URL", "sqlite:///./orchestrator.db")
    background: bool = True  # start alert listener + escalation timer
    expected_services: list[str] = field(default_factory=lambda: [
        "cnam-soap", "care-portal", "ward-command", "telemetry", "orchestrator", "device-simulator"])


@dataclass
class Deps:
    store: Any
    cnam: Any
    portal: Any
    ward: Any
    telemetry: Any
    settings: Settings
