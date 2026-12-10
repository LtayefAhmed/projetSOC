// Package logx provides JSON logging (ts, level, service, request_id, msg) and
// x-request-id propagation for gRPC.
package logx

import (
	"context"
	"io"
	"log/slog"
	"strings"

	"github.com/google/uuid"
	"google.golang.org/grpc"
	"google.golang.org/grpc/metadata"
)

const Header = "x-request-id"

type ctxKey struct{}

// New returns a JSON logger with the shared field names.
func New(w io.Writer, service, level string) *slog.Logger {
	var lv slog.Level
	switch strings.ToLower(level) {
	case "debug":
		lv = slog.LevelDebug
	case "warn":
		lv = slog.LevelWarn
	case "error":
		lv = slog.LevelError
	default:
		lv = slog.LevelInfo
	}
	h := slog.NewJSONHandler(w, &slog.HandlerOptions{Level: lv, ReplaceAttr: func(groups []string, a slog.Attr) slog.Attr {
		if len(groups) == 0 {
			switch a.Key {
			case slog.TimeKey:
				a.Key = "ts"
			case slog.LevelKey:
				a.Value = slog.StringValue(strings.ToLower(a.Value.String()))
			}
		}
		return a
	}})
	return slog.New(ridHandler{Handler: h}).With("service", service)
}

// ridHandler guarantees exactly one request_id per line: the one attached with
// With/attrs if any, else the id in ctx, else "-".
type ridHandler struct {
	slog.Handler
	has bool
}

func hasRID(as []slog.Attr) bool {
	for _, a := range as {
		if a.Key == "request_id" {
			return true
		}
	}
	return false
}

func (h ridHandler) WithAttrs(as []slog.Attr) slog.Handler {
	return ridHandler{Handler: h.Handler.WithAttrs(as), has: h.has || hasRID(as)}
}

func (h ridHandler) WithGroup(name string) slog.Handler {
	return ridHandler{Handler: h.Handler.WithGroup(name), has: h.has}
}

func (h ridHandler) Handle(ctx context.Context, r slog.Record) error {
	if !h.has {
		found := false
		r.Attrs(func(a slog.Attr) bool {
			if a.Key == "request_id" {
				found = true
				return false
			}
			return true
		})
		if !found {
			id := RequestID(ctx)
			if id == "" {
				id = "-"
			}
			r.AddAttrs(slog.String("request_id", id))
		}
	}
	return h.Handler.Handle(ctx, r)
}

// WithRequestID stores the id in ctx.
func WithRequestID(ctx context.Context, id string) context.Context {
	return context.WithValue(ctx, ctxKey{}, id)
}

// RequestID returns the id stored in ctx ("" if none).
func RequestID(ctx context.Context) string {
	id, _ := ctx.Value(ctxKey{}).(string)
	return id
}

// From returns base enriched with the request id of ctx.
func From(ctx context.Context, base *slog.Logger) *slog.Logger {
	if id := RequestID(ctx); id != "" {
		return base.With("request_id", id)
	}
	return base
}

func fromMD(ctx context.Context) context.Context {
	id := ""
	if md, ok := metadata.FromIncomingContext(ctx); ok {
		if v := md.Get(Header); len(v) > 0 && v[0] != "" {
			id = v[0]
		}
	}
	if id == "" {
		id = uuid.NewString()
	}
	_ = grpc.SetHeader(ctx, metadata.Pairs(Header, id))
	return WithRequestID(ctx, id)
}

// UnaryInterceptor attaches/generates x-request-id and logs failed calls.
func UnaryInterceptor(base *slog.Logger) grpc.UnaryServerInterceptor {
	return func(ctx context.Context, req any, info *grpc.UnaryServerInfo, handler grpc.UnaryHandler) (any, error) {
		ctx = fromMD(ctx)
		resp, err := handler(ctx, req)
		if err != nil {
			From(ctx, base).Warn("rpc failed", "method", info.FullMethod, "err", err.Error())
		}
		return resp, err
	}
}

type wrapped struct {
	grpc.ServerStream
	ctx context.Context
}

func (w wrapped) Context() context.Context { return w.ctx }

// StreamInterceptor attaches/generates x-request-id for streams.
func StreamInterceptor() grpc.StreamServerInterceptor {
	return func(srv any, ss grpc.ServerStream, info *grpc.StreamServerInfo, handler grpc.StreamHandler) error {
		return handler(srv, wrapped{ServerStream: ss, ctx: fromMD(ss.Context())})
	}
}
