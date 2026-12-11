# ADR 0002: Consul for service discovery and health

**Status:** accepted, 2026-12-10 (replaces Eureka from the reference architecture)

## Context
The reference architecture used Netflix Eureka. Eureka is Java-centric: its clients exist for Spring Cloud, but our services are in Java, Python, Go and Node. We also want the gateway to route through the registry, not through hard-coded hostnames.

## Decision
Use Consul 1.20 (single dev agent):
- Every service self-registers at start-up from a background thread that retries every 5 s. The registration has an `ID <name>-<hostname>`, the container IP as `Address`, a `protocol=<rest|soap|graphql|grpc|http>` tag, and a health check: HTTP `/health`, or native gRPC health for telemetry.
- Services resolve each other through `/v1/health/service/<name>?passing=true`, with a 10 s cache, and fall back to the Docker DNS name.
- Kong resolves upstreams `<name>.service.consul` through Consul DNS (`KONG_DNS_RESOLVER=172.28.0.10:8600`, `only_passing`).
- The orchestrator's `/api/v1/system/health` aggregates Consul checks for the System page.

## Consequences
- Discovery works the same way from all four stacks over plain HTTP and DNS, with no language-specific client.
- An unhealthy instance disappears from both service-to-service calls and gateway routing.
- Services register an IP, not a hostname. Consul would otherwise answer with a CNAME to Docker DNS, which Kong cannot follow (seen during integration).
- Single agent, no ACLs: acceptable for a development stack, documented as a production gap.
