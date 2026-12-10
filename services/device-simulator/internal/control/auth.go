package control

import (
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

// Principal is the authenticated caller.
type Principal struct {
	UserID string
	Roles  []string
}

func (p Principal) Has(roles ...string) bool {
	for _, r := range p.Roles {
		for _, want := range roles {
			if r == want {
				return true
			}
		}
	}
	return false
}

var errUnauthenticated = errors.New("authentication required")

// Authenticator resolves the caller of a request.
type Authenticator interface {
	Authenticate(r *http.Request) (Principal, error)
}

// DevAuth trusts X-User-Id / X-User-Roles (AUTH_MODE=dev only).
type DevAuth struct{}

func (DevAuth) Authenticate(r *http.Request) (Principal, error) {
	var roles []string
	for _, r := range strings.Split(r.Header.Get("X-User-Roles"), ",") {
		if r = strings.TrimSpace(r); r != "" {
			roles = append(roles, r)
		}
	}
	if len(roles) == 0 {
		return Principal{}, errUnauthenticated
	}
	return Principal{UserID: r.Header.Get("X-User-Id"), Roles: roles}, nil
}

// JWTAuth validates Keycloak RS256 bearer tokens against a JWKS endpoint.
type JWTAuth struct {
	issuer string
	jwks   *jwksCache
}

func NewJWTAuth(jwksURL, issuer string) *JWTAuth {
	return &JWTAuth{issuer: issuer, jwks: &jwksCache{url: jwksURL, client: &http.Client{Timeout: 5 * time.Second}}}
}

type claims struct {
	jwt.RegisteredClaims
	PreferredUsername string `json:"preferred_username"`
	RealmAccess       struct {
		Roles []string `json:"roles"`
	} `json:"realm_access"`
}

func (a *JWTAuth) Authenticate(r *http.Request) (Principal, error) {
	h := r.Header.Get("Authorization")
	if !strings.HasPrefix(h, "Bearer ") {
		return Principal{}, errUnauthenticated
	}
	var c claims
	_, err := jwt.ParseWithClaims(strings.TrimPrefix(h, "Bearer "), &c, func(t *jwt.Token) (any, error) {
		kid, _ := t.Header["kid"].(string)
		return a.jwks.key(kid)
	}, jwt.WithValidMethods([]string{"RS256"}), jwt.WithIssuer(a.issuer), jwt.WithExpirationRequired(), jwt.WithLeeway(30*time.Second))
	if err != nil {
		return Principal{}, fmt.Errorf("invalid token: %w", err)
	}
	user := c.Subject
	if c.PreferredUsername != "" {
		user = c.PreferredUsername
	}
	return Principal{UserID: user, Roles: c.RealmAccess.Roles}, nil
}

type jwksCache struct {
	url    string
	client *http.Client

	mu      sync.Mutex
	keys    map[string]*rsa.PublicKey
	fetched time.Time
}

func (j *jwksCache) key(kid string) (*rsa.PublicKey, error) {
	j.mu.Lock()
	defer j.mu.Unlock()
	if k, ok := j.keys[kid]; ok && time.Since(j.fetched) < 10*time.Minute {
		return k, nil
	}
	// refresh on unknown kid / expiry, at most every 10 s
	if time.Since(j.fetched) > 10*time.Second || j.keys == nil {
		if err := j.refresh(); err != nil {
			if k, ok := j.keys[kid]; ok {
				return k, nil // keep serving the last known key if Keycloak is briefly down
			}
			return nil, err
		}
	}
	if k, ok := j.keys[kid]; ok {
		return k, nil
	}
	return nil, fmt.Errorf("unknown signing key %q", kid)
}

func (j *jwksCache) refresh() error {
	resp, err := j.client.Get(j.url)
	if err != nil {
		return fmt.Errorf("jwks fetch: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return fmt.Errorf("jwks fetch: HTTP %d", resp.StatusCode)
	}
	var doc struct {
		Keys []struct {
			Kty, Kid, Use, N, E string
		} `json:"keys"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&doc); err != nil {
		return fmt.Errorf("jwks decode: %w", err)
	}
	keys := map[string]*rsa.PublicKey{}
	for _, k := range doc.Keys {
		if k.Kty != "RSA" || (k.Use != "" && k.Use != "sig") {
			continue
		}
		n, err1 := base64.RawURLEncoding.DecodeString(k.N)
		e, err2 := base64.RawURLEncoding.DecodeString(k.E)
		if err1 != nil || err2 != nil {
			continue
		}
		keys[k.Kid] = &rsa.PublicKey{N: new(big.Int).SetBytes(n), E: int(new(big.Int).SetBytes(e).Int64())}
	}
	j.keys, j.fetched = keys, time.Now()
	return nil
}
