// Package control exposes the simulator's HTTP control API.
package control

import (
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"time"

	"hadconnect/simulator/internal/devices"
	"hadconnect/simulator/internal/logx"
	"hadconnect/simulator/internal/physio"

	"github.com/google/uuid"
)

// Sim is what the API needs from the device manager.
type Sim interface {
	Devices() []devices.Status
	SetScenario(deviceID, scenario string) error
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

// problem writes an RFC 9457 problem document.
func problem(w http.ResponseWriter, r *http.Request, code int, detail string) {
	w.Header().Set("Content-Type", "application/problem+json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"type": "about:blank", "title": http.StatusText(code), "status": code, "detail": detail, "instance": r.URL.Path,
	})
}

// NewHandler builds the router:
//
//	GET  /health                                  open
//	GET  /api/v1/sim/devices                      coordinator or admin
//	GET  /api/v1/sim/scenarios                    coordinator or admin
//	POST /api/v1/sim/devices/{deviceId}/scenario  coordinator or admin
//
// Every route is for the demo operator: the device list maps each device to a patient
// and its scripted scenario, which patients, caregivers and ward staff must not see.
func NewHandler(sim Sim, auth Authenticator, log *slog.Logger) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, 200, map[string]string{"status": "UP"})
	})

	operators := []string{"coordinator", "admin"}
	authed := func(roles []string, h http.HandlerFunc) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			p, err := auth.Authenticate(r)
			if err != nil {
				w.Header().Set("WWW-Authenticate", "Bearer")
				problem(w, r, http.StatusUnauthorized, err.Error())
				return
			}
			if len(roles) > 0 && !p.Has(roles...) {
				problem(w, r, http.StatusForbidden, "requires role coordinator or admin")
				return
			}
			h(w, r)
		}
	}

	mux.HandleFunc("GET /api/v1/sim/devices", authed(operators, func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, 200, sim.Devices())
	}))
	mux.HandleFunc("GET /api/v1/sim/scenarios", authed(operators, func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, 200, physio.Scenarios)
	}))
	mux.HandleFunc("POST /api/v1/sim/devices/{deviceId}/scenario", authed(operators, func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Scenario string `json:"scenario"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body); err != nil {
			problem(w, r, http.StatusBadRequest, "body must be {\"scenario\": \"...\"}")
			return
		}
		id := r.PathValue("deviceId")
		switch err := sim.SetScenario(id, body.Scenario); {
		case errors.Is(err, devices.ErrUnknownDevice):
			problem(w, r, http.StatusNotFound, "device "+id+" is not managed by the simulator")
			return
		case errors.Is(err, devices.ErrUnknownScenario):
			problem(w, r, http.StatusBadRequest, "unknown scenario "+body.Scenario)
			return
		case err != nil:
			problem(w, r, http.StatusInternalServerError, err.Error())
			return
		}
		log.InfoContext(r.Context(), "scenario set via API", "device_id", id, "scenario", body.Scenario)
		for _, d := range sim.Devices() {
			if d.DeviceID == id {
				writeJSON(w, 200, d)
				return
			}
		}
		writeJSON(w, 200, map[string]string{"deviceId": id, "scenario": body.Scenario})
	}))

	return requestID(mux, log)
}

type recorder struct {
	http.ResponseWriter
	code int
}

func (r *recorder) WriteHeader(c int) { r.code = c; r.ResponseWriter.WriteHeader(c) }

// requestID propagates X-Request-ID (generated if absent) and logs each API call.
func requestID(next http.Handler, log *slog.Logger) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id := r.Header.Get("X-Request-ID")
		if id == "" {
			id = uuid.NewString()
		}
		w.Header().Set("X-Request-ID", id)
		r = r.WithContext(logx.WithRequestID(r.Context(), id))
		rec := &recorder{ResponseWriter: w, code: 200}
		start := time.Now()
		next.ServeHTTP(rec, r)
		if r.URL.Path != "/health" {
			log.Info("http request", "request_id", id, "method", r.Method, "path", r.URL.Path, "status", rec.code,
				"duration_ms", time.Since(start).Milliseconds())
		}
	})
}
