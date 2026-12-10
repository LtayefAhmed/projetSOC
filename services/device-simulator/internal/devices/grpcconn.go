package devices

import (
	"context"
	"sync"
	"time"

	pb "hadconnect/simulator/gen/telemetryv1"

	"github.com/google/uuid"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/keepalive"
	"google.golang.org/grpc/metadata"
)

// GRPCConn is the real telemetry client. The target address is re-resolved
// (Consul, then Docker DNS fallback) after a failed discovery call, so a
// restarted telemetry container with a new hostname is found again.
type GRPCConn struct {
	Resolve func(ctx context.Context) string

	mu    sync.Mutex
	addr  string
	cc    *grpc.ClientConn
	stale bool
}

func (g *GRPCConn) client(ctx context.Context) (pb.TelemetryServiceClient, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.cc == nil || g.stale {
		addr := g.Resolve(ctx)
		if g.cc == nil || addr != g.addr {
			cc, err := grpc.NewClient(addr,
				grpc.WithTransportCredentials(insecure.NewCredentials()),
				grpc.WithKeepaliveParams(keepalive.ClientParameters{Time: 30 * time.Second, Timeout: 10 * time.Second}))
			if err != nil {
				return nil, err
			}
			if g.cc != nil {
				g.cc.Close()
			}
			g.cc, g.addr = cc, addr
		}
		g.stale = false
	}
	return pb.NewTelemetryServiceClient(g.cc), nil
}

func withRequestID(ctx context.Context) context.Context {
	return metadata.AppendToOutgoingContext(ctx, "x-request-id", uuid.NewString())
}

func (g *GRPCConn) ListDevices(ctx context.Context) ([]DeviceInfo, error) {
	c, err := g.client(ctx)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(withRequestID(ctx), 3*time.Second)
	defer cancel()
	resp, err := c.ListDevices(ctx, &pb.ListDevicesRequest{ActiveOnly: true})
	if err != nil {
		g.mu.Lock()
		g.stale = true
		g.mu.Unlock()
		return nil, err
	}
	out := make([]DeviceInfo, 0, len(resp.Devices))
	for _, d := range resp.Devices {
		out = append(out, DeviceInfo{ID: d.DeviceId, PatientID: d.PatientId, Token: d.DeviceToken, Type: d.DeviceType})
	}
	return out, nil
}

func (g *GRPCConn) Open(ctx context.Context, d DeviceInfo) (Stream, error) {
	c, err := g.client(ctx)
	if err != nil {
		return nil, err
	}
	ctx = metadata.AppendToOutgoingContext(withRequestID(ctx), "x-device-token", d.Token)
	return c.StreamVitals(ctx)
}

// Close releases the connection.
func (g *GRPCConn) Close() {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.cc != nil {
		g.cc.Close()
	}
}
