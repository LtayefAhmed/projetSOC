"""HAD Connect orchestrator — process engine API."""
import asyncio
import logging
import os
import uuid
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.alert_listener import AlertListener
from app.auth import Authenticator
from app.consul import deregister, register_in_background, services_health
from app.db import DuplicateWorkflow
from app.deps import Deps, Settings
from app.logging_setup import request_id_var, setup_logging
from app.workflows.admission import DEFAULT_EQUIPMENT, AdmissionRequest, acts_for, recover_admissions, run_admission
from app.workflows.escalation import EscalationEngine

log = logging.getLogger("orchestrator")

ADMIT_ROLES = ("coordinator", "admin")
READ_ROLES = ("coordinator", "admin", "nurse", "doctor", "system")


class QuoteRequest(BaseModel):
    patientId: str
    equipment: list[str] = Field(default_factory=list)
    durationDays: int = Field(default=14, ge=1, le=90)


def problem(status: int, title: str, detail: str, instance: str = "") -> JSONResponse:
    return JSONResponse({"type": "about:blank", "title": title, "status": status, "detail": detail, "instance": instance},
                        status_code=status, media_type="application/problem+json")


def build_real_deps() -> Deps:
    from app.clients.cnam import CnamClient
    from app.clients.portal import PortalClient
    from app.clients.telemetry import TelemetryClient
    from app.clients.ward import WardClient
    from app.auth import ServiceToken
    from app.db import Store, init_db, make_engine

    settings = Settings()
    engine = make_engine(settings.database_url)
    init_db(engine)
    token = ServiceToken(settings)
    return Deps(store=Store(engine), cnam=CnamClient(settings), portal=PortalClient(token), ward=WardClient(token),
                telemetry=TelemetryClient(), settings=settings)


def create_app(deps: Deps | None = None) -> FastAPI:
    deps = deps or build_real_deps()
    auth = Authenticator(deps.settings)
    engine = EscalationEngine(deps)
    tasks: set[asyncio.Task] = set()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        service_id = None
        if deps.settings.background:
            service_id = register_in_background("orchestrator", 8000, tag="protocol=rest")
            listener = AlertListener(deps.telemetry, deps.store, engine.handle_alert)
            tasks.add(asyncio.create_task(listener.run()))

            async def timer():
                while True:
                    await asyncio.sleep(1)
                    try:
                        await engine.tick()
                    except Exception:  # noqa: BLE001
                        log.exception("escalation tick failed")

            tasks.add(asyncio.create_task(timer()))

            async def recover():
                # admissions left RUNNING by a previous process (restart, crash) are rolled back once at startup
                try:
                    ids = await recover_admissions(deps)
                    if ids:
                        log.warning("recovered interrupted admissions", extra={"workflows": ids})
                except Exception:  # noqa: BLE001
                    log.exception("admission recovery failed")

            tasks.add(asyncio.create_task(recover()))
        yield
        for t in tasks:
            t.cancel()
        if service_id:
            deregister(service_id)

    app = FastAPI(title="HAD Connect Orchestrator", version="1.0.0", lifespan=lifespan,
                  openapi_url="/api/v1/workflows/openapi.json", docs_url="/api/v1/workflows/docs")

    @app.middleware("http")
    async def correlation(request: Request, call_next):
        rid = request.headers.get("x-request-id") or str(uuid.uuid4())
        token = request_id_var.set(rid)
        try:
            response = await call_next(request)
        finally:
            request_id_var.reset(token)
        response.headers["X-Request-ID"] = rid
        return response

    @app.exception_handler(HTTPException)
    async def http_error(request: Request, exc: HTTPException):
        titles = {401: "Unauthorized", 403: "Forbidden", 404: "Not Found", 409: "Conflict"}
        return problem(exc.status_code, titles.get(exc.status_code, "Error"), str(exc.detail), request.url.path)

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError):
        return problem(422, "Unprocessable Entity", str(exc.errors()), request.url.path)

    @app.get("/health")
    async def health():
        return {"status": "UP"}

    @app.post("/api/v1/workflows/admissions", status_code=202)
    async def start_admission(req: AdmissionRequest, request: Request):
        auth.require(request, *ADMIT_ROLES)
        if await deps.ward.is_admitted(req.patientId):
            raise HTTPException(409, "Patient is already admitted to a virtual bed")
        wf_id = f"adm-{uuid.uuid4().hex[:12]}"
        try:
            deps.store.create_workflow(wf_id, "AdmissionHAD", patient_id=req.patientId,
                                       context=req.model_dump(), correlation_id=request_id_var.get())
        except DuplicateWorkflow:
            raise HTTPException(409, "An admission is already running for this patient")

        async def run():
            try:
                await run_admission(deps, wf_id, req)
            except Exception:  # noqa: BLE001
                log.exception("admission crashed", extra={"workflow_id": wf_id})
                deps.store.set_status(wf_id, "FAILED")

        t = asyncio.create_task(run())
        tasks.add(t)
        t.add_done_callback(tasks.discard)
        return {"workflowId": wf_id}

    @app.get("/api/v1/workflows")
    async def list_workflows(request: Request, type: str | None = None, limit: int = 50):
        auth.require(request, *READ_ROLES)
        return deps.store.list_workflows(type_=type, limit=min(max(limit, 1), 200))

    @app.get("/api/v1/workflows/{wf_id}")
    async def get_workflow(wf_id: str, request: Request):
        auth.require(request, *READ_ROLES)
        wf = deps.store.get_workflow(wf_id)
        if not wf:
            raise HTTPException(404, f"Workflow {wf_id} not found")
        return wf

    @app.post("/api/v1/quotes")
    async def quote(req: QuoteRequest, request: Request):
        auth.require(request, *ADMIT_ROLES)
        p = await deps.portal.get_patient(req.patientId)
        equipment = req.equipment or DEFAULT_EQUIPMENT.get(p["pathology"], ["PULSE_OX"])
        r = await deps.cnam.simuler(p["matriculeAssure"], "HAD", p.get("codeAPCI"), req.durationDays, acts_for(req.durationDays),
                                    [{"code": e, "joursLocation": req.durationDays} for e in equipment])
        return {"statut": r["statut"], "taux": int(r["tauxApplique"]), "montant": str(r["montantPrisEnCharge"]),
                "montantTotal": str(r.get("montantTotal", "")), "motifRefus": r.get("motifRefus"), "equipment": equipment}

    @app.get("/api/v1/system/config")
    async def config(request: Request):
        auth.require(request, *READ_ROLES)
        return {"escalationTimeoutS": deps.settings.escalation_timeout_s}

    @app.get("/api/v1/system/health")
    async def system_health(request: Request):
        auth.require(request, *READ_ROLES)
        return await services_health(deps.settings.expected_services)

    return app


def app_factory() -> FastAPI:
    setup_logging(os.environ.get("LOG_LEVEL", "INFO"))
    return create_app()
