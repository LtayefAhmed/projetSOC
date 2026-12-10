"""Idempotency-Key support for POST.

A record (key, route) -> (body hash, status, response) is written in the same transaction as the resource.
Replaying the same key on the same route with the same body returns the stored response (header
``Idempotent-Replayed: true``); the same key with a different body is ``422``. Route = "METHOD path", so one
key may be reused on different routes. Error responses are not stored (a failed attempt can be retried).
"""
from __future__ import annotations

import hashlib
import json
from collections.abc import Callable

from fastapi import Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .models import IdempotencyRecord
from .problems import bad_request, unprocessable

HEADER = "Idempotency-Key"
MAX_KEY_LENGTH = 255


def body_hash(payload: BaseModel) -> str:
    canonical = json.dumps(payload.model_dump(mode="json", by_alias=True), sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _replay(record: IdempotencyRecord, digest: str) -> JSONResponse:
    if record.body_hash != digest:
        raise unprocessable("This Idempotency-Key was already used with a different request body.",
                            slug="idempotency-key-reused")
    headers = {"Idempotent-Replayed": "true"}
    if record.location:
        headers["Location"] = record.location
    return JSONResponse(json.loads(record.response_body), status_code=record.status_code, headers=headers)


def idempotent_create(request: Request, db: Session, payload: BaseModel,
                      create: Callable[[], tuple[BaseModel, str | None]], status_code: int = 201) -> JSONResponse:
    """Run ``create`` (which adds rows to ``db`` and returns (response model, Location)) at most once per key."""
    key = request.headers.get(HEADER)
    if key is not None:
        key = key.strip()
        if not key or len(key) > MAX_KEY_LENGTH:
            raise bad_request(f"{HEADER} must be 1..{MAX_KEY_LENGTH} characters.")
    route = f"{request.method} {request.url.path}"
    digest = body_hash(payload)

    if key:
        existing = db.get(IdempotencyRecord, (key, route))
        if existing is not None:
            return _replay(existing, digest)

    out, location = create()
    body = out.model_dump(mode="json", by_alias=True)
    if key:
        db.add(IdempotencyRecord(key=key, route=route, body_hash=digest, status_code=status_code,
                                 response_body=json.dumps(body), location=location))
    try:
        db.commit()
    except IntegrityError:
        # Concurrent request with the same key won the race: replay its response.
        db.rollback()
        existing = db.get(IdempotencyRecord, (key, route)) if key else None
        if existing is None:
            raise
        return _replay(existing, digest)
    headers = {"Location": location} if location else None
    return JSONResponse(body, status_code=status_code, headers=headers)
