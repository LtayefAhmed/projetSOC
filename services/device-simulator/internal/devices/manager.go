// Package devices runs one goroutine per provisioned device, streaming vitals
// to telemetry and obeying the commands it pushes back.
package devices

import (
	"context"
	"errors"
	"log/slog"
	"math/rand"
	"sort"
	"strings"
	"sync"
	"time"

	pb "hadconnect/simulator/gen/telemetryv1"
	"hadconnect/simulator/internal/physio"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/timestamppb"
)

var (
	ErrUnknownDevice   = errors.New("unknown device")
	ErrUnknownScenario = errors.New("unknown scenario")
)

// DeviceInfo is a device as discovered from telemetry.
type DeviceInfo struct {
	ID, PatientID, Token, Type string
}

// Stream is the device side of StreamVitals.
type Stream interface {
	Send(*pb.DeviceMessage) error
	Recv() (*pb.DeviceCommand, error)
	CloseSend() error
}

// Conn abstracts the telemetry client.
type Conn interface {
	ListDevices(ctx context.Context) ([]DeviceInfo, error)
	Open(ctx context.Context, d DeviceInfo) (Stream, error)
}

// Config tunes the manager.
type Config struct {
	SamplingInterval time.Duration                 // default 1 s
	RetryDelay       time.Duration                 // reconnect delay after a transient error, default 2 s
	Pathology        func(patientID string) string // from seed.json; may be nil
	DefaultScenario  func(patientID string) string // from seed.json; may be nil
}

// Status is the public view of a device (HTTP control API).
type Status struct {
	DeviceID   string         `json:"deviceId"`
	PatientID  string         `json:"patientId"`
	Pathology  string         `json:"pathology"`
	Scenario   string         `json:"scenario"`
	Streaming  bool           `json:"streaming"`
	SamplingMs int64          `json:"samplingMs"`
	Thresholds *pb.Thresholds `json:"-"`
}

type device struct {
	info      DeviceInfo
	pathology string
	cancel    context.CancelFunc

	mu            sync.Mutex
	scenario      string
	scenarioStart time.Time
	fallPending   bool
	connected     bool
	interval      time.Duration
	thresholds    *pb.Thresholds
	vitals        physio.Vitals
	rng           *rand.Rand
}

// Manager owns the device goroutines.
type Manager struct {
	conn Conn
	cfg  Config
	log  *slog.Logger

	mu      sync.Mutex
	devices map[string]*device
	revoked map[string]bool // rejected by telemetry with PERMISSION_DENIED/UNAUTHENTICATED: never restarted
}

func NewManager(conn Conn, cfg Config, log *slog.Logger) *Manager {
	if cfg.SamplingInterval <= 0 {
		cfg.SamplingInterval = time.Second
	}
	if cfg.RetryDelay <= 0 {
		cfg.RetryDelay = 2 * time.Second
	}
	return &Manager{conn: conn, cfg: cfg, log: log, devices: map[string]*device{}, revoked: map[string]bool{}}
}

// Run discovers devices every interval until ctx ends.
func (m *Manager) Run(ctx context.Context, every time.Duration) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		if err := m.Discover(ctx); err != nil && ctx.Err() == nil {
			m.log.Warn("device discovery failed", "err", err.Error())
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

func (m *Manager) pathologyOf(d DeviceInfo) string {
	if m.cfg.Pathology != nil {
		if p := m.cfg.Pathology(d.PatientID); p != "" {
			return p
		}
	}
	if strings.Contains(strings.ToLower(d.Type), "gluco") {
		return "DIABETES_T2"
	}
	return "GENERIC"
}

// Discover syncs running devices with telemetry's active device list.
func (m *Manager) Discover(ctx context.Context) error {
	list, err := m.conn.ListDevices(ctx)
	if err != nil {
		return err
	}
	seen := map[string]bool{}
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, info := range list {
		seen[info.ID] = true
		if _, running := m.devices[info.ID]; running || m.revoked[info.ID] || info.Token == "" {
			continue
		}
		scenario := "stable"
		if m.cfg.DefaultScenario != nil {
			if s := m.cfg.DefaultScenario(info.PatientID); physio.Valid(s) {
				scenario = s
			}
		}
		path := m.pathologyOf(info)
		dctx, cancel := context.WithCancel(ctx)
		d := &device{
			info: info, pathology: path, cancel: cancel,
			scenario: scenario, scenarioStart: time.Now(), fallPending: scenario == "fall",
			interval: m.cfg.SamplingInterval, thresholds: &pb.Thresholds{},
			vitals: physio.Initial(path), rng: rand.New(rand.NewSource(time.Now().UnixNano())),
		}
		m.devices[info.ID] = d
		m.log.Info("device discovered, starting", "device_id", info.ID, "patient_id", info.PatientID, "pathology", path, "scenario", scenario)
		go m.runDevice(dctx, d)
	}
	for id, d := range m.devices {
		if !seen[id] {
			m.log.Info("device no longer active, stopping", "device_id", id)
			d.cancel()
			delete(m.devices, id)
		}
	}
	return nil
}

// Devices returns the managed devices sorted by id.
func (m *Manager) Devices() []Status {
	m.mu.Lock()
	ds := make([]*device, 0, len(m.devices))
	for _, d := range m.devices {
		ds = append(ds, d)
	}
	m.mu.Unlock()
	out := make([]Status, 0, len(ds))
	for _, d := range ds {
		d.mu.Lock()
		out = append(out, Status{
			DeviceID: d.info.ID, PatientID: d.info.PatientID, Pathology: d.pathology, Scenario: d.scenario,
			Streaming: d.connected && d.scenario != "silent", SamplingMs: d.interval.Milliseconds(),
			Thresholds: proto.Clone(d.thresholds).(*pb.Thresholds),
		})
		d.mu.Unlock()
	}
	sort.Slice(out, func(i, j int) bool { return out[i].DeviceID < out[j].DeviceID })
	return out
}

// SetScenario switches a device's scenario.
func (m *Manager) SetScenario(deviceID, scenario string) error {
	m.mu.Lock()
	d, ok := m.devices[deviceID]
	m.mu.Unlock()
	if !ok {
		return ErrUnknownDevice
	}
	if !physio.Valid(scenario) {
		return ErrUnknownScenario
	}
	d.mu.Lock()
	d.scenario, d.scenarioStart, d.fallPending = scenario, time.Now(), scenario == "fall"
	d.mu.Unlock()
	m.log.Info("scenario changed", "device_id", deviceID, "scenario", scenario)
	return nil
}

func (m *Manager) revoke(d *device, err error) {
	m.mu.Lock()
	m.revoked[d.info.ID] = true
	if cur, ok := m.devices[d.info.ID]; ok && cur == d {
		delete(m.devices, d.info.ID)
	}
	m.mu.Unlock()
	d.cancel()
	m.log.Warn("device rejected by telemetry, stopped permanently", "device_id", d.info.ID, "err", err.Error())
}

func (m *Manager) runDevice(ctx context.Context, d *device) {
	for {
		err := m.streamOnce(ctx, d)
		d.mu.Lock()
		d.connected = false
		d.mu.Unlock()
		if ctx.Err() != nil {
			return
		}
		switch status.Code(err) {
		case codes.PermissionDenied, codes.Unauthenticated:
			m.revoke(d, err)
			return
		}
		m.log.Warn("device stream interrupted, reconnecting", "device_id", d.info.ID, "err", errString(err))
		select {
		case <-ctx.Done():
			return
		case <-time.After(m.cfg.RetryDelay):
		}
	}
}

func errString(err error) string {
	if err == nil {
		return "stream closed"
	}
	return err.Error()
}

// streamOnce runs one StreamVitals session; it returns the terminal error.
func (m *Manager) streamOnce(parent context.Context, d *device) error {
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	st, err := m.conn.Open(ctx, d.info)
	if err != nil {
		return err
	}
	d.mu.Lock()
	d.connected = true
	d.mu.Unlock()

	recvErr := make(chan error, 1)
	go func() {
		for {
			cmd, err := st.Recv()
			if err != nil {
				recvErr <- err
				return
			}
			m.apply(d, cmd)
		}
	}()

	timer := time.NewTimer(0)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			_ = st.CloseSend()
			return ctx.Err()
		case err := <-recvErr:
			return err
		case <-timer.C:
		}
		msgs, interval := m.nextMessages(d)
		for _, msg := range msgs {
			if err := st.Send(msg); err != nil {
				// the real status arrives on Recv
				select {
				case rerr := <-recvErr:
					return rerr
				case <-time.After(2 * time.Second):
					return err
				}
			}
		}
		timer.Reset(interval)
	}
}

// nextMessages advances the simulation by one tick.
func (m *Manager) nextMessages(d *device) ([]*pb.DeviceMessage, time.Duration) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.scenario == "silent" {
		return nil, d.interval
	}
	now := time.Now()
	var out []*pb.DeviceMessage
	if d.fallPending {
		d.fallPending = false
		out = append(out, &pb.DeviceMessage{Payload: &pb.DeviceMessage_Fall{Fall: &pb.FallEvent{
			DeviceId: d.info.ID, Ts: timestamppb.New(now), MovementAfter: false}}})
	}
	d.vitals = physio.Next(d.vitals, d.pathology, d.scenario, now.Sub(d.scenarioStart), d.rng)
	v := d.vitals
	s := &pb.VitalSample{
		DeviceId: d.info.ID, Ts: timestamppb.New(now),
		HeartRate: round1(v.HR), RespRate: round1(v.RR), Spo2: round1(v.SpO2), OnOxygen: v.OnOxygen,
		SystolicBp: round1(v.SBP), Temperature: round1(v.Temp), Consciousness: pb.Consciousness_ALERT,
	}
	if v.CVPU {
		s.Consciousness = pb.Consciousness_CVPU
	}
	if v.HasGlucose {
		s.GlucoseGL = proto.Float64(float64(int(v.Glucose*100+0.5)) / 100)
	}
	out = append(out, &pb.DeviceMessage{Payload: &pb.DeviceMessage_Sample{Sample: s}})
	return out, d.interval
}

func round1(v float64) float64 { return float64(int(v*10+0.5)) / 10 }

func (m *Manager) apply(d *device, cmd *pb.DeviceCommand) {
	d.mu.Lock()
	defer d.mu.Unlock()
	switch c := cmd.GetCmd().(type) {
	case *pb.DeviceCommand_SetThresholds:
		d.thresholds = proto.Clone(c.SetThresholds).(*pb.Thresholds)
		m.log.Info("thresholds received", "device_id", d.info.ID, "spo2_low", c.SetThresholds.GetSpo2Low(),
			"hr_high", c.SetThresholds.GetHrHigh(), "hr_low", c.SetThresholds.GetHrLow())
	case *pb.DeviceCommand_SetSamplingMs:
		ms := c.SetSamplingMs
		if ms < 200 {
			ms = 200
		} else if ms > 60000 {
			ms = 60000
		}
		d.interval = time.Duration(ms) * time.Millisecond
		m.log.Info("sampling rate changed", "device_id", d.info.ID, "sampling_ms", ms)
	case *pb.DeviceCommand_Ping:
		// liveness probe from the center: nothing to do, the next sample answers it
	}
}
