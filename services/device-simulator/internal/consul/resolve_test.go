package consul

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestResolveFallsBackWhenConsulDown(t *testing.T) {
	r := NewResolver("http://127.0.0.1:1") // nothing listens there
	if got := r.Resolve(context.Background(), "telemetry", "telemetry:50051"); got != "telemetry:50051" {
		t.Fatalf("got %s", got)
	}
	if got := NewResolver("").Resolve(context.Background(), "telemetry", "telemetry:50051"); got != "telemetry:50051" {
		t.Fatalf("no consul: got %s", got)
	}
}

func TestResolveUsesPassingInstanceAndCaches(t *testing.T) {
	calls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.URL.Path != "/v1/health/service/telemetry" || r.URL.Query().Get("passing") != "true" {
			t.Errorf("unexpected request %s", r.URL)
		}
		w.Write([]byte(`[{"Node":{"Address":"10.0.0.1"},"Service":{"Address":"abc123","Port":50051}}]`))
	}))
	defer srv.Close()
	r := NewResolver(srv.URL)
	for i := 0; i < 3; i++ {
		if got := r.Resolve(context.Background(), "telemetry", "telemetry:50051"); got != "abc123:50051" {
			t.Fatalf("got %s", got)
		}
	}
	if calls != 1 {
		t.Fatalf("cache not used: %d calls", calls)
	}
}

func TestResolveNoPassingInstanceFallsBack(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write([]byte(`[]`)) }))
	defer srv.Close()
	if got := NewResolver(srv.URL).Resolve(context.Background(), "telemetry", "telemetry:50051"); got != "telemetry:50051" {
		t.Fatalf("got %s", got)
	}
}
