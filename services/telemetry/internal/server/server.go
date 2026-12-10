// Package server implements hadconnect.telemetry.v1.TelemetryService.
package server

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"io"
	"log/slog"
	"sync"
	"time"

	pb "hadconnect/telemetry/gen/telemetryv1"
	"hadconnect/telemetry/internal/alerts"
	"hadconnect/telemetry/internal/logx"
	"hadconnect/telemetry/internal/news2"
	"hadconnect/telemetry/internal/store"

	"github.com/google/uuid"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/timestamppb"
)

const (
	tokenHeader       = "x-device-token"
	subscriberBuffer  = 256
	defaultVitalsGap  = 2 * time.Second
	sampleLogInterval = 30 * time.Second
)

// Config tunes the server.
type Config struct {
	// TokenSecret derives provisioned device tokens: token = HMAC(secret, device_id).
	// Only the SHA-256 hash of a token is persisted.
	TokenSecret []byte
	// SeedTokens maps seeded device IDs to their fixed tokens from seed.json.
	SeedTokens map[string]string
	// VitalsThrottle is the minimum gap between two snapshots of one patient per subscriber.
	VitalsThrottle time.Duration
}

// Server is the TelemetryService implementation.
type Server struct {
	pb.UnimplementedTelemetryServiceServer

	st  store.Store
	eng *alerts.Engine
	cfg Config
	log *slog.Logger

	// emitMu serialises alert writes + publication so that live events are
	// published in event_seq order.
	emitMu    sync.Mutex
	alertSubs map[chan *pb.Alert]struct{}
	subsMu    sync.Mutex

	devMu   sync.Mutex
	devices map[string]store.Device  // cache of devices with an open stream
	streams map[string]*deviceStream // open stream per device

	vitMu     sync.Mutex
	latest    map[string]*pb.VitalsSnapshot // by patient
	vitalSubs map[*vitalSub]struct{}
}

type deviceStream struct {
	cmds chan *pb.DeviceCommand
	kill chan error
	once sync.Once
}

func (d *deviceStream) close(err error) {
	d.once.Do(func() { d.kill <- err })
}

type vitalSub struct {
	filter map[string]bool // empty = all
	ch     chan *pb.VitalsSnapshot
}

// New builds a server.
func New(st store.Store, eng *alerts.Engine, cfg Config, log *slog.Logger) *Server {
	if cfg.VitalsThrottle == 0 {
		cfg.VitalsThrottle = defaultVitalsGap
	}
	if cfg.SeedTokens == nil {
		cfg.SeedTokens = map[string]string{}
	}
	return &Server{
		st: st, eng: eng, cfg: cfg, log: log,
		alertSubs: map[chan *pb.Alert]struct{}{},
		devices:   map[string]store.Device{},
		streams:   map[string]*deviceStream{},
		latest:    map[string]*pb.VitalsSnapshot{},
		vitalSubs: map[*vitalSub]struct{}{},
	}
}

// Register attaches the service to a gRPC server.
func (s *Server) Register(g *grpc.Server) { pb.RegisterTelemetryServiceServer(g, s) }

// HashToken is the persisted form of a device token.
func HashToken(tok string) string {
	h := sha256.Sum256([]byte(tok))
	return hex.EncodeToString(h[:])
}

func (s *Server) tokenFor(deviceID string) string {
	if t, ok := s.cfg.SeedTokens[deviceID]; ok {
		return t
	}
	m := hmac.New(sha256.New, s.cfg.TokenSecret)
	m.Write([]byte(deviceID))
	return "dt_" + base64.RawURLEncoding.EncodeToString(m.Sum(nil))
}

func (s *Server) toProto(d store.Device, withToken bool) *pb.Device {
	out := &pb.Device{DeviceId: d.ID, PatientId: d.PatientID, DeviceType: d.Type, Thresholds: d.Thresholds, Status: d.Status}
	if out.Thresholds == nil {
		out.Thresholds = &pb.Thresholds{}
	}
	if withToken {
		out.DeviceToken = s.tokenFor(d.ID)
	}
	return out
}

func storeErr(err error, what string) error {
	switch {
	case errors.Is(err, store.ErrNotFound):
		return status.Errorf(codes.NotFound, "%s not found", what)
	case errors.Is(err, store.ErrKeyConflict):
		return status.Error(codes.FailedPrecondition, err.Error())
	case errors.Is(err, context.Canceled), errors.Is(err, context.DeadlineExceeded):
		return status.FromContextError(err).Err()
	default:
		return status.Errorf(codes.Unavailable, "storage error: %v", err)
	}
}

// ---------------------------------------------------------------- devices

func (s *Server) ProvisionDevice(ctx context.Context, req *pb.ProvisionDeviceRequest) (*pb.Device, error) {
	if req.GetPatientId() == "" || req.GetIdempotencyKey() == "" {
		return nil, status.Error(codes.InvalidArgument, "patient_id and idempotency_key are required")
	}
	typ := req.GetDeviceType()
	if typ == "" {
		typ = "multi-sensor"
	}
	th := req.GetThresholds()
	if th == nil {
		th = &pb.Thresholds{}
	}
	id := uuid.NewString()
	d, created, err := s.st.ProvisionDevice(ctx, store.Device{
		ID: id, PatientID: req.PatientId, Type: typ, TokenHash: HashToken(s.tokenFor(id)),
		Thresholds: th, Status: pb.DeviceStatus_ACTIVE, IdempotencyKey: req.IdempotencyKey,
	})
	if err != nil {
		return nil, storeErr(err, "device")
	}
	logx.From(ctx, s.log).Info("device provisioned", "device_id", d.ID, "patient_id", d.PatientID, "created", created)
	return s.toProto(d, true), nil
}

func (s *Server) DecommissionDevice(ctx context.Context, req *pb.DecommissionDeviceRequest) (*pb.Device, error) {
	d, err := s.st.SetDeviceStatus(ctx, req.GetDeviceId(), pb.DeviceStatus_DECOMMISSIONED)
	if err != nil {
		return nil, storeErr(err, "device")
	}
	s.devMu.Lock()
	delete(s.devices, d.ID)
	if ds, ok := s.streams[d.ID]; ok {
		ds.close(status.Error(codes.PermissionDenied, "device decommissioned"))
	}
	s.devMu.Unlock()
	s.eng.Forget(d.ID)
	logx.From(ctx, s.log).Info("device decommissioned", "device_id", d.ID, "patient_id", d.PatientID)
	return s.toProto(d, false), nil
}

func (s *Server) ListDevices(ctx context.Context, req *pb.ListDevicesRequest) (*pb.ListDevicesResponse, error) {
	ds, err := s.st.ListDevices(ctx, req.GetActiveOnly())
	if err != nil {
		return nil, storeErr(err, "devices")
	}
	out := &pb.ListDevicesResponse{Devices: make([]*pb.Device, 0, len(ds))}
	for _, d := range ds {
		out.Devices = append(out.Devices, s.toProto(d, true))
	}
	return out, nil
}

func (s *Server) UpdateThresholds(ctx context.Context, req *pb.UpdateThresholdsRequest) (*pb.Device, error) {
	if req.GetThresholds() == nil {
		return nil, status.Error(codes.InvalidArgument, "thresholds required")
	}
	d, err := s.st.UpdateThresholds(ctx, req.GetDeviceId(), req.GetThresholds())
	if err != nil {
		return nil, storeErr(err, "device")
	}
	s.devMu.Lock()
	if _, ok := s.devices[d.ID]; ok {
		s.devices[d.ID] = d
	}
	if ds, ok := s.streams[d.ID]; ok {
		select {
		case ds.cmds <- &pb.DeviceCommand{Cmd: &pb.DeviceCommand_SetThresholds{SetThresholds: proto.Clone(d.Thresholds).(*pb.Thresholds)}}:
		default:
			s.log.Warn("device command buffer full, command dropped", "device_id", d.ID)
		}
	}
	s.devMu.Unlock()
	return s.toProto(d, false), nil
}

// ---------------------------------------------------------------- device stream

func (s *Server) StreamVitals(stream pb.TelemetryService_StreamVitalsServer) error {
	ctx := stream.Context()
	log := logx.From(ctx, s.log)
	md, _ := metadata.FromIncomingContext(ctx)
	toks := md.Get(tokenHeader)
	if len(toks) == 0 || toks[0] == "" {
		return status.Error(codes.Unauthenticated, "missing x-device-token")
	}
	dev, err := s.st.GetDeviceByTokenHash(ctx, HashToken(toks[0]))
	if errors.Is(err, store.ErrNotFound) {
		return status.Error(codes.Unauthenticated, "unknown device token")
	}
	if err != nil {
		return storeErr(err, "device")
	}
	if dev.Status != pb.DeviceStatus_ACTIVE {
		return status.Error(codes.PermissionDenied, "device decommissioned")
	}

	ds := &deviceStream{cmds: make(chan *pb.DeviceCommand, 16), kill: make(chan error, 1)}
	s.devMu.Lock()
	if old, ok := s.streams[dev.ID]; ok {
		old.close(status.Error(codes.Aborted, "superseded by a newer stream"))
	}
	s.streams[dev.ID] = ds
	s.devices[dev.ID] = dev
	s.devMu.Unlock()
	defer func() {
		s.devMu.Lock()
		if s.streams[dev.ID] == ds {
			delete(s.streams, dev.ID)
			delete(s.devices, dev.ID)
		}
		s.devMu.Unlock()
	}()
	// Re-check after registration: a decommission racing with the open must win.
	if cur, err := s.st.GetDevice(ctx, dev.ID); err == nil && cur.Status != pb.DeviceStatus_ACTIVE {
		return status.Error(codes.PermissionDenied, "device decommissioned")
	}
	log.Info("device stream opened", "device_id", dev.ID, "patient_id", dev.PatientID)
	s.eng.Touch(time.Now(), s.alertDevice(dev))

	recvErr := make(chan error, 1)
	go func() {
		var lastLog time.Time
		for {
			msg, err := stream.Recv()
			if err != nil {
				recvErr <- err
				return
			}
			s.handleMessage(ctx, dev.ID, msg, &lastLog)
		}
	}()

	for {
		select {
		case err := <-ds.kill:
			log.Info("device stream closed by server", "device_id", dev.ID, "reason", err.Error())
			return err
		case err := <-recvErr:
			if err == io.EOF || status.Code(err) == codes.Canceled {
				log.Info("device stream ended", "device_id", dev.ID)
				return nil
			}
			log.Info("device stream error", "device_id", dev.ID, "err", err.Error())
			return err
		case cmd := <-ds.cmds:
			if err := stream.Send(cmd); err != nil {
				return err
			}
		case <-ctx.Done():
			return status.FromContextError(ctx.Err()).Err()
		}
	}
}

func (s *Server) alertDevice(d store.Device) alerts.Device {
	return alerts.Device{DeviceID: d.ID, PatientID: d.PatientID, Thresholds: d.Thresholds}
}

func (s *Server) currentDevice(id string) (store.Device, bool) {
	s.devMu.Lock()
	defer s.devMu.Unlock()
	d, ok := s.devices[id]
	return d, ok
}

func (s *Server) handleMessage(ctx context.Context, deviceID string, msg *pb.DeviceMessage, lastLog *time.Time) {
	dev, ok := s.currentDevice(deviceID)
	if !ok {
		return // decommissioned meanwhile
	}
	ad := s.alertDevice(dev)
	now := time.Now()
	var raised []*pb.Alert
	switch p := msg.GetPayload().(type) {
	case *pb.DeviceMessage_Sample:
		sample := proto.Clone(p.Sample).(*pb.VitalSample)
		sample.DeviceId = dev.ID // never trust the payload's device id
		if sample.Ts == nil {
			sample.Ts = timestamppb.New(now)
		}
		total, risk, breakdown := news2.Score(sample)
		snap := &pb.VitalsSnapshot{PatientId: dev.PatientID, DeviceId: dev.ID, Sample: sample,
			News2: &pb.News2{Total: int32(total), Risk: risk, Breakdown: toInt32(breakdown)}}
		s.publishVitals(snap)
		raised = s.eng.Evaluate(now, ad, sample)
		if now.Sub(*lastLog) >= sampleLogInterval {
			*lastLog = now
			logx.From(ctx, s.log).Info("vitals sample", "device_id", dev.ID, "patient_id", dev.PatientID,
				"hr", sample.HeartRate, "spo2", sample.Spo2, "news2", total, "risk", risk.String())
		}
	case *pb.DeviceMessage_Heartbeat:
		s.eng.Touch(now, ad)
	case *pb.DeviceMessage_Fall:
		raised = s.eng.OnFall(now, ad, p.Fall.GetMovementAfter())
	}
	for _, a := range raised {
		if _, err := s.emitAlert(ctx, a); err != nil {
			logx.From(ctx, s.log).Error("persist alert failed", "err", err.Error(), "type", a.Type.String())
		}
	}
}

func toInt32(m map[string]int) map[string]int32 {
	out := make(map[string]int32, len(m))
	for k, v := range m {
		out[k] = int32(v)
	}
	return out
}

// RunSilentChecker raises DEVICE_SILENT alerts every second until ctx ends.
func (s *Server) RunSilentChecker(ctx context.Context) {
	t := time.NewTicker(time.Second)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-t.C:
			for _, a := range s.eng.CheckSilent(now) {
				if _, err := s.emitAlert(ctx, a); err != nil {
					s.log.Error("persist silent alert failed", "err", err.Error())
				}
			}
		}
	}
}

// ---------------------------------------------------------------- vitals

func (s *Server) publishVitals(snap *pb.VitalsSnapshot) {
	s.vitMu.Lock()
	defer s.vitMu.Unlock()
	s.latest[snap.PatientId] = snap
	for sub := range s.vitalSubs {
		if len(sub.filter) > 0 && !sub.filter[snap.PatientId] {
			continue
		}
		select {
		case sub.ch <- snap:
		default: // vitals are lossy by design; the throttle keeps only the newest anyway
		}
	}
}

func (s *Server) vitalSubscribers() int {
	s.vitMu.Lock()
	defer s.vitMu.Unlock()
	return len(s.vitalSubs)
}

func (s *Server) openStreams(deviceID string) int {
	s.devMu.Lock()
	defer s.devMu.Unlock()
	if _, ok := s.streams[deviceID]; ok {
		return 1
	}
	return 0
}

func (s *Server) GetLatestVitals(_ context.Context, req *pb.GetLatestVitalsRequest) (*pb.VitalsSnapshot, error) {
	s.vitMu.Lock()
	snap, ok := s.latest[req.GetPatientId()]
	s.vitMu.Unlock()
	if !ok {
		return nil, status.Error(codes.NotFound, "no vitals for this patient yet")
	}
	return snap, nil
}

func (s *Server) SubscribeVitals(req *pb.SubscribeVitalsRequest, stream pb.TelemetryService_SubscribeVitalsServer) error {
	sub := &vitalSub{filter: map[string]bool{}, ch: make(chan *pb.VitalsSnapshot, subscriberBuffer)}
	for _, p := range req.GetPatientIds() {
		sub.filter[p] = true
	}
	s.vitMu.Lock()
	initial := []*pb.VitalsSnapshot{}
	for p, snap := range s.latest {
		if len(sub.filter) == 0 || sub.filter[p] {
			initial = append(initial, snap)
		}
	}
	s.vitalSubs[sub] = struct{}{}
	s.vitMu.Unlock()
	defer func() {
		s.vitMu.Lock()
		delete(s.vitalSubs, sub)
		s.vitMu.Unlock()
	}()

	lastSent := map[string]time.Time{}
	pending := map[string]*pb.VitalsSnapshot{}
	send := func(snap *pb.VitalsSnapshot, now time.Time) error {
		lastSent[snap.PatientId] = now
		delete(pending, snap.PatientId)
		return stream.Send(snap)
	}
	for _, snap := range initial {
		if err := send(snap, time.Now()); err != nil {
			return err
		}
	}
	tick := time.NewTicker(s.cfg.VitalsThrottle / 4)
	defer tick.Stop()
	for {
		select {
		case <-stream.Context().Done():
			return nil
		case snap := <-sub.ch:
			now := time.Now()
			if now.Sub(lastSent[snap.PatientId]) >= s.cfg.VitalsThrottle {
				if err := send(snap, now); err != nil {
					return err
				}
			} else {
				pending[snap.PatientId] = snap // trailing edge: newest wins
			}
		case now := <-tick.C:
			for p, snap := range pending {
				if now.Sub(lastSent[p]) >= s.cfg.VitalsThrottle {
					if err := send(snap, now); err != nil {
						return err
					}
				}
			}
		}
	}
}

// ---------------------------------------------------------------- alerts

// emitAlert persists a new alert and publishes its creation event.
func (s *Server) emitAlert(ctx context.Context, a *pb.Alert) (*pb.Alert, error) {
	s.emitMu.Lock()
	defer s.emitMu.Unlock()
	created, err := s.st.CreateAlert(ctx, a)
	if err != nil {
		return nil, err
	}
	logx.From(ctx, s.log).Info("alert raised", "alert_id", created.AlertId, "event_seq", created.EventSeq,
		"type", created.Type.String(), "patient_id", created.PatientId, "detail", created.Detail)
	s.publishAlert(created)
	return created, nil
}

func (s *Server) publishAlert(a *pb.Alert) {
	s.subsMu.Lock()
	defer s.subsMu.Unlock()
	for ch := range s.alertSubs {
		select {
		case ch <- a:
		default:
			// Slow consumer: drop it; it reconnects with its last event_seq and loses nothing.
			delete(s.alertSubs, ch)
			close(ch)
		}
	}
}

func (s *Server) AcknowledgeAlert(ctx context.Context, req *pb.AcknowledgeAlertRequest) (*pb.Alert, error) {
	if req.GetAlertId() <= 0 {
		return nil, status.Error(codes.InvalidArgument, "alert_id required")
	}
	user := req.GetUserId()
	if user == "" {
		if md, ok := metadata.FromIncomingContext(ctx); ok && len(md.Get("x-user-id")) > 0 {
			user = md.Get("x-user-id")[0]
		}
	}
	if user == "" {
		return nil, status.Error(codes.InvalidArgument, "user_id required")
	}
	s.emitMu.Lock()
	defer s.emitMu.Unlock()
	a, changed, err := s.st.AcknowledgeAlert(ctx, req.AlertId, user)
	if err != nil {
		return nil, storeErr(err, "alert")
	}
	if changed {
		logx.From(ctx, s.log).Info("alert acknowledged", "alert_id", a.AlertId, "event_seq", a.EventSeq, "by", user)
		s.publishAlert(a)
	}
	return a, nil
}

func (s *Server) SubscribeAlerts(req *pb.SubscribeAlertsRequest, stream pb.TelemetryService_SubscribeAlertsServer) error {
	ctx := stream.Context()
	// Register first, then replay: anything committed after registration is in ch,
	// anything before is in the replay; duplicates are skipped by event_seq.
	ch := make(chan *pb.Alert, subscriberBuffer)
	s.subsMu.Lock()
	s.alertSubs[ch] = struct{}{}
	s.subsMu.Unlock()
	defer func() {
		s.subsMu.Lock()
		if _, ok := s.alertSubs[ch]; ok {
			delete(s.alertSubs, ch)
			close(ch)
		}
		s.subsMu.Unlock()
	}()

	cursor := req.GetSinceEventSeq()
	past, err := s.st.AlertEventsSince(ctx, cursor)
	if err != nil {
		return storeErr(err, "alert events")
	}
	for _, a := range past {
		if err := stream.Send(a); err != nil {
			return err
		}
		cursor = a.EventSeq
	}
	logx.From(ctx, s.log).Info("alert subscriber attached", "since_event_seq", req.GetSinceEventSeq(), "replayed", len(past))
	for {
		select {
		case <-ctx.Done():
			return nil
		case a, ok := <-ch:
			if !ok {
				return status.Error(codes.ResourceExhausted, "subscriber too slow; resubscribe with since_event_seq")
			}
			if a.EventSeq <= cursor {
				continue
			}
			if err := stream.Send(a); err != nil {
				return err
			}
			cursor = a.EventSeq
		}
	}
}
