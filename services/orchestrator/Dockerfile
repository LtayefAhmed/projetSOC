# Build context: repository root  ->  docker build -f services/orchestrator/Dockerfile .
FROM python:3.12-slim AS base
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1 PIP_DEFAULT_TIMEOUT=120 PIP_RETRIES=10
WORKDIR /app
COPY services/orchestrator/pyproject.toml ./
RUN pip install "fastapi>=0.115" "uvicorn[standard]>=0.32" "sqlalchemy>=2.0" "psycopg[binary]>=3.2" "httpx>=0.27" \
      "zeep>=4.3" "grpcio>=1.66" "grpcio-tools>=1.66" "protobuf>=5.28" "pyjwt[crypto]>=2.9"
COPY contracts /contracts
COPY services/orchestrator/app ./app
RUN mkdir -p app/gen && python -m grpc_tools.protoc -I/contracts/proto --python_out=app/gen --grpc_python_out=app/gen \
      /contracts/proto/telemetry/v1/telemetry.proto && touch app/gen/__init__.py app/gen/telemetry/__init__.py app/gen/telemetry/v1/__init__.py

FROM base AS test
RUN pip install "pytest>=8" "pytest-asyncio>=0.24"
COPY services/orchestrator/tests ./tests
ENV SEED_FILE=/contracts/seed/seed.json CONTRACTS_DIR=/contracts
RUN python -m pytest -q -p no:cacheprovider && python -c "import app.clients.telemetry, app.clients.cnam, app.clients.portal, app.clients.ward; print('clients import OK')"

FROM base AS runtime
RUN useradd --uid 10001 --no-create-home appuser
USER appuser
EXPOSE 8000
HEALTHCHECK --interval=10s --timeout=3s --retries=5 CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/health',timeout=2).status==200 else 1)"
CMD ["uvicorn", "app.main:app_factory", "--factory", "--host", "0.0.0.0", "--port", "8000", "--no-access-log"]
