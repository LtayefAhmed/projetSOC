# care-portal - built with the repository root as context:
#   docker build -f services/care-portal/Dockerfile .                 (runtime image)
#   docker build -f services/care-portal/Dockerfile --target test .   (runs the unit tests)

FROM python:3.12-slim AS base
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1
WORKDIR /srv/care-portal
COPY services/care-portal/pyproject.toml ./
# Install the runtime dependencies declared in pyproject.toml (no packaging step needed).
RUN python -c "import tomllib;d=tomllib.load(open('pyproject.toml','rb'));print('\n'.join(d['project']['dependencies']))" > requirements.txt \
 && pip install -r requirements.txt

FROM base AS test
RUN python -c "import tomllib;d=tomllib.load(open('pyproject.toml','rb'));print('\n'.join(d['project']['optional-dependencies']['dev']))" > requirements-dev.txt \
 && pip install -r requirements-dev.txt
COPY contracts/seed /contracts/seed
COPY services/care-portal/app ./app
COPY services/care-portal/tests ./tests
ENV SEED_FILE=/contracts/seed/seed.json
RUN pytest -q

FROM base AS runtime
RUN groupadd --system app && useradd --system --gid app --no-create-home app
COPY contracts/seed /contracts/seed
COPY services/care-portal/app ./app
ENV SEED_FILE=/contracts/seed/seed.json \
    SERVICE_PORT=8000
USER app
EXPOSE 8000
CMD ["uvicorn", "--factory", "app.main:create_app", "--host", "0.0.0.0", "--port", "8000", "--no-access-log", "--proxy-headers"]
