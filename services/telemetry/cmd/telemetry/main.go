// Command telemetry runs the HAD Connect telemetry gRPC service.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	pb "hadconnect/telemetry/gen/telemetryv1"
	"hadconnect/telemetry/internal/alerts"
	"hadconnect/telemetry/internal/consul"
	"hadconnect/telemetry/internal/logx"
	"hadconnect/telemetry/internal/server"
	"hadconnect/telemetry/internal/store"

	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/health"
	healthpb "google.golang.org/grpc/health/grpc_health_v1"
	"google.golang.org/grpc/reflection"
)

func env(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}

type seedFile struct {
	Patients []struct {
		ID          string  `json:"id"`
		Pathology   string  `json:"pathology"`
		Admitted    bool    `json:"admitted"`
		DeviceID    *string `json:"deviceId"`
		DeviceToken *string `json:"deviceToken"`
	} `json:"patients"`
}

// DefaultThresholds are the personalised thresholds per pathology, also used for seeded devices.
func defaultThresholds(pathology string) *pb.Thresholds {
	switch pathology {
	case "HEART_FAILURE":
		return &pb.Thresholds{Spo2Low: 92, HrHigh: 110, HrLow: 50}
	case "COPD":
		return &pb.Thresholds{Spo2Low: 88, HrHigh: 115, HrLow: 50}
	case "DIABETES_T1", "DIABETES_T2":
		return &pb.Thresholds{Spo2Low: 92, HrHigh: 120, HrLow: 50, GlucoseLowGL: 0.80}
	default:
		return &pb.Thresholds{Spo2Low: 92, HrHigh: 120, HrLow: 50}
	}
}

func deviceType(pathology string) string {
	if strings.HasPrefix(pathology, "DIABETES") {
		return "multi-sensor+glucometer"
	}
	return "multi-sensor"
}

// seed inserts the seeded devices idempotently and returns their plaintext tokens.
func seed(ctx context.Context, st store.Store, path string, log *slog.Logger) map[string]string {
	tokens := map[string]string{}
	raw, err := os.ReadFile(path)
	if err != nil {
		log.Warn("seed file not readable, skipping seed", "path", path, "err", err.Error())
		return tokens
	}
	var sf seedFile
	if err := json.Unmarshal(raw, &sf); err != nil {
		log.Error("seed file invalid, skipping seed", "err", err.Error())
		return tokens
	}
	n := 0
	for _, p := range sf.Patients {
		if !p.Admitted || p.DeviceID == nil || p.DeviceToken == nil {
			continue
		}
		tokens[*p.DeviceID] = *p.DeviceToken
		err := st.InsertDeviceIfAbsent(ctx, store.Device{
			ID: *p.DeviceID, PatientID: p.ID, Type: deviceType(p.Pathology), TokenHash: server.HashToken(*p.DeviceToken),
			Thresholds: defaultThresholds(p.Pathology), Status: pb.DeviceStatus_ACTIVE,
		})
		if err != nil {
			log.Error("seed device failed", "device_id", *p.DeviceID, "err", err.Error())
			continue
		}
		n++
	}
	log.Info("seed devices ensured", "count", n)
	return tokens
}

// healthcheck is used by the container HEALTHCHECK (distroless has no shell).
func healthcheck(port string) int {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	conn, err := grpc.NewClient("127.0.0.1:"+port, grpc.WithTransportCredentials(insecure.NewCredentials()))
	if err != nil {
		return 1
	}
	defer conn.Close()
	resp, err := healthpb.NewHealthClient(conn).Check(ctx, &healthpb.HealthCheckRequest{})
	if err != nil || resp.Status != healthpb.HealthCheckResponse_SERVING {
		fmt.Fprintln(os.Stderr, "unhealthy", err)
		return 1
	}
	return 0
}

func main() {
	port := env("GRPC_PORT", "50051")
	if len(os.Args) > 1 && os.Args[1] == "healthcheck" {
		os.Exit(healthcheck(port))
	}
	log := logx.New(os.Stdout, "telemetry", env("LOG_LEVEL", "info"))
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	// Health is NOT_SERVING until the store is ready.
	hs := health.NewServer()
	hs.SetServingStatus("", healthpb.HealthCheckResponse_NOT_SERVING)

	var st store.Store
	if url := os.Getenv("DATABASE_URL"); url != "" {
		openCtx, cancel := context.WithTimeout(ctx, 90*time.Second)
		pg, err := store.OpenPostgres(openCtx, url)
		cancel()
		if err != nil {
			log.Error("cannot open postgres", "err", err.Error())
			os.Exit(1)
		}
		st = pg
		log.Info("postgres store ready")
	} else {
		log.Warn("DATABASE_URL not set: using in-memory store (data lost on restart)")
		st = store.NewMemory()
	}
	defer st.Close()

	tokens := seed(ctx, st, env("SEED_FILE", "/contracts/seed/seed.json"), log)
	eng := alerts.New(alerts.Config{
		DedupWindow: 60 * time.Second,
		SilentAfter: 15 * time.Second,
	})
	srv := server.New(st, eng, server.Config{
		TokenSecret: []byte(env("DEVICE_TOKEN_SECRET", "telemetry-dev-token-secret")),
		SeedTokens:  tokens,
	}, log)

	g := grpc.NewServer(
		grpc.ChainUnaryInterceptor(logx.UnaryInterceptor(log)),
		grpc.ChainStreamInterceptor(logx.StreamInterceptor()),
	)
	srv.Register(g)
	healthpb.RegisterHealthServer(g, hs)
	reflection.Register(g)

	lis, err := net.Listen("tcp", ":"+port)
	if err != nil {
		log.Error("listen failed", "err", err.Error())
		os.Exit(1)
	}
	go srv.RunSilentChecker(ctx)

	host, _ := os.Hostname()
	serviceID := "telemetry-" + host
	consulAddr := os.Getenv("CONSUL_HTTP_ADDR")
	var portNum int
	fmt.Sscanf(port, "%d", &portNum)
	go consul.RegisterLoop(ctx, consulAddr, consul.Registration{
		Name: "telemetry", ID: serviceID, Address: host, Port: portNum,
		Tags: []string{"protocol=grpc"},
		Check: consul.Check{GRPC: fmt.Sprintf("%s:%d", host, portNum), Interval: "5s", Timeout: "3s",
			DeregisterCriticalServiceAfter: "1m"},
	}, log)

	hs.SetServingStatus("", healthpb.HealthCheckResponse_SERVING)
	hs.SetServingStatus(pb.TelemetryService_ServiceDesc.ServiceName, healthpb.HealthCheckResponse_SERVING)
	log.Info("telemetry gRPC listening", "port", port)

	go func() {
		<-ctx.Done()
		log.Info("shutting down")
		hs.Shutdown()
		consul.Deregister(consulAddr, serviceID)
		done := make(chan struct{})
		go func() { g.GracefulStop(); close(done) }()
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			g.Stop()
		}
	}()
	if err := g.Serve(lis); err != nil {
		log.Error("serve failed", "err", err.Error())
	}
}
