# ADR 0001: Kong as the single API gateway

**Status:** accepted, 2026-12-10

## Context
Six services speak four protocols. The web client must reach them all from one origin, with CORS, correlation IDs, rate limiting and request-size limits applied the same way everywhere, and without knowing where each service runs.

## Decision
Run Kong 3.8 in DB-less mode with a declarative `gateway/kong.yml`. It exposes one entry point on `:8000`:

| Path | Upstream | Protocol |
|---|---|---|
| `/api/v1/patients`, `/availability`, `/interventions`, `/docs` | care-portal | REST |
| `/graphql` (HTTP and WebSocket) | ward-command | GraphQL |
| `/api/v1/workflows`, `/quotes`, `/system` | orchestrator | REST |
| `/api/v1/sim` | device-simulator | REST |
| `/soap` → `/ws` | cnam-soap | SOAP |

Global plugins: `cors` (web origin only), `correlation-id` (`X-Request-ID`, echoed downstream), `rate-limiting` (600/min), `request-size-limiting`.
Authentication stays in the services, which validate Keycloak JWTs against JWKS. Kong forwards the `Authorization` header untouched.

## Consequences
- The configuration is a reviewable file and needs no database or admin API at runtime.
- gRPC telemetry is not exposed. Only internal callers (ward-command, orchestrator, simulator) use it, so the gateway surface stays small.
- JWT validation in each service is duplicated code, but every service enforces its own roles even when called internally. Kong OSS has no OIDC plugin, so this is also the only option without the enterprise edition.
