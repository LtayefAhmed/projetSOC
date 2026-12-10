package consul

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"
)

// Resolver looks up healthy instances in Consul (cached 10 s) and falls back
// to a Docker DNS name when Consul is unreachable or has no passing instance.
type Resolver struct {
	Addr string // Consul HTTP address; empty = always fallback
	TTL  time.Duration

	mu    sync.Mutex
	cache map[string]cached
}

type cached struct {
	addr string
	at   time.Time
}

func NewResolver(addr string) *Resolver {
	return &Resolver{Addr: addr, TTL: 10 * time.Second, cache: map[string]cached{}}
}

// Resolve returns "host:port" for service name, or fallback.
func (r *Resolver) Resolve(ctx context.Context, name, fallback string) string {
	if r.Addr == "" {
		return fallback
	}
	r.mu.Lock()
	if c, ok := r.cache[name]; ok && time.Since(c.at) < r.TTL {
		r.mu.Unlock()
		return c.addr
	}
	r.mu.Unlock()
	addr, err := r.lookup(ctx, name)
	if err != nil || addr == "" {
		return fallback
	}
	r.mu.Lock()
	r.cache[name] = cached{addr: addr, at: time.Now()}
	r.mu.Unlock()
	return addr
}

func (r *Resolver) lookup(ctx context.Context, name string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(r.Addr, "/")+"/v1/health/service/"+name+"?passing=true", nil)
	if err != nil {
		return "", err
	}
	resp, err := client.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return "", fmt.Errorf("consul: HTTP %d", resp.StatusCode)
	}
	var entries []struct {
		Node    struct{ Address string }
		Service struct {
			Address string
			Port    int
		}
	}
	if err := json.NewDecoder(resp.Body).Decode(&entries); err != nil {
		return "", err
	}
	for _, e := range entries {
		host := e.Service.Address
		if host == "" {
			host = e.Node.Address
		}
		if host != "" && e.Service.Port > 0 {
			return fmt.Sprintf("%s:%d", host, e.Service.Port), nil
		}
	}
	return "", nil
}
