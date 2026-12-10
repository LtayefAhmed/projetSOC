CREATE TABLE IF NOT EXISTS wards (
  id        TEXT PRIMARY KEY,
  name      TEXT NOT NULL,
  capacity  INT  NOT NULL
);

CREATE TABLE IF NOT EXISTS virtual_beds (
  id          TEXT PRIMARY KEY,
  ward_id     TEXT NOT NULL REFERENCES wards(id),
  number      INT  NOT NULL,
  patient_id  TEXT,
  UNIQUE (ward_id, number)
);

CREATE TABLE IF NOT EXISTS admissions (
  id            UUID PRIMARY KEY,
  patient_id    TEXT NOT NULL,
  ward_id       TEXT NOT NULL REFERENCES wards(id),
  bed_number    INT  NOT NULL,
  device_id     TEXT,
  workflow_id   TEXT UNIQUE,
  status        TEXT NOT NULL,
  admitted_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  discharged_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS admissions_one_active_per_patient ON admissions(patient_id) WHERE status = 'ACTIVE';

CREATE TABLE IF NOT EXISTS alerts (
  alert_id          BIGINT PRIMARY KEY,
  patient_id        TEXT NOT NULL,
  device_id         TEXT NOT NULL,
  type              TEXT NOT NULL,
  status            TEXT NOT NULL,
  raised_at         TIMESTAMPTZ NOT NULL,
  news2_total       INT,
  detail            TEXT NOT NULL DEFAULT '',
  acknowledged_by   TEXT,
  escalation_level  INT NOT NULL DEFAULT 0,
  ward_id           TEXT
);
CREATE INDEX IF NOT EXISTS alerts_patient ON alerts(patient_id);

CREATE TABLE IF NOT EXISTS intervention_sheets (
  id               UUID PRIMARY KEY,
  alert_id         TEXT UNIQUE NOT NULL,
  patient_id       TEXT NOT NULL,
  level            INT  NOT NULL,
  alert_type       TEXT NOT NULL,
  news2_total      INT,
  coverage_status  TEXT NOT NULL,
  actions          JSONB NOT NULL,
  summary          TEXT NOT NULL,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS feed_cursor (
  name      TEXT PRIMARY KEY,
  last_seq  BIGINT NOT NULL
);
