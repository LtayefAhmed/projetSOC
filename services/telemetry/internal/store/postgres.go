package store

import (
	"context"
	"errors"
	"fmt"
	"time"

	pb "hadconnect/telemetry/gen/telemetryv1"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"google.golang.org/protobuf/proto"
)

const schema = `
CREATE TABLE IF NOT EXISTS devices (
  device_id        TEXT PRIMARY KEY,
  patient_id       TEXT NOT NULL,
  device_type      TEXT NOT NULL,
  token_hash       TEXT NOT NULL UNIQUE,
  spo2_low         DOUBLE PRECISION NOT NULL DEFAULT 0,
  hr_high          DOUBLE PRECISION NOT NULL DEFAULT 0,
  hr_low           DOUBLE PRECISION NOT NULL DEFAULT 0,
  glucose_low_g_l  DOUBLE PRECISION NOT NULL DEFAULT 0,
  status           SMALLINT NOT NULL,
  idempotency_key  TEXT UNIQUE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS devices_patient_idx ON devices(patient_id);
CREATE TABLE IF NOT EXISTS alerts (
  alert_id         BIGSERIAL PRIMARY KEY,
  patient_id       TEXT NOT NULL,
  device_id        TEXT NOT NULL,
  type             SMALLINT NOT NULL,
  status           SMALLINT NOT NULL,
  raised_at        TIMESTAMPTZ NOT NULL,
  acknowledged_by  TEXT,
  acknowledged_at  TIMESTAMPTZ,
  snapshot         BYTEA NOT NULL
);
CREATE INDEX IF NOT EXISTS alerts_patient_idx ON alerts(patient_id, raised_at DESC);
CREATE TABLE IF NOT EXISTS alert_events (
  event_seq   BIGSERIAL PRIMARY KEY,
  alert_id    BIGINT NOT NULL REFERENCES alerts(alert_id),
  status      SMALLINT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  snapshot    BYTEA NOT NULL
);
`

// Postgres is the pgx-backed Store.
type Postgres struct{ pool *pgxpool.Pool }

// OpenPostgres connects (retrying until ctx expires) and creates the schema.
func OpenPostgres(ctx context.Context, url string) (*Postgres, error) {
	cfg, err := pgxpool.ParseConfig(url)
	if err != nil {
		return nil, err
	}
	cfg.MaxConns = 10
	var pool *pgxpool.Pool
	for {
		pool, err = pgxpool.NewWithConfig(ctx, cfg)
		if err == nil {
			if err = pool.Ping(ctx); err == nil {
				break
			}
			pool.Close()
		}
		select {
		case <-ctx.Done():
			return nil, fmt.Errorf("postgres unreachable: %w", err)
		case <-time.After(2 * time.Second):
		}
	}
	if _, err := pool.Exec(ctx, schema); err != nil {
		pool.Close()
		return nil, fmt.Errorf("create schema: %w", err)
	}
	return &Postgres{pool: pool}, nil
}

func (p *Postgres) Close() { p.pool.Close() }

const devCols = `device_id, patient_id, device_type, token_hash, spo2_low, hr_high, hr_low, glucose_low_g_l, status, COALESCE(idempotency_key,'')`

func scanDev(row pgx.Row) (Device, error) {
	var d Device
	th := &pb.Thresholds{}
	var st int16
	err := row.Scan(&d.ID, &d.PatientID, &d.Type, &d.TokenHash, &th.Spo2Low, &th.HrHigh, &th.HrLow, &th.GlucoseLowGL, &st, &d.IdempotencyKey)
	if errors.Is(err, pgx.ErrNoRows) {
		return Device{}, ErrNotFound
	}
	d.Thresholds = th
	d.Status = pb.DeviceStatus(st)
	return d, err
}

func nullable(s string) any {
	if s == "" {
		return nil
	}
	return s
}

func (p *Postgres) InsertDeviceIfAbsent(ctx context.Context, d Device) error {
	th := d.Thresholds
	if th == nil {
		th = &pb.Thresholds{}
	}
	_, err := p.pool.Exec(ctx, `INSERT INTO devices (device_id, patient_id, device_type, token_hash, spo2_low, hr_high, hr_low, glucose_low_g_l, status, idempotency_key)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING`,
		d.ID, d.PatientID, d.Type, d.TokenHash, th.Spo2Low, th.HrHigh, th.HrLow, th.GlucoseLowGL, int16(d.Status), nullable(d.IdempotencyKey))
	return err
}

func (p *Postgres) ProvisionDevice(ctx context.Context, d Device) (Device, bool, error) {
	th := d.Thresholds
	if th == nil {
		th = &pb.Thresholds{}
	}
	tag, err := p.pool.Exec(ctx, `INSERT INTO devices (device_id, patient_id, device_type, token_hash, spo2_low, hr_high, hr_low, glucose_low_g_l, status, idempotency_key)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (idempotency_key) DO NOTHING`,
		d.ID, d.PatientID, d.Type, d.TokenHash, th.Spo2Low, th.HrHigh, th.HrLow, th.GlucoseLowGL, int16(d.Status), nullable(d.IdempotencyKey))
	if err != nil {
		return Device{}, false, err
	}
	if tag.RowsAffected() == 1 {
		out, err := p.GetDevice(ctx, d.ID)
		return out, true, err
	}
	ex, err := scanDev(p.pool.QueryRow(ctx, `SELECT `+devCols+` FROM devices WHERE idempotency_key=$1`, d.IdempotencyKey))
	if err != nil {
		return Device{}, false, err
	}
	if ex.PatientID != d.PatientID {
		return Device{}, false, ErrKeyConflict
	}
	return ex, false, nil
}

func (p *Postgres) GetDevice(ctx context.Context, id string) (Device, error) {
	return scanDev(p.pool.QueryRow(ctx, `SELECT `+devCols+` FROM devices WHERE device_id=$1`, id))
}

func (p *Postgres) GetDeviceByTokenHash(ctx context.Context, hash string) (Device, error) {
	return scanDev(p.pool.QueryRow(ctx, `SELECT `+devCols+` FROM devices WHERE token_hash=$1`, hash))
}

func (p *Postgres) ListDevices(ctx context.Context, activeOnly bool) ([]Device, error) {
	q := `SELECT ` + devCols + ` FROM devices`
	if activeOnly {
		q += fmt.Sprintf(` WHERE status=%d`, int16(pb.DeviceStatus_ACTIVE))
	}
	rows, err := p.pool.Query(ctx, q+` ORDER BY device_id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Device{}
	for rows.Next() {
		d, err := scanDev(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

func (p *Postgres) SetDeviceStatus(ctx context.Context, id string, st pb.DeviceStatus) (Device, error) {
	return scanDev(p.pool.QueryRow(ctx, `UPDATE devices SET status=$2, updated_at=now() WHERE device_id=$1 RETURNING `+devCols, id, int16(st)))
}

func (p *Postgres) UpdateThresholds(ctx context.Context, id string, th *pb.Thresholds) (Device, error) {
	return scanDev(p.pool.QueryRow(ctx, `UPDATE devices SET spo2_low=$2, hr_high=$3, hr_low=$4, glucose_low_g_l=$5, updated_at=now()
		WHERE device_id=$1 RETURNING `+devCols, id, th.GetSpo2Low(), th.GetHrHigh(), th.GetHrLow(), th.GetGlucoseLowGL()))
}

// appendEvent inserts an alert_events row for a (snapshot already holding the new
// status), sets a.EventSeq and rewrites the alert's own snapshot.
func appendEvent(ctx context.Context, tx pgx.Tx, a *pb.Alert) error {
	if err := tx.QueryRow(ctx, `SELECT nextval(pg_get_serial_sequence('alert_events','event_seq'))`).Scan(&a.EventSeq); err != nil {
		return err
	}
	snap, err := proto.Marshal(a)
	if err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO alert_events (event_seq, alert_id, status, snapshot) VALUES ($1,$2,$3,$4)`,
		a.EventSeq, a.AlertId, int16(a.Status), snap); err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `UPDATE alerts SET snapshot=$2 WHERE alert_id=$1`, a.AlertId, snap)
	return err
}

func (p *Postgres) CreateAlert(ctx context.Context, in *pb.Alert) (*pb.Alert, error) {
	a := proto.Clone(in).(*pb.Alert)
	a.Status = pb.AlertStatus_OPEN
	err := pgx.BeginFunc(ctx, p.pool, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `INSERT INTO alerts (patient_id, device_id, type, status, raised_at, snapshot)
			VALUES ($1,$2,$3,$4,$5,'') RETURNING alert_id`,
			a.PatientId, a.DeviceId, int16(a.Type), int16(a.Status), a.RaisedAt.AsTime()).Scan(&a.AlertId); err != nil {
			return err
		}
		return appendEvent(ctx, tx, a)
	})
	if err != nil {
		return nil, err
	}
	return a, nil
}

func (p *Postgres) AcknowledgeAlert(ctx context.Context, alertID int64, userID string) (*pb.Alert, bool, error) {
	var out *pb.Alert
	changed := false
	err := pgx.BeginFunc(ctx, p.pool, func(tx pgx.Tx) error {
		var snap []byte
		err := tx.QueryRow(ctx, `SELECT snapshot FROM alerts WHERE alert_id=$1 FOR UPDATE`, alertID).Scan(&snap)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		a := &pb.Alert{}
		if err := proto.Unmarshal(snap, a); err != nil {
			return err
		}
		out = a
		if a.Status != pb.AlertStatus_OPEN {
			return nil
		}
		a.Status = pb.AlertStatus_ACKNOWLEDGED
		a.AcknowledgedBy = userID
		if _, err := tx.Exec(ctx, `UPDATE alerts SET status=$2, acknowledged_by=$3, acknowledged_at=now() WHERE alert_id=$1`,
			alertID, int16(a.Status), userID); err != nil {
			return err
		}
		changed = true
		return appendEvent(ctx, tx, a)
	})
	if err != nil {
		return nil, false, err
	}
	return out, changed, nil
}

func (p *Postgres) AlertEventsSince(ctx context.Context, seq int64) ([]*pb.Alert, error) {
	rows, err := p.pool.Query(ctx, `SELECT snapshot FROM alert_events WHERE event_seq > $1 ORDER BY event_seq`, seq)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []*pb.Alert{}
	for rows.Next() {
		var snap []byte
		if err := rows.Scan(&snap); err != nil {
			return nil, err
		}
		a := &pb.Alert{}
		if err := proto.Unmarshal(snap, a); err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}
