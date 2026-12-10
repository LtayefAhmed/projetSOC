# Build context = repo root:  docker build -f services/telemetry/Dockerfile .
# Unit tests:                 docker build -f services/telemetry/Dockerfile --target test .

# --- protoc + Go plugins -------------------------------------------------------
FROM golang:1.23-alpine AS tools
ENV GOTOOLCHAIN=local CGO_ENABLED=0
RUN apk add --no-cache protobuf protobuf-dev
RUN go install google.golang.org/protobuf/cmd/protoc-gen-go@v1.35.2 \
 && go install google.golang.org/grpc/cmd/protoc-gen-go-grpc@v1.5.1

# --- generate Go code from the shared contract --------------------------------
FROM tools AS gen
COPY contracts/proto /proto
RUN mkdir -p /out && protoc -I /proto -I /usr/include \
      --go_out=/out --go_opt=module=hadconnect/telemetry \
      --go-grpc_out=/out --go-grpc_opt=module=hadconnect/telemetry \
      telemetry/v1/telemetry.proto

# --- sources + deps ------------------------------------------------------------
FROM golang:1.23-alpine AS src
ENV GOTOOLCHAIN=local CGO_ENABLED=0
WORKDIR /src
COPY services/telemetry/go.mod services/telemetry/go.sum ./
RUN go mod download
COPY services/telemetry/ ./
COPY --from=gen /out/gen ./gen

# --- unit tests (fails the build on a failing test) ----------------------------
FROM src AS test
RUN --mount=type=cache,target=/root/.cache/go-build go vet ./... && go test -count=1 ./...

# --- binary ----------------------------------------------------------------------
FROM src AS build
RUN --mount=type=cache,target=/root/.cache/go-build \
    go build -trimpath -ldflags="-s -w" -o /out/telemetry ./cmd/telemetry

# --- runtime ---------------------------------------------------------------------
FROM gcr.io/distroless/static-debian12:nonroot AS runtime
COPY --from=build /out/telemetry /telemetry
COPY contracts/seed/seed.json /contracts/seed/seed.json
ENV SEED_FILE=/contracts/seed/seed.json GRPC_PORT=50051
USER nonroot:nonroot
EXPOSE 50051
HEALTHCHECK --interval=5s --timeout=3s --retries=10 CMD ["/telemetry", "healthcheck"]
ENTRYPOINT ["/telemetry"]
