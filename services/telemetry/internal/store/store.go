// Package store persists devices, alerts and the alert event log.
//
// Alert events are the replay unit of SubscribeAlerts: every creation or
// status change of an alert appends one event with a new, strictly increasing
// event_seq and a full snapshot of the alert at that moment.
package store

import (
	"context"
	"errors"

	pb "hadconnect/telemetry/gen/telemetryv1"
)

var (
	ErrNotFound    = errors.New("not found")
	ErrKeyConflict = errors.New("idempotency key reused with a different patient")
)

// Device is the persisted device record. The plaintext token is never stored.
type Device struct {
	ID             string
	PatientID      string
	Type           string
	TokenHash      string
	Thresholds     *pb.Thresholds
	Status         pb.DeviceStatus
	IdempotencyKey string
}

// Store is implemented by the Postgres store and the in-memory store (tests, no DATABASE_URL).
type Store interface {
	// InsertDeviceIfAbsent inserts d unless a device with the same ID exists (seeding).
	InsertDeviceIfAbsent(ctx context.Context, d Device) error
	// ProvisionDevice returns the device already provisioned under d.IdempotencyKey,
	// or inserts d. created reports whether d was inserted.
	ProvisionDevice(ctx context.Context, d Device) (out Device, created bool, err error)
	GetDevice(ctx context.Context, id string) (Device, error)
	GetDeviceByTokenHash(ctx context.Context, hash string) (Device, error)
	ListDevices(ctx context.Context, activeOnly bool) ([]Device, error)
	SetDeviceStatus(ctx context.Context, id string, st pb.DeviceStatus) (Device, error)
	UpdateThresholds(ctx context.Context, id string, th *pb.Thresholds) (Device, error)

	// CreateAlert stores a new OPEN alert and its creation event; returns the
	// alert with alert_id and event_seq filled.
	CreateAlert(ctx context.Context, a *pb.Alert) (*pb.Alert, error)
	// AcknowledgeAlert moves an OPEN alert to ACKNOWLEDGED and appends an event.
	// If the alert is not OPEN it is returned unchanged with changed=false.
	AcknowledgeAlert(ctx context.Context, alertID int64, userID string) (a *pb.Alert, changed bool, err error)
	// AlertEventsSince returns event snapshots with event_seq > seq, ascending.
	AlertEventsSince(ctx context.Context, seq int64) ([]*pb.Alert, error)
	Close()
}
