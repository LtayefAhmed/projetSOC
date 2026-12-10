package logx

import (
	"bytes"
	"context"
	"encoding/json"
	"strings"
	"testing"
)

func lines(t *testing.T, b *bytes.Buffer) []map[string]any {
	t.Helper()
	var out []map[string]any
	for _, l := range strings.Split(strings.TrimSpace(b.String()), "\n") {
		if strings.Count(l, `"request_id"`) != 1 {
			t.Fatalf("want exactly one request_id: %s", l)
		}
		m := map[string]any{}
		if err := json.Unmarshal([]byte(l), &m); err != nil {
			t.Fatal(err)
		}
		out = append(out, m)
	}
	return out
}

func TestEveryLineHasOneRequestID(t *testing.T) {
	var b bytes.Buffer
	log := New(&b, "device-simulator", "info")
	log.Info("background")
	From(WithRequestID(context.Background(), "abc"), log).Info("with ctx id")
	log.InfoContext(WithRequestID(context.Background(), "ctx-id"), "info context")
	log.Info("explicit", "request_id", "xyz")
	ls := lines(t, &b)
	want := []string{"-", "abc", "ctx-id", "xyz"}
	for i, l := range ls {
		if l["request_id"] != want[i] || l["service"] != "device-simulator" || l["ts"] == nil || l["level"] != "info" || l["msg"] == nil {
			t.Fatalf("line %d: %v", i, l)
		}
	}
}
