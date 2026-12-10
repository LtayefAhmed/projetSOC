"""care-portal - Patient & Family Caregiver Portal (REST, FastAPI).

Run: ``uvicorn --factory app.main:create_app --host 0.0.0.0 --port 8000``
"""
from __future__ import annotations

import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI

from . import consul, problems
from .config import Settings
from .db import Base, make_engine, make_sessionmaker, wait_for_db
from .observability import configure_logging, install_request_id
from .routers import availability, caregivers, deliveries, interventions, medication, patients, visits
from .seed import equipment_codes, load_seed, seed_database, seed_user_patients

log = logging.getLogger("care-portal")


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings.from_env()
    configure_logging(settings.service_name)
    engine = make_engine(settings.database_url)
    session_factory = make_sessionmaker(engine)
    seed = load_seed(settings.seed_file)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        wait_for_db(engine)
        Base.metadata.create_all(engine)
        with session_factory() as db:
            seed_database(db, seed, settings.clinic_tz)
        if settings.consul_register:
            consul.register_in_background(settings.service_name, settings.port, check_path="/health",
                                          tag="protocol=rest")
        log.info("care-portal ready (auth_mode=%s)", settings.auth_mode)
        yield
        engine.dispose()

    app = FastAPI(
        title="HAD Connect - care-portal",
        version="1.0.0",
        description="Patient & family caregiver portal: home visits, equipment deliveries, medication plan "
                    "and adherence, caregiver delegation, interventions. Errors are RFC 9457 problem+json; "
                    "every POST honours the Idempotency-Key header.",
        openapi_url="/api/v1/openapi.json",
        docs_url="/api/v1/docs",
        redoc_url=None,
        lifespan=lifespan,
    )
    app.state.settings = settings
    app.state.sessionmaker = session_factory
    app.state.seed_user_patients = seed_user_patients(seed)
    app.state.equipment_codes = equipment_codes(seed)

    problems.install(app)
    install_request_id(app)

    @app.get("/health", tags=["health"], include_in_schema=False)
    def health():
        return {"status": "UP"}

    for module in (patients, caregivers, visits, deliveries, medication, interventions, availability):
        app.include_router(module.router)
    return app
