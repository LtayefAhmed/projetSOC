// Package consul self-registers the service in Consul. Registration runs in the
// background, retries every 5 s and never blocks or crashes startup.
package consul

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"time"
)

// Check is a Consul agent check definition.
type Check struct {
	HTTP                           string `json:",omitempty"`
	GRPC                           string `json:",omitempty"`
	GRPCUseTLS                     bool   `json:",omitempty"`
	Interval                       string
	Timeout                        string `json:",omitempty"`
	DeregisterCriticalServiceAfter string
}

// Registration is the agent/service/register payload.
type Registration struct {
	Name    string
	ID      string
	Address string
	Port    int
	Tags    []string
	Check   Check
}

var client = &http.Client{Timeout: 3 * time.Second}

func register(ctx context.Context, addr string, reg Registration) error {
	body, _ := json.Marshal(reg)
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, strings.TrimRight(addr, "/")+"/v1/agent/service/register", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode/100 != 2 {
		return fmt.Errorf("consul register: HTTP %d", resp.StatusCode)
	}
	return nil
}

// RegisterLoop registers reg until ctx ends: every 5 s until the first success,
// then every 30 s (idempotent PUT, survives a Consul restart).
func RegisterLoop(ctx context.Context, addr string, reg Registration, log *slog.Logger) {
	if addr == "" {
		log.Warn("CONSUL_HTTP_ADDR not set, service discovery registration disabled")
		return
	}
	registered := false
	for {
		err := register(ctx, addr, reg)
		switch {
		case err != nil:
			if registered {
				log.Warn("consul re-registration failed", "err", err.Error())
			} else {
				log.Warn("consul registration failed, retrying in 5s", "err", err.Error())
			}
			registered = false
		case !registered:
			log.Info("registered in consul", "service_id", reg.ID, "address", reg.Address, "port", reg.Port)
			registered = true
		}
		wait := 5 * time.Second
		if registered {
			wait = 30 * time.Second
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
	}
}

// Deregister removes the service (best effort, 2 s).
func Deregister(addr, id string) {
	if addr == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, strings.TrimRight(addr, "/")+"/v1/agent/service/deregister/"+id, nil)
	if err != nil {
		return
	}
	if resp, err := client.Do(req); err == nil {
		resp.Body.Close()
	}
}
