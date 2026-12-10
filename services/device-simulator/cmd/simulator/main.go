// Command simulator runs the HAD Connect virtual home devices.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	"hadconnect/simulator/internal/consul"
	"hadconnect/simulator/internal/control"
	"hadconnect/simulator/internal/devices"
	"hadconnect/simulator/internal/logx"
)

func env(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}

type seedPatient struct {
	ID              string `json:"id"`
	Pathology       string `json:"pathology"`
	DefaultScenario string `json:"defaultScenario"`
}

func loadSeed(path string, log *slog.Logger) map[string]seedPatient {
	out := map[string]seedPatient{}
	raw, err := os.ReadFile(path)
	if err != nil {
		log.Warn("seed file not readable; pathology inferred from device type", "path", path, "err", err.Error())
		return out
	}
	var sf struct {
		Patients []seedPatient `json:"patients"`
	}
	if err := json.Unmarshal(raw, &sf); err != nil {
		log.Error("seed file invalid", "err", err.Error())
		return out
	}
	for _, p := range sf.Patients {
		out[p.ID] = p
	}
	return out
}

func healthcheck(port string) int {
	c := &http.Client{Timeout: 2 * time.Second}
	resp, err := c.Get("http://127.0.0.1:" + port + "/health")
	if err != nil || resp.StatusCode != 200 {
		fmt.Fprintln(os.Stderr, "unhealthy", err)
		return 1
	}
	return 0
}

func main() {
	port := env("HTTP_PORT", "8080")
	if len(os.Args) > 1 && os.Args[1] == "healthcheck" {
		os.Exit(healthcheck(port))
	}
	log := logx.New(os.Stdout, "device-simulator", env("LOG_LEVEL", "info"))
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	seed := loadSeed(env("SEED_FILE", "/contracts/seed/seed.json"), log)
	consulAddr := os.Getenv("CONSUL_HTTP_ADDR")
	resolver := consul.NewResolver(consulAddr)
	telemetryOverride := os.Getenv("TELEMETRY_ADDR")
	conn := &devices.GRPCConn{Resolve: func(ctx context.Context) string {
		if telemetryOverride != "" {
			return telemetryOverride
		}
		return resolver.Resolve(ctx, "telemetry", "telemetry:50051")
	}}
	defer conn.Close()

	samplingMs, _ := strconv.Atoi(env("SAMPLING_MS", "1000"))
	mgr := devices.NewManager(conn, devices.Config{
		SamplingInterval: time.Duration(samplingMs) * time.Millisecond,
		Pathology:        func(pid string) string { return seed[pid].Pathology },
		DefaultScenario:  func(pid string) string { return seed[pid].DefaultScenario },
	}, log)
	go mgr.Run(ctx, 3*time.Second)

	var auth control.Authenticator
	switch mode := env("AUTH_MODE", "keycloak"); mode {
	case "dev":
		log.Warn("AUTH_MODE=dev: trusting X-User-Roles headers")
		auth = control.DevAuth{}
	default:
		auth = control.NewJWTAuth(
			env("OIDC_JWKS_URL", "http://keycloak:8080/realms/had-connect/protocol/openid-connect/certs"),
			env("OIDC_ISSUER", "http://localhost:8081/realms/had-connect"))
	}

	host, _ := os.Hostname()
	portNum, _ := strconv.Atoi(port)
	serviceID := "device-simulator-" + host
	go consul.RegisterLoop(ctx, consulAddr, consul.Registration{
		Name: "device-simulator", ID: serviceID, Address: host, Port: portNum,
		Tags: []string{"protocol=http"},
		Check: consul.Check{HTTP: fmt.Sprintf("http://%s:%d/health", host, portNum), Interval: "5s", Timeout: "3s",
			DeregisterCriticalServiceAfter: "1m"},
	}, log)

	srv := &http.Server{Addr: ":" + port, Handler: control.NewHandler(mgr, auth, log), ReadHeaderTimeout: 5 * time.Second}
	go func() {
		<-ctx.Done()
		log.Info("shutting down")
		consul.Deregister(consulAddr, serviceID)
		sctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(sctx)
	}()
	log.Info("device simulator listening", "port", port)
	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Error("http server failed", "err", err.Error())
		os.Exit(1)
	}
}
