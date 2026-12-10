"""Inbound authentication (Keycloak JWT or dev headers) and outbound service-account tokens."""
import time
from dataclasses import dataclass

import httpx
import jwt
from fastapi import HTTPException, Request


@dataclass
class User:
    id: str
    roles: list[str]


class Authenticator:
    def __init__(self, settings):
        self.s = settings
        self._jwks = jwt.PyJWKClient(settings.oidc_jwks_url, cache_keys=True, lifespan=600) if settings.auth_mode == "keycloak" else None

    def user(self, request: Request) -> User | None:
        h = request.headers
        if self.s.auth_mode == "dev":
            roles = [r.strip() for r in h.get("x-user-roles", "").split(",") if r.strip()]
            return User(h.get("x-user-id", f"{roles[0]}-dev"), roles) if roles else None
        authz = h.get("authorization", "")
        if not authz.lower().startswith("bearer "):
            return None
        token = authz[7:].strip()
        try:
            key = self._jwks.get_signing_key_from_jwt(token).key
            claims = jwt.decode(token, key, algorithms=["RS256"], issuer=self.s.oidc_issuer, options={"verify_aud": False})
        except Exception:  # noqa: BLE001
            return None
        return User(claims.get("preferred_username", claims.get("sub", "")), list(claims.get("realm_access", {}).get("roles", [])))

    def require(self, request: Request, *roles: str) -> User:
        u = self.user(request)
        if u is None:
            raise HTTPException(401, "Authentication required")
        if not set(u.roles) & set(roles):
            raise HTTPException(403, f"Requires one of roles: {', '.join(roles)}")
        return u


class ServiceToken:
    """Client-credentials token for the orchestrator service account (role `system`)."""

    def __init__(self, settings):
        self.s = settings
        self._token: str | None = None
        self._exp = 0.0

    async def headers(self) -> dict[str, str]:
        if self.s.auth_mode == "dev":
            return {"X-User-Id": "orchestrator", "X-User-Roles": "system"}
        if not self._token or time.time() > self._exp - 30:
            async with httpx.AsyncClient(timeout=5) as c:
                r = await c.post(self.s.oidc_token_url, data={
                    "grant_type": "client_credentials", "client_id": self.s.client_id, "client_secret": self.s.client_secret})
                r.raise_for_status()
                body = r.json()
            self._token, self._exp = body["access_token"], time.time() + body.get("expires_in", 300)
        return {"Authorization": f"Bearer {self._token}"}
