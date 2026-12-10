package server

import (
	"context"
	"io"
	"log/slog"
	"net"
	"testing"
	"time"

	pb "hadconnect/telemetry/gen/telemetryv1"
	"hadconnect/telemetry/internal/alerts"
	"hadconnect/telemetry/internal/store"

	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"google.golang.org/grpc/test/bufconn"
	"google.golang.org/protobuf/types/known/timestamppb"
)

type harness struct {
	srv    *Server
	client pb.TelemetryServiceClient
	ctx    context.Context
}

func setup(t *testing.T) *harness {
	t.Helper()
	lis := bufconn.Listen(1 << 20)
	srv := New(store.NewMemory(), alerts.New(alerts.DefaultConfig()), Config{TokenSecret: []byte("test-secret")}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	g := grpc.NewServer()
	srv.Register(g)
	go func() { _ = g.Serve(lis) }()
	conn, err := grpc.NewClient("passthrough:///bufnet",
		grpc.WithContextDialer(func(ctx context.Context, _ string) (net.Conn, error) { return lis.DialContext(ctx) }),
		grpc.WithTransportCredentials(insecure.NewCredentials()))
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	t.Cleanup(func() { cancel(); conn.Close(); g.Stop() })
	return &harness{srv: srv, client: pb.NewTelemetryServiceClient(conn), ctx: ctx}
}

func (h *harness) provision(t *testing.T, key string) *pb.Device {
	t.Helper()
	d, err := h.client.ProvisionDevice(h.ctx, &pb.ProvisionDeviceRequest{PatientId: "p-" + key, DeviceType: "multi-sensor", IdempotencyKey: key})
	if err != nil {
		t.Fatal(err)
	}
	return d
}

func (h *harness) openStream(t *testing.T, token string) pb.TelemetryService_StreamVitalsClient {
	t.Helper()
	ctx := metadata.AppendToOutgoingContext(h.ctx, "x-device-token", token)
	st, err := h.client.StreamVitals(ctx)
	if err != nil {
		t.Fatal(err)
	}
	return st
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

func recvAlert(t *testing.T, s pb.TelemetryService_SubscribeAlertsClient) *pb.Alert {
	t.Helper()
	a, err := s.Recv()
	if err != nil {
		t.Fatalf("recv alert: %v", err)
	}
	return a
}

func testAlert(patient string) *pb.Alert {
	return &pb.Alert{PatientId: patient, DeviceId: "d", Type: pb.AlertType_FALL, RaisedAt: timestamppb.Now()}
}

func TestProvisionIsIdempotent(t *testing.T) {
	h := setup(t)
	a := h.provision(t, "k1")
	b := h.provision(t, "k1")
	if a.DeviceId == "" || a.DeviceToken == "" {
		t.Fatalf("empty id/token: %v", a)
	}
	if a.DeviceId != b.DeviceId || a.DeviceToken != b.DeviceToken {
		t.Fatalf("not idempotent: %v vs %v", a, b)
	}
	if a.Status != pb.DeviceStatus_ACTIVE {
		t.Fatalf("status %v", a.Status)
	}
	c := h.provision(t, "k2")
	if c.DeviceId == a.DeviceId {
		t.Fatal("different key must give a different device")
	}
	_, err := h.client.ProvisionDevice(h.ctx, &pb.ProvisionDeviceRequest{PatientId: "other", IdempotencyKey: "k1"})
	if status.Code(err) != codes.FailedPrecondition {
		t.Fatalf("key reuse with other patient: %v", err)
	}
	list, err := h.client.ListDevices(h.ctx, &pb.ListDevicesRequest{ActiveOnly: true})
	if err != nil || len(list.Devices) != 2 || list.Devices[0].DeviceToken == "" {
		t.Fatalf("list: %v %v", list, err)
	}
}

func TestStreamRejectsDecommissionedDevice(t *testing.T) {
	h := setup(t)
	d := h.provision(t, "k1")
	if _, err := h.client.DecommissionDevice(h.ctx, &pb.DecommissionDeviceRequest{DeviceId: d.DeviceId}); err != nil {
		t.Fatal(err)
	}
	// idempotent
	d2, err := h.client.DecommissionDevice(h.ctx, &pb.DecommissionDeviceRequest{DeviceId: d.DeviceId})
	if err != nil || d2.Status != pb.DeviceStatus_DECOMMISSIONED {
		t.Fatalf("second decommission: %v %v", d2, err)
	}
	st := h.openStream(t, d.DeviceToken)
	_, err = st.Recv()
	if status.Code(err) != codes.PermissionDenied {
		t.Fatalf("want PermissionDenied, got %v", err)
	}
	list, _ := h.client.ListDevices(h.ctx, &pb.ListDevicesRequest{ActiveOnly: true})
	if len(list.Devices) != 0 {
		t.Fatalf("decommissioned device listed as active: %v", list)
	}
}

func TestDecommissionClosesOpenStream(t *testing.T) {
	h := setup(t)
	d := h.provision(t, "k1")
	st := h.openStream(t, d.DeviceToken)
	waitFor(t, "stream registered", func() bool { return h.srv.openStreams(d.DeviceId) == 1 })
	if _, err := h.client.DecommissionDevice(h.ctx, &pb.DecommissionDeviceRequest{DeviceId: d.DeviceId}); err != nil {
		t.Fatal(err)
	}
	_, err := st.Recv()
	if status.Code(err) != codes.PermissionDenied {
		t.Fatalf("want PermissionDenied, got %v", err)
	}
}

func TestStreamRejectsBadToken(t *testing.T) {
	h := setup(t)
	h.provision(t, "k1")
	st := h.openStream(t, "not-a-token")
	if _, err := st.Recv(); status.Code(err) != codes.Unauthenticated {
		t.Fatalf("bad token: want Unauthenticated, got %v", err)
	}
	st2, err := h.client.StreamVitals(h.ctx) // no token at all
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st2.Recv(); status.Code(err) != codes.Unauthenticated {
		t.Fatalf("missing token: want Unauthenticated, got %v", err)
	}
}

func TestSubscribeAlertsReplaysSinceId(t *testing.T) {
	h := setup(t)
	for i := 0; i < 3; i++ {
		if _, err := h.srv.emitAlert(h.ctx, testAlert("p1")); err != nil {
			t.Fatal(err)
		}
	}
	sub, err := h.client.SubscribeAlerts(h.ctx, &pb.SubscribeAlertsRequest{SinceEventSeq: 1})
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []int64{2, 3} {
		if a := recvAlert(t, sub); a.EventSeq != want || a.AlertId != want || a.Status != pb.AlertStatus_OPEN {
			t.Fatalf("replay: got seq=%d id=%d status=%v, want seq %d", a.EventSeq, a.AlertId, a.Status, want)
		}
	}
	if _, err := h.srv.emitAlert(h.ctx, testAlert("p1")); err != nil {
		t.Fatal(err)
	}
	if a := recvAlert(t, sub); a.EventSeq != 4 || a.AlertId != 4 {
		t.Fatalf("live: got seq=%d id=%d", a.EventSeq, a.AlertId)
	}
	// a status change is a new event for the same alert id
	if _, err := h.client.AcknowledgeAlert(h.ctx, &pb.AcknowledgeAlertRequest{AlertId: 2, UserId: "nurse1"}); err != nil {
		t.Fatal(err)
	}
	if a := recvAlert(t, sub); a.EventSeq != 5 || a.AlertId != 2 || a.Status != pb.AlertStatus_ACKNOWLEDGED {
		t.Fatalf("ack event: %v", a)
	}
	// a new subscriber from 0 sees all 5 events in order, with the historical status of each
	sub2, err := h.client.SubscribeAlerts(h.ctx, &pb.SubscribeAlertsRequest{SinceEventSeq: 0})
	if err != nil {
		t.Fatal(err)
	}
	for i := int64(1); i <= 5; i++ {
		a := recvAlert(t, sub2)
		if a.EventSeq != i {
			t.Fatalf("full replay: got seq %d want %d", a.EventSeq, i)
		}
		if i == 2 && a.Status != pb.AlertStatus_OPEN {
			t.Fatalf("event 2 must keep its OPEN snapshot, got %v", a.Status)
		}
	}
}

func TestAcknowledgeTwiceIsIdempotent(t *testing.T) {
	h := setup(t)
	sub, err := h.client.SubscribeAlerts(h.ctx, &pb.SubscribeAlertsRequest{})
	if err != nil {
		t.Fatal(err)
	}
	created, err := h.srv.emitAlert(h.ctx, testAlert("p1"))
	if err != nil {
		t.Fatal(err)
	}
	if a := recvAlert(t, sub); a.AlertId != created.AlertId || a.Status != pb.AlertStatus_OPEN {
		t.Fatalf("creation event: %v", a)
	}
	for i := 0; i < 2; i++ {
		a, err := h.client.AcknowledgeAlert(h.ctx, &pb.AcknowledgeAlertRequest{AlertId: created.AlertId, UserId: "doctor1"})
		if err != nil {
			t.Fatalf("ack #%d: %v", i+1, err)
		}
		if a.Status != pb.AlertStatus_ACKNOWLEDGED || a.AcknowledgedBy != "doctor1" {
			t.Fatalf("ack #%d: %v", i+1, a)
		}
	}
	if a := recvAlert(t, sub); a.Status != pb.AlertStatus_ACKNOWLEDGED || a.AlertId != created.AlertId {
		t.Fatalf("ack event: %v", a)
	}
	// sentinel: the next event must be the new alert, not a second ACKNOWLEDGED event
	sentinel, _ := h.srv.emitAlert(h.ctx, testAlert("p2"))
	if a := recvAlert(t, sub); a.AlertId != sentinel.AlertId {
		t.Fatalf("expected sentinel alert %d, got duplicate event %v", sentinel.AlertId, a)
	}
	_, err = h.client.AcknowledgeAlert(h.ctx, &pb.AcknowledgeAlertRequest{AlertId: 999, UserId: "x"})
	if status.Code(err) != codes.NotFound {
		t.Fatalf("unknown alert: %v", err)
	}
}

func TestUpdateThresholdsPushesCommand(t *testing.T) {
	h := setup(t)
	d := h.provision(t, "k1")
	st := h.openStream(t, d.DeviceToken)
	waitFor(t, "stream registered", func() bool { return h.srv.openStreams(d.DeviceId) == 1 })
	upd, err := h.client.UpdateThresholds(h.ctx, &pb.UpdateThresholdsRequest{DeviceId: d.DeviceId, Thresholds: &pb.Thresholds{Spo2Low: 88, HrHigh: 120}})
	if err != nil {
		t.Fatal(err)
	}
	if upd.Thresholds.GetSpo2Low() != 88 {
		t.Fatalf("persisted thresholds: %v", upd)
	}
	cmd, err := st.Recv()
	if err != nil {
		t.Fatal(err)
	}
	if cmd.GetSetThresholds().GetSpo2Low() != 88 || cmd.GetSetThresholds().GetHrHigh() != 120 {
		t.Fatalf("command: %v", cmd)
	}
}

func TestSampleRaisesAlertAndLatestVitals(t *testing.T) {
	h := setup(t)
	d := h.provision(t, "k1")
	sub, err := h.client.SubscribeAlerts(h.ctx, &pb.SubscribeAlertsRequest{})
	if err != nil {
		t.Fatal(err)
	}
	vit, err := h.client.SubscribeVitals(h.ctx, &pb.SubscribeVitalsRequest{PatientIds: []string{d.PatientId}})
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, "vitals subscriber", func() bool { return h.srv.vitalSubscribers() == 1 })
	st := h.openStream(t, d.DeviceToken)
	// device_id in the payload is ignored: the authenticated device is used
	sample := &pb.VitalSample{DeviceId: "spoofed", Ts: timestamppb.Now(), HeartRate: 115, RespRate: 22, Spo2: 98, OnOxygen: true, SystolicBp: 120, Temperature: 38.5, Consciousness: pb.Consciousness_ALERT}
	if err := st.Send(&pb.DeviceMessage{Payload: &pb.DeviceMessage_Sample{Sample: sample}}); err != nil {
		t.Fatal(err)
	}
	a := recvAlert(t, sub)
	if a.Type != pb.AlertType_NEWS2_HIGH || a.PatientId != d.PatientId || a.DeviceId != d.DeviceId {
		t.Fatalf("alert: %v", a)
	}
	snap, err := vit.Recv()
	if err != nil || snap.PatientId != d.PatientId || snap.News2.GetTotal() != 7 || snap.News2.GetRisk() != pb.RiskLevel_HIGH {
		t.Fatalf("vitals snapshot: %v %v", snap, err)
	}
	latest, err := h.client.GetLatestVitals(h.ctx, &pb.GetLatestVitalsRequest{PatientId: d.PatientId})
	if err != nil || latest.Sample.GetHeartRate() != 115 || latest.DeviceId != d.DeviceId {
		t.Fatalf("latest: %v %v", latest, err)
	}
	_, err = h.client.GetLatestVitals(h.ctx, &pb.GetLatestVitalsRequest{PatientId: "nobody"})
	if status.Code(err) != codes.NotFound {
		t.Fatalf("no data: %v", err)
	}
}

func TestVitalsThrottle(t *testing.T) {
	h := setup(t)
	d := h.provision(t, "k1")
	vit, err := h.client.SubscribeVitals(h.ctx, &pb.SubscribeVitalsRequest{})
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, "vitals subscriber", func() bool { return h.srv.vitalSubscribers() == 1 })
	st := h.openStream(t, d.DeviceToken)
	for i := 0; i < 5; i++ {
		s := &pb.VitalSample{Ts: timestamppb.Now(), HeartRate: float64(70 + i), RespRate: 16, Spo2: 98, SystolicBp: 120, Temperature: 37}
		if err := st.Send(&pb.DeviceMessage{Payload: &pb.DeviceMessage_Sample{Sample: s}}); err != nil {
			t.Fatal(err)
		}
	}
	first, err := vit.Recv()
	if err != nil || first.Sample.GetHeartRate() != 70 {
		t.Fatalf("first snapshot: %v %v", first, err)
	}
	got := make(chan *pb.VitalsSnapshot, 1)
	go func() {
		if s, err := vit.Recv(); err == nil {
			got <- s
		}
	}()
	select {
	case s := <-got:
		t.Fatalf("throttle broken: second snapshot within 2 s: %v", s)
	case <-time.After(500 * time.Millisecond):
	}
}
