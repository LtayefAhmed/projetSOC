package control

import (
	"crypto/rand"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"io"
	"log/slog"
	"math/big"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"hadconnect/simulator/internal/devices"

	"github.com/golang-jwt/jwt/v5"
)

type fakeSim struct{ scenario map[string]string }

func (f *fakeSim) Devices() []devices.Status {
	out := []devices.Status{}
	for id, s := range f.scenario {
		out = append(out, devices.Status{DeviceID: id, PatientID: "p-" + id, Scenario: s, Streaming: true})
	}
	return out
}

func (f *fakeSim) SetScenario(id, s string) error {
	if _, ok := f.scenario[id]; !ok {
		return devices.ErrUnknownDevice
	}
	if s != "stable" && s != "sepsis" {
		return devices.ErrUnknownScenario
	}
	f.scenario[id] = s
	return nil
}

func newServer(auth Authenticator) (*httptest.Server, *fakeSim) {
	sim := &fakeSim{scenario: map[string]string{"d1": "stable"}}
	return httptest.NewServer(NewHandler(sim, auth, slog.New(slog.NewTextHandler(io.Discard, nil)))), sim
}

func do(t *testing.T, method, url, body string, hdr map[string]string) (*http.Response, string) {
	t.Helper()
	req, _ := http.NewRequest(method, url, strings.NewReader(body))
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	return resp, string(b)
}

func TestHealthIsOpen(t *testing.T) {
	srv, _ := newServer(DevAuth{})
	defer srv.Close()
	resp, body := do(t, "GET", srv.URL+"/health", "", nil)
	if resp.StatusCode != 200 || !strings.Contains(body, `"status":"UP"`) {
		t.Fatalf("health: %d %s", resp.StatusCode, body)
	}
}

func TestDevModeAuth(t *testing.T) {
	srv, sim := newServer(DevAuth{})
	defer srv.Close()
	url := srv.URL + "/api/v1/sim/devices/d1/scenario"
	coord := map[string]string{"X-User-Id": "c1", "X-User-Roles": "coordinator", "Content-Type": "application/json"}

	if resp, body := do(t, "GET", srv.URL+"/api/v1/sim/devices", "", nil); resp.StatusCode != 401 ||
		resp.Header.Get("Content-Type") != "application/problem+json" {
		t.Fatalf("anonymous GET: %d %s", resp.StatusCode, body)
	}
	// The device list maps every device to a patient and its scenario: demo-operator data only.
	for _, role := range []string{"patient", "caregiver", "nurse", "doctor"} {
		for _, path := range []string{"/api/v1/sim/devices", "/api/v1/sim/scenarios"} {
			if resp, _ := do(t, "GET", srv.URL+path, "", map[string]string{"X-User-Roles": role}); resp.StatusCode != 403 {
				t.Fatalf("%s GET %s: %d, want 403", role, path, resp.StatusCode)
			}
		}
	}
	if resp, body := do(t, "GET", srv.URL+"/api/v1/sim/devices", "", coord); resp.StatusCode != 200 || !strings.Contains(body, `"deviceId":"d1"`) {
		t.Fatalf("coordinator GET devices: %d %s", resp.StatusCode, body)
	}
	if resp, body := do(t, "GET", srv.URL+"/api/v1/sim/scenarios", "", map[string]string{"X-User-Roles": "admin"}); resp.StatusCode != 200 || !strings.Contains(body, "copd_desaturation") {
		t.Fatalf("admin scenarios: %d %s", resp.StatusCode, body)
	}
	if resp, _ := do(t, "POST", url, `{"scenario":"sepsis"}`, map[string]string{"X-User-Roles": "nurse,doctor"}); resp.StatusCode != 403 {
		t.Fatalf("nurse POST: %d", resp.StatusCode)
	}
	resp, body := do(t, "POST", url, `{"scenario":"sepsis"}`, coord)
	if resp.StatusCode != 200 || sim.scenario["d1"] != "sepsis" || !strings.Contains(body, `"scenario":"sepsis"`) {
		t.Fatalf("coordinator POST: %d %s", resp.StatusCode, body)
	}
	if resp, _ := do(t, "POST", url, `{"scenario":"stable"}`, map[string]string{"X-User-Roles": "admin"}); resp.StatusCode != 200 {
		t.Fatalf("admin POST: %d", resp.StatusCode)
	}
	if resp, _ := do(t, "POST", srv.URL+"/api/v1/sim/devices/nope/scenario", `{"scenario":"stable"}`, coord); resp.StatusCode != 404 {
		t.Fatalf("unknown device: %d", resp.StatusCode)
	}
	if resp, _ := do(t, "POST", url, `{"scenario":"zombie"}`, coord); resp.StatusCode != 400 {
		t.Fatalf("unknown scenario: %d", resp.StatusCode)
	}
	if resp, _ := do(t, "POST", url, `not json`, coord); resp.StatusCode != 400 {
		t.Fatalf("bad json: %d", resp.StatusCode)
	}
	resp, _ = do(t, "GET", srv.URL+"/health", "", map[string]string{"X-Request-ID": "abc-123"})
	if resp.Header.Get("X-Request-ID") != "abc-123" {
		t.Fatalf("request id not echoed: %q", resp.Header.Get("X-Request-ID"))
	}
}

// ---- keycloak mode

const issuer = "http://localhost:8081/realms/had-connect"

func jwksServer(t *testing.T, key *rsa.PrivateKey, kid string) *httptest.Server {
	t.Helper()
	n := base64.RawURLEncoding.EncodeToString(key.N.Bytes())
	e := base64.RawURLEncoding.EncodeToString(big.NewInt(int64(key.E)).Bytes())
	body, _ := json.Marshal(map[string]any{"keys": []map[string]string{{"kty": "RSA", "kid": kid, "use": "sig", "alg": "RS256", "n": n, "e": e}}})
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.Write(body) }))
}

func token(t *testing.T, key *rsa.PrivateKey, kid, iss string, roles []string, exp time.Time) string {
	t.Helper()
	tok := jwt.NewWithClaims(jwt.SigningMethodRS256, jwt.MapClaims{
		"iss": iss, "sub": "user-1", "preferred_username": "coordinator1", "exp": exp.Unix(), "iat": time.Now().Unix(),
		"realm_access": map[string]any{"roles": roles},
	})
	tok.Header["kid"] = kid
	s, err := tok.SignedString(key)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func TestKeycloakModeAuth(t *testing.T) {
	key, _ := rsa.GenerateKey(rand.Reader, 2048)
	other, _ := rsa.GenerateKey(rand.Reader, 2048)
	jwks := jwksServer(t, key, "k1")
	defer jwks.Close()
	srv, _ := newServer(NewJWTAuth(jwks.URL, issuer))
	defer srv.Close()
	url := srv.URL + "/api/v1/sim/devices/d1/scenario"
	bearer := func(s string) map[string]string { return map[string]string{"Authorization": "Bearer " + s} }
	future := time.Now().Add(5 * time.Minute)

	cases := []struct {
		name string
		hdr  map[string]string
		want int
	}{
		{"valid coordinator", bearer(token(t, key, "k1", issuer, []string{"coordinator"}, future)), 200},
		{"valid nurse", bearer(token(t, key, "k1", issuer, []string{"nurse"}, future)), 403},
		{"wrong issuer", bearer(token(t, key, "k1", "http://evil/realms/had-connect", []string{"admin"}, future)), 401},
		{"expired", bearer(token(t, key, "k1", issuer, []string{"admin"}, time.Now().Add(-time.Minute))), 401},
		{"bad signature", bearer(token(t, other, "k1", issuer, []string{"admin"}, future)), 401},
		{"unknown kid", bearer(token(t, other, "k9", issuer, []string{"admin"}, future)), 401},
		{"no token", nil, 401},
		{"dev headers ignored", map[string]string{"X-User-Roles": "admin"}, 401},
	}
	for _, c := range cases {
		resp, body := do(t, "POST", url, `{"scenario":"sepsis"}`, c.hdr)
		if resp.StatusCode != c.want {
			t.Errorf("%s: got %d want %d (%s)", c.name, resp.StatusCode, c.want, body)
		}
	}
	// HS256 token signed with the public modulus as secret must be refused (alg confusion)
	hs := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{"iss": issuer, "exp": future.Unix(), "realm_access": map[string]any{"roles": []string{"admin"}}})
	hs.Header["kid"] = "k1"
	s, _ := hs.SignedString(key.N.Bytes())
	if resp, _ := do(t, "POST", url, `{"scenario":"sepsis"}`, bearer(s)); resp.StatusCode != 401 {
		t.Errorf("HS256: got %d", resp.StatusCode)
	}
}
