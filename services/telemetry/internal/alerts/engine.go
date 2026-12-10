// Package alerts turns vital samples, falls and device silence into alerts,
// with anti-fatigue de-duplication: the same (patient, alert family) is
// suppressed for DedupWindow unless severity increases.
package alerts

import (
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"

	pb "hadconnect/telemetry/gen/telemetryv1"
	"hadconnect/telemetry/internal/news2"

	"google.golang.org/protobuf/types/known/timestamppb"
)

// HypoglycemiaGL is the glucose level (g/L) below which HYPOGLYCEMIA is raised.
const HypoglycemiaGL = 0.70

// Config holds engine timings.
type Config struct {
	DedupWindow time.Duration // default 60 s
	SilentAfter time.Duration // default 15 s
}

func DefaultConfig() Config {
	return Config{DedupWindow: 60 * time.Second, SilentAfter: 15 * time.Second}
}

// Device is what the engine needs to know about a device.
type Device struct {
	DeviceID   string
	PatientID  string
	Thresholds *pb.Thresholds
}

type dedupKey struct {
	patient string
	family  string
}

type lastAlert struct {
	at   time.Time
	rank int
}

type seen struct {
	dev    Device
	last   time.Time
	silent bool // DEVICE_SILENT already raised since the last message
}

// Engine is safe for concurrent use.
type Engine struct {
	cfg  Config
	mu   sync.Mutex
	last map[dedupKey]lastAlert
	seen map[string]*seen // by device id
}

func New(cfg Config) *Engine {
	if cfg.DedupWindow == 0 {
		cfg.DedupWindow = DefaultConfig().DedupWindow
	}
	if cfg.SilentAfter == 0 {
		cfg.SilentAfter = DefaultConfig().SilentAfter
	}
	return &Engine{cfg: cfg, last: map[dedupKey]lastAlert{}, seen: map[string]*seen{}}
}

// family groups alert types that de-duplicate together. The three NEWS2-derived
// types share one family so that HIGH after MEDIUM is an escalation (raised)
// while MEDIUM after HIGH inside the window is suppressed.
func family(t pb.AlertType) (string, int) {
	switch t {
	case pb.AlertType_SINGLE_PARAMETER_RED:
		return "news2", 1
	case pb.AlertType_NEWS2_MEDIUM:
		return "news2", 2
	case pb.AlertType_NEWS2_HIGH:
		return "news2", 3
	default:
		return t.String(), 1
	}
}

// allow applies de-duplication; caller holds e.mu.
func (e *Engine) allow(now time.Time, patient string, t pb.AlertType) bool {
	fam, rank := family(t)
	k := dedupKey{patient, fam}
	if prev, ok := e.last[k]; ok && now.Sub(prev.at) < e.cfg.DedupWindow && rank <= prev.rank {
		return false
	}
	e.last[k] = lastAlert{at: now, rank: rank}
	return true
}

func (e *Engine) touch(now time.Time, d Device) {
	s, ok := e.seen[d.DeviceID]
	if !ok {
		s = &seen{}
		e.seen[d.DeviceID] = s
	}
	s.dev, s.last, s.silent = d, now, false
}

// Touch records that the device is alive (heartbeat, stream opened).
func (e *Engine) Touch(now time.Time, d Device) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.touch(now, d)
}

// Forget stops silence tracking for a device (decommissioned).
func (e *Engine) Forget(deviceID string) {
	e.mu.Lock()
	defer e.mu.Unlock()
	delete(e.seen, deviceID)
}

func newAlert(now time.Time, d Device, t pb.AlertType, n *pb.News2, detail string) *pb.Alert {
	return &pb.Alert{
		PatientId: d.PatientID, DeviceId: d.DeviceID, Type: t, Status: pb.AlertStatus_OPEN,
		RaisedAt: timestamppb.New(now), News2: n, Detail: detail,
	}
}

func describe(total int, risk pb.RiskLevel, b map[string]int) string {
	keys := make([]string, 0, len(b))
	for k, v := range b {
		if v > 0 {
			keys = append(keys, k)
		}
	}
	sort.Strings(keys)
	parts := make([]string, 0, len(keys))
	for _, k := range keys {
		parts = append(parts, fmt.Sprintf("%s=%d", k, b[k]))
	}
	return fmt.Sprintf("NEWS2 %d (%s): %s", total, risk, strings.Join(parts, ", "))
}

// Evaluate scores a sample and returns the alerts to raise (after de-duplication).
func (e *Engine) Evaluate(now time.Time, d Device, s *pb.VitalSample) []*pb.Alert {
	total, risk, breakdown := news2.Score(s)
	b32 := make(map[string]int32, len(breakdown))
	for k, v := range breakdown {
		b32[k] = int32(v)
	}
	n := &pb.News2{Total: int32(total), Risk: risk, Breakdown: b32}

	type cand struct {
		t      pb.AlertType
		detail string
	}
	var cands []cand
	switch risk {
	case pb.RiskLevel_HIGH:
		cands = append(cands, cand{pb.AlertType_NEWS2_HIGH, describe(total, risk, breakdown)})
	case pb.RiskLevel_MEDIUM:
		cands = append(cands, cand{pb.AlertType_NEWS2_MEDIUM, describe(total, risk, breakdown)})
	case pb.RiskLevel_LOW_MEDIUM:
		cands = append(cands, cand{pb.AlertType_SINGLE_PARAMETER_RED, describe(total, risk, breakdown)})
	}
	if s.GlucoseGL != nil && s.GetGlucoseGL() < HypoglycemiaGL {
		cands = append(cands, cand{pb.AlertType_HYPOGLYCEMIA, fmt.Sprintf("glucose %.2f g/L < %.2f g/L", s.GetGlucoseGL(), HypoglycemiaGL)})
	}
	var breaches []string
	th := d.Thresholds
	if v := th.GetSpo2Low(); v > 0 && s.GetSpo2() < v {
		breaches = append(breaches, fmt.Sprintf("SpO2 %.0f%% < %.0f%%", s.GetSpo2(), v))
	}
	if v := th.GetHrHigh(); v > 0 && s.GetHeartRate() > v {
		breaches = append(breaches, fmt.Sprintf("HR %.0f > %.0f", s.GetHeartRate(), v))
	}
	if v := th.GetHrLow(); v > 0 && s.GetHeartRate() < v {
		breaches = append(breaches, fmt.Sprintf("HR %.0f < %.0f", s.GetHeartRate(), v))
	}
	if v := th.GetGlucoseLowGL(); v > 0 && s.GlucoseGL != nil && s.GetGlucoseGL() < v {
		breaches = append(breaches, fmt.Sprintf("glucose %.2f g/L < %.2f g/L", s.GetGlucoseGL(), v))
	}
	if len(breaches) > 0 {
		cands = append(cands, cand{pb.AlertType_CUSTOM_THRESHOLD, "custom threshold: " + strings.Join(breaches, "; ")})
	}

	e.mu.Lock()
	defer e.mu.Unlock()
	e.touch(now, d)
	var out []*pb.Alert
	for _, c := range cands {
		if e.allow(now, d.PatientID, c.t) {
			out = append(out, newAlert(now, d, c.t, n, c.detail))
		}
	}
	return out
}

// OnFall handles a fall event.
func (e *Engine) OnFall(now time.Time, d Device, movementAfter bool) []*pb.Alert {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.touch(now, d)
	if !e.allow(now, d.PatientID, pb.AlertType_FALL) {
		return nil
	}
	detail := "fall detected, no movement afterwards"
	if movementAfter {
		detail = "fall detected, patient moving afterwards"
	}
	a := newAlert(now, d, pb.AlertType_FALL, nil, detail)
	a.FallMovementAfter = movementAfter
	return []*pb.Alert{a}
}

// CheckSilent raises DEVICE_SILENT for devices with no message for SilentAfter.
// It fires once per silence period (reset by the next message).
func (e *Engine) CheckSilent(now time.Time) []*pb.Alert {
	e.mu.Lock()
	defer e.mu.Unlock()
	var out []*pb.Alert
	ids := make([]string, 0, len(e.seen))
	for id := range e.seen {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	for _, id := range ids {
		s := e.seen[id]
		gap := now.Sub(s.last)
		if s.silent || gap <= e.cfg.SilentAfter {
			continue
		}
		s.silent = true
		if e.allow(now, s.dev.PatientID, pb.AlertType_DEVICE_SILENT) {
			out = append(out, newAlert(now, s.dev, pb.AlertType_DEVICE_SILENT, nil,
				fmt.Sprintf("no data from device for %ds", int(gap.Seconds()))))
		}
	}
	return out
}
