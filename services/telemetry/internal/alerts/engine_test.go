package alerts

import (
	"testing"
	"time"

	pb "hadconnect/telemetry/gen/telemetryv1"

	"google.golang.org/protobuf/proto"
)

var t0 = time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)

var dev = Device{DeviceID: "d1", PatientID: "p1", Thresholds: &pb.Thresholds{}}

func normal() *pb.VitalSample {
	return &pb.VitalSample{DeviceId: "d1", HeartRate: 70, RespRate: 16, Spo2: 98, SystolicBp: 120, Temperature: 37, Consciousness: pb.Consciousness_ALERT}
}

// high scores 7+: oxygen 2, resp 22 -> 2, pulse 115 -> 2, temp 38.5 -> 1.
func high() *pb.VitalSample {
	s := normal()
	s.OnOxygen, s.RespRate, s.HeartRate, s.Temperature = true, 22, 115, 38.5
	return s
}

// medium scores 5: oxygen 2, resp 22 -> 2, pulse 95 -> 1.
func medium() *pb.VitalSample {
	s := normal()
	s.OnOxygen, s.RespRate, s.HeartRate = true, 22, 95
	return s
}

func types(as []*pb.Alert) map[pb.AlertType]*pb.Alert {
	m := map[pb.AlertType]*pb.Alert{}
	for _, a := range as {
		m[a.Type] = a
	}
	return m
}

func TestHighNews2RaisesOneAlertThenDedups(t *testing.T) {
	e := New(DefaultConfig())
	got := e.Evaluate(t0, dev, high())
	if len(got) != 1 || got[0].Type != pb.AlertType_NEWS2_HIGH {
		t.Fatalf("first: %v", got)
	}
	a := got[0]
	if a.PatientId != "p1" || a.DeviceId != "d1" || a.News2.GetTotal() < 7 || a.News2.GetRisk() != pb.RiskLevel_HIGH {
		t.Fatalf("bad alert fields: %v", a)
	}
	if !a.RaisedAt.AsTime().Equal(t0) {
		t.Fatalf("raised_at: %v", a.RaisedAt.AsTime())
	}
	if got := e.Evaluate(t0.Add(10*time.Second), dev, high()); len(got) != 0 {
		t.Fatalf("dedup failed: %v", got)
	}
	got = e.Evaluate(t0.Add(61*time.Second), dev, high())
	if len(got) != 1 || got[0].Type != pb.AlertType_NEWS2_HIGH {
		t.Fatalf("after window: %v", got)
	}
}

func TestEscalatingSeverityBypassesDedup(t *testing.T) {
	e := New(DefaultConfig())
	got := e.Evaluate(t0, dev, medium())
	if len(got) != 1 || got[0].Type != pb.AlertType_NEWS2_MEDIUM {
		t.Fatalf("medium: %v", got)
	}
	got = e.Evaluate(t0.Add(5*time.Second), dev, high())
	if len(got) != 1 || got[0].Type != pb.AlertType_NEWS2_HIGH {
		t.Fatalf("high: %v", got)
	}
	// De-escalation inside the window is suppressed.
	if got := e.Evaluate(t0.Add(10*time.Second), dev, medium()); len(got) != 0 {
		t.Fatalf("de-escalation should be suppressed: %v", got)
	}
}

func TestSingleParameterRed(t *testing.T) {
	e := New(DefaultConfig())
	s := normal()
	s.Spo2 = 91
	got := e.Evaluate(t0, dev, s)
	if len(got) != 1 || got[0].Type != pb.AlertType_SINGLE_PARAMETER_RED {
		t.Fatalf("got %v", got)
	}
	if got[0].News2.GetTotal() != 3 || got[0].News2.GetBreakdown()["spo2"] != 3 {
		t.Fatalf("news2: %v", got[0].News2)
	}
}

func TestHypoglycemia(t *testing.T) {
	e := New(DefaultConfig())
	s := normal()
	s.GlucoseGL = proto.Float64(0.65)
	if m := types(e.Evaluate(t0, dev, s)); m[pb.AlertType_HYPOGLYCEMIA] == nil {
		t.Fatalf("expected HYPOGLYCEMIA, got %v", m)
	}
	e = New(DefaultConfig())
	s.GlucoseGL = proto.Float64(0.70)
	if got := e.Evaluate(t0, dev, s); len(got) != 0 {
		t.Fatalf("0.70 should not alert: %v", got)
	}
	// no glucometer -> no hypoglycemia alert
	e = New(DefaultConfig())
	if got := e.Evaluate(t0, dev, normal()); len(got) != 0 {
		t.Fatalf("no glucose: %v", got)
	}
}

func TestCustomThreshold(t *testing.T) {
	e := New(DefaultConfig())
	d := dev
	d.Thresholds = &pb.Thresholds{Spo2Low: 88}
	s := normal()
	s.Spo2 = 87
	m := types(e.Evaluate(t0, d, s))
	if m[pb.AlertType_CUSTOM_THRESHOLD] == nil {
		t.Fatalf("expected CUSTOM_THRESHOLD, got %v", m)
	}
	// hr_high / hr_low
	e = New(DefaultConfig())
	d.Thresholds = &pb.Thresholds{HrHigh: 100}
	s = normal()
	s.HeartRate = 101
	if m := types(e.Evaluate(t0, d, s)); m[pb.AlertType_CUSTOM_THRESHOLD] == nil {
		t.Fatalf("hr_high: %v", m)
	}
	// zero thresholds = not monitored
	e = New(DefaultConfig())
	if got := e.Evaluate(t0, dev, normal()); len(got) != 0 {
		t.Fatalf("zero thresholds: %v", got)
	}
}

func TestSilentDevice(t *testing.T) {
	e := New(DefaultConfig())
	e.Evaluate(t0, dev, normal())
	if got := e.CheckSilent(t0.Add(10 * time.Second)); len(got) != 0 {
		t.Fatalf("too early: %v", got)
	}
	got := e.CheckSilent(t0.Add(16 * time.Second))
	if len(got) != 1 || got[0].Type != pb.AlertType_DEVICE_SILENT || got[0].PatientId != "p1" {
		t.Fatalf("silent: %v", got)
	}
	if got := e.CheckSilent(t0.Add(20 * time.Second)); len(got) != 0 {
		t.Fatalf("dedup: %v", got)
	}
	// a forgotten (decommissioned) device never goes silent
	e2 := New(DefaultConfig())
	e2.Touch(t0, dev)
	e2.Forget("d1")
	if got := e2.CheckSilent(t0.Add(time.Minute)); len(got) != 0 {
		t.Fatalf("forgotten device: %v", got)
	}
}

func TestFall(t *testing.T) {
	e := New(DefaultConfig())
	got := e.OnFall(t0, dev, false)
	if len(got) != 1 || got[0].Type != pb.AlertType_FALL || got[0].FallMovementAfter {
		t.Fatalf("fall: %v", got)
	}
	got = New(DefaultConfig()).OnFall(t0, dev, true)
	if len(got) != 1 || !got[0].FallMovementAfter {
		t.Fatalf("fall with movement: %v", got)
	}
}
