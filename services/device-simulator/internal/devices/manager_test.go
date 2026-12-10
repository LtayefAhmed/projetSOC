package devices

import (
	"context"
	"io"
	"log/slog"
	"sync"
	"testing"
	"time"

	pb "hadconnect/simulator/gen/telemetryv1"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

// ---- fakes

type fakeStream struct {
	ctx     context.Context
	mu      sync.Mutex
	sent    []*pb.DeviceMessage
	cmds    chan *pb.DeviceCommand
	recvErr chan error
}

func (s *fakeStream) Send(m *pb.DeviceMessage) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.sent = append(s.sent, m)
	return nil
}

func (s *fakeStream) Recv() (*pb.DeviceCommand, error) {
	select {
	case c := <-s.cmds:
		return c, nil
	case err := <-s.recvErr:
		return nil, err
	case <-s.ctx.Done():
		return nil, status.FromContextError(s.ctx.Err()).Err()
	}
}

func (s *fakeStream) CloseSend() error { return nil }

func (s *fakeStream) messages() []*pb.DeviceMessage {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]*pb.DeviceMessage(nil), s.sent...)
}

type fakeConn struct {
	mu      sync.Mutex
	devices []DeviceInfo
	opens   map[string]int
	streams map[string]*fakeStream
	// onOpen lets a test make the stream fail immediately
	failWith map[string]error
}

func newFakeConn(ds ...DeviceInfo) *fakeConn {
	return &fakeConn{devices: ds, opens: map[string]int{}, streams: map[string]*fakeStream{}, failWith: map[string]error{}}
}

func (c *fakeConn) ListDevices(context.Context) ([]DeviceInfo, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]DeviceInfo(nil), c.devices...), nil
}

func (c *fakeConn) Open(ctx context.Context, d DeviceInfo) (Stream, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.opens[d.ID]++
	s := &fakeStream{ctx: ctx, cmds: make(chan *pb.DeviceCommand, 4), recvErr: make(chan error, 1)}
	if err, ok := c.failWith[d.ID]; ok {
		s.recvErr <- err
	}
	c.streams[d.ID] = s
	return s, nil
}

func (c *fakeConn) openCount(id string) int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.opens[id]
}

func (c *fakeConn) stream(id string) *fakeStream {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.streams[id]
}

func (c *fakeConn) setDevices(ds ...DeviceInfo) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.devices = ds
}

// ---- helpers

func newTestManager(t *testing.T, conn Conn) (*Manager, context.Context) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	m := NewManager(conn, Config{SamplingInterval: 10 * time.Millisecond, RetryDelay: 10 * time.Millisecond},
		slog.New(slog.NewTextHandler(io.Discard, nil)))
	return m, ctx
}

func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timeout waiting for %s", what)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func hasDevice(m *Manager, id string) bool {
	for _, d := range m.Devices() {
		if d.DeviceID == id {
			return true
		}
	}
	return false
}

func countSamples(msgs []*pb.DeviceMessage) (samples, falls int) {
	for _, m := range msgs {
		switch m.Payload.(type) {
		case *pb.DeviceMessage_Sample:
			samples++
		case *pb.DeviceMessage_Fall:
			falls++
		}
	}
	return
}

var d1 = DeviceInfo{ID: "d1", PatientID: "p1", Token: "t1", Type: "multi-sensor"}

// ---- tests

func TestDiscoverStartsStreaming(t *testing.T) {
	conn := newFakeConn(d1)
	m, ctx := newTestManager(t, conn)
	if err := m.Discover(ctx); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "samples", func() bool {
		s := conn.stream("d1")
		if s == nil {
			return false
		}
		n, _ := countSamples(s.messages())
		return n >= 3
	})
	msg := conn.stream("d1").messages()[0].GetSample()
	if msg.GetDeviceId() != "d1" || msg.GetHeartRate() == 0 || msg.GetTs() == nil {
		t.Fatalf("bad sample: %v", msg)
	}
	ds := m.Devices()
	if len(ds) != 1 || ds[0].Scenario != "stable" || !ds[0].Streaming || ds[0].PatientID != "p1" {
		t.Fatalf("devices: %+v", ds)
	}
	// discovery is idempotent: no second stream for a running device
	_ = m.Discover(ctx)
	if conn.openCount("d1") != 1 {
		t.Fatalf("opened %d times", conn.openCount("d1"))
	}
}

// Review Focus 3: a decommissioned device is rejected by telemetry; the simulator stops it for good.
func TestPermissionDeniedRemovesDeviceAndIsNotRestarted(t *testing.T) {
	conn := newFakeConn(d1)
	conn.failWith["d1"] = status.Error(codes.PermissionDenied, "device decommissioned")
	m, ctx := newTestManager(t, conn)
	if err := m.Discover(ctx); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "device removed", func() bool { return conn.openCount("d1") == 1 && !hasDevice(m, "d1") })
	// telemetry still lists it (race with ListDevices) -> must not restart
	for i := 0; i < 3; i++ {
		_ = m.Discover(ctx)
	}
	time.Sleep(50 * time.Millisecond)
	if n := conn.openCount("d1"); n != 1 {
		t.Fatalf("device restarted: opened %d times", n)
	}
	if hasDevice(m, "d1") {
		t.Fatal("device still managed")
	}
}

func TestTransientErrorReconnects(t *testing.T) {
	conn := newFakeConn(d1)
	conn.failWith["d1"] = status.Error(codes.Unavailable, "telemetry restarting")
	m, ctx := newTestManager(t, conn)
	_ = m.Discover(ctx)
	waitFor(t, "reconnect", func() bool { return conn.openCount("d1") >= 2 })
	if !hasDevice(m, "d1") {
		t.Fatal("device dropped on transient error")
	}
}

func TestDeviceGoneFromListStops(t *testing.T) {
	conn := newFakeConn(d1)
	m, ctx := newTestManager(t, conn)
	_ = m.Discover(ctx)
	waitFor(t, "stream", func() bool { return conn.stream("d1") != nil })
	conn.setDevices()
	_ = m.Discover(ctx)
	if hasDevice(m, "d1") {
		t.Fatal("device not removed")
	}
	s := conn.stream("d1")
	time.Sleep(30 * time.Millisecond)
	before, _ := countSamples(s.messages())
	time.Sleep(60 * time.Millisecond)
	after, _ := countSamples(s.messages())
	if after != before {
		t.Fatalf("still sending after removal: %d -> %d", before, after)
	}
}

func TestSetScenario(t *testing.T) {
	conn := newFakeConn(d1)
	m, ctx := newTestManager(t, conn)
	_ = m.Discover(ctx)
	if err := m.SetScenario("nope", "stable"); err != ErrUnknownDevice {
		t.Fatalf("unknown device: %v", err)
	}
	if err := m.SetScenario("d1", "zombie"); err != ErrUnknownScenario {
		t.Fatalf("unknown scenario: %v", err)
	}
	waitFor(t, "stream", func() bool { return conn.stream("d1") != nil })

	if err := m.SetScenario("d1", "fall"); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "fall event", func() bool { _, f := countSamples(conn.stream("d1").messages()); return f == 1 })
	time.Sleep(50 * time.Millisecond)
	msgs := conn.stream("d1").messages()
	if _, f := countSamples(msgs); f != 1 {
		t.Fatalf("fall must be sent once, got %d", f)
	}
	for _, mm := range msgs {
		if f := mm.GetFall(); f != nil && (f.MovementAfter || f.DeviceId != "d1") {
			t.Fatalf("fall event: %v", f)
		}
	}
	if m.Devices()[0].Scenario != "fall" {
		t.Fatal("scenario not reported")
	}
}

func TestSilentStopsSending(t *testing.T) {
	conn := newFakeConn(d1)
	m, ctx := newTestManager(t, conn)
	_ = m.Discover(ctx)
	waitFor(t, "stream", func() bool { return conn.stream("d1") != nil })
	if err := m.SetScenario("d1", "silent"); err != nil {
		t.Fatal(err)
	}
	time.Sleep(30 * time.Millisecond)
	before := len(conn.stream("d1").messages())
	time.Sleep(80 * time.Millisecond)
	if after := len(conn.stream("d1").messages()); after != before {
		t.Fatalf("silent device sent %d messages", after-before)
	}
	if m.Devices()[0].Streaming {
		t.Fatal("silent device must report streaming=false")
	}
	_ = m.SetScenario("d1", "stable")
	waitFor(t, "resume", func() bool { return len(conn.stream("d1").messages()) > before })
}

func TestObeysCommands(t *testing.T) {
	conn := newFakeConn(d1)
	m, ctx := newTestManager(t, conn)
	_ = m.Discover(ctx)
	waitFor(t, "stream", func() bool { return conn.stream("d1") != nil })
	s := conn.stream("d1")
	s.cmds <- &pb.DeviceCommand{Cmd: &pb.DeviceCommand_SetThresholds{SetThresholds: &pb.Thresholds{Spo2Low: 88}}}
	s.cmds <- &pb.DeviceCommand{Cmd: &pb.DeviceCommand_SetSamplingMs{SetSamplingMs: 2000}}
	waitFor(t, "commands applied", func() bool {
		st := m.Devices()[0]
		return st.SamplingMs == 2000 && st.Thresholds.GetSpo2Low() == 88
	})
}
