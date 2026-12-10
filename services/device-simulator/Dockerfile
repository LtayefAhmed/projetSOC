# Build context = repo root:  docker build -f services/device-simulator/Dockerfile .
# Unit tests:                 docker build -f services/device-simulator/Dockerfile --target test .

# --- protoc + Go plugins -------------------------------------------------------
FROM golang:1.23-alpine AS tools
ENV GOTOOLCHAIN=local CGO_ENABLED=0
RUN apk add --no-cache protobuf protobuf-dev
RUN go install google.golang.org/protobuf/cmd/protoc-gen-go@v1.35.2 \
 && go install google.golang.org/grpc/cmd/protoc-gen-go-grpc@v1.5.1

# --- generate the telemetry client from the shared contract -------------------
FROM tools AS gen
COPY contracts/proto /proto
ARG M=telemetry/v1/telemetry.proto=hadconnect/simulator/gen/telemetryv1
RUN mkdir -p /out && protoc -I /proto -I /usr/include \
      --go_out=/out --go_opt=module=hadconnect/simulator --go_opt=M${M} \
      --go-grpc_out=/out --go-grpc_opt=module=hadconnect/simulator --go-grpc_opt=M${M} \
      telemetry/v1/telemetry.proto

# --- sources + deps ------------------------------------------------------------
FROM golang:1.23-alpine AS src
ENV GOTOOLCHAIN=local CGO_ENABLED=0
WORKDIR /src
COPY services/device-simulator/go.mod services/device-simulator/go.sum ./
RUN go mod download
COPY services/device-simulator/ ./
COPY --from=gen /out/gen ./gen

# --- unit tests (fails the build on a failing test) ----------------------------
FROM src AS test
RUN --mount=type=cache,target=/root/.cache/go-build go vet ./... && go test -count=1 ./...

# --- binary ----------------------------------------------------------------------
FROM src AS build
RUN --mount=type=cache,target=/root/.cache/go-build \
    go build -trimpath -ldflags="-s -w" -o /out/simulator ./cmd/simulator

# --- runtime ---------------------------------------------------------------------
FROM gcr.io/distroless/static-debian12:nonroot AS runtime
COPY --from=build /out/simulator /simulator
COPY contracts/seed/seed.json /contracts/seed/seed.json
ENV SEED_FILE=/contracts/seed/seed.json HTTP_PORT=8080
USER nonroot:nonroot
EXPOSE 8080
HEALTHCHECK --interval=5s --timeout=3s --retries=10 CMD ["/simulator", "healthcheck"]
ENTRYPOINT ["/simulator"]
