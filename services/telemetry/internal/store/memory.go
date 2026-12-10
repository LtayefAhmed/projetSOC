package store

import (
	"context"
	"sort"
	"sync"

	pb "hadconnect/telemetry/gen/telemetryv1"

	"google.golang.org/protobuf/proto"
)

// Memory is an in-memory Store used by tests and when DATABASE_URL is unset.
type Memory struct {
	mu      sync.Mutex
	devices map[string]Device
	alerts  map[int64]*pb.Alert
	events  []*pb.Alert
	nextID  int64
	nextSeq int64
}

func NewMemory() *Memory {
	return &Memory{devices: map[string]Device{}, alerts: map[int64]*pb.Alert{}}
}

func cloneDev(d Device) Device {
	if d.Thresholds != nil {
		d.Thresholds = proto.Clone(d.Thresholds).(*pb.Thresholds)
	}
	return d
}

func (m *Memory) InsertDeviceIfAbsent(_ context.Context, d Device) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, ok := m.devices[d.ID]; !ok {
		m.devices[d.ID] = cloneDev(d)
	}
	return nil
}

func (m *Memory) ProvisionDevice(_ context.Context, d Device) (Device, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, ex := range m.devices {
		if d.IdempotencyKey != "" && ex.IdempotencyKey == d.IdempotencyKey {
			if ex.PatientID != d.PatientID {
				return Device{}, false, ErrKeyConflict
			}
			return cloneDev(ex), false, nil
		}
	}
	m.devices[d.ID] = cloneDev(d)
	return cloneDev(d), true, nil
}

func (m *Memory) GetDevice(_ context.Context, id string) (Device, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	d, ok := m.devices[id]
	if !ok {
		return Device{}, ErrNotFound
	}
	return cloneDev(d), nil
}

func (m *Memory) GetDeviceByTokenHash(_ context.Context, hash string) (Device, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, d := range m.devices {
		if d.TokenHash == hash {
			return cloneDev(d), nil
		}
	}
	return Device{}, ErrNotFound
}

func (m *Memory) ListDevices(_ context.Context, activeOnly bool) ([]Device, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := []Device{}
	for _, d := range m.devices {
		if activeOnly && d.Status != pb.DeviceStatus_ACTIVE {
			continue
		}
		out = append(out, cloneDev(d))
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out, nil
}

func (m *Memory) SetDeviceStatus(_ context.Context, id string, st pb.DeviceStatus) (Device, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	d, ok := m.devices[id]
	if !ok {
		return Device{}, ErrNotFound
	}
	d.Status = st
	m.devices[id] = d
	return cloneDev(d), nil
}

func (m *Memory) UpdateThresholds(_ context.Context, id string, th *pb.Thresholds) (Device, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	d, ok := m.devices[id]
	if !ok {
		return Device{}, ErrNotFound
	}
	d.Thresholds = proto.Clone(th).(*pb.Thresholds)
	m.devices[id] = d
	return cloneDev(d), nil
}

func (m *Memory) appendEvent(a *pb.Alert) *pb.Alert {
	m.nextSeq++
	a.EventSeq = m.nextSeq
	snap := proto.Clone(a).(*pb.Alert)
	m.events = append(m.events, snap)
	return proto.Clone(snap).(*pb.Alert)
}

func (m *Memory) CreateAlert(_ context.Context, a *pb.Alert) (*pb.Alert, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	a = proto.Clone(a).(*pb.Alert)
	m.nextID++
	a.AlertId = m.nextID
	a.Status = pb.AlertStatus_OPEN
	out := m.appendEvent(a)
	m.alerts[a.AlertId] = a
	return out, nil
}

func (m *Memory) AcknowledgeAlert(_ context.Context, alertID int64, userID string) (*pb.Alert, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	a, ok := m.alerts[alertID]
	if !ok {
		return nil, false, ErrNotFound
	}
	if a.Status != pb.AlertStatus_OPEN {
		return proto.Clone(a).(*pb.Alert), false, nil
	}
	a.Status = pb.AlertStatus_ACKNOWLEDGED
	a.AcknowledgedBy = userID
	return m.appendEvent(a), true, nil
}

func (m *Memory) AlertEventsSince(_ context.Context, seq int64) ([]*pb.Alert, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := []*pb.Alert{}
	for _, e := range m.events {
		if e.EventSeq > seq {
			out = append(out, proto.Clone(e).(*pb.Alert))
		}
	}
	return out, nil
}

func (m *Memory) Close() {}
