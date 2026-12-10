package news2

import (
	"testing"

	pb "hadconnect/telemetry/gen/telemetryv1"
)

// normal returns a sample scoring 0 on every parameter.
func normal() *pb.VitalSample {
	return &pb.VitalSample{
		HeartRate: 70, RespRate: 16, Spo2: 98, OnOxygen: false,
		SystolicBp: 120, Temperature: 37.0, Consciousness: pb.Consciousness_ALERT,
	}
}

func TestBands(t *testing.T) {
	type tc struct {
		name  string
		key   string
		mut   func(s *pb.VitalSample)
		score int
	}
	var cases []tc
	add := func(key string, val float64, score int, set func(s *pb.VitalSample, v float64)) {
		v := val
		cases = append(cases, tc{name: key, key: key, score: score, mut: func(s *pb.VitalSample) { set(s, v) }})
	}
	resp := func(s *pb.VitalSample, v float64) { s.RespRate = v }
	for _, c := range [][2]float64{{8, 3}, {9, 1}, {11, 1}, {12, 0}, {20, 0}, {21, 2}, {24, 2}, {25, 3}} {
		add("resp_rate", c[0], int(c[1]), resp)
	}
	spo2 := func(s *pb.VitalSample, v float64) { s.Spo2 = v }
	for _, c := range [][2]float64{{91, 3}, {92, 2}, {93, 2}, {94, 1}, {95, 1}, {96, 0}} {
		add("spo2", c[0], int(c[1]), spo2)
	}
	sbp := func(s *pb.VitalSample, v float64) { s.SystolicBp = v }
	for _, c := range [][2]float64{{90, 3}, {91, 2}, {100, 2}, {101, 1}, {110, 1}, {111, 0}, {219, 0}, {220, 3}} {
		add("systolic_bp", c[0], int(c[1]), sbp)
	}
	pulse := func(s *pb.VitalSample, v float64) { s.HeartRate = v }
	for _, c := range [][2]float64{{40, 3}, {41, 1}, {50, 1}, {51, 0}, {90, 0}, {91, 1}, {110, 1}, {111, 2}, {130, 2}, {131, 3}} {
		add("pulse", c[0], int(c[1]), pulse)
	}
	temp := func(s *pb.VitalSample, v float64) { s.Temperature = v }
	for _, c := range [][2]float64{{35.0, 3}, {35.1, 1}, {36.0, 1}, {36.1, 0}, {38.0, 0}, {38.1, 1}, {39.0, 1}, {39.1, 2}} {
		add("temperature", c[0], int(c[1]), temp)
	}
	cases = append(cases,
		tc{name: "oxygen", key: "oxygen", score: 2, mut: func(s *pb.VitalSample) { s.OnOxygen = true }},
		tc{name: "oxygen-air", key: "oxygen", score: 0, mut: func(s *pb.VitalSample) { s.OnOxygen = false }},
		tc{name: "cvpu", key: "consciousness", score: 3, mut: func(s *pb.VitalSample) { s.Consciousness = pb.Consciousness_CVPU }},
		tc{name: "alert", key: "consciousness", score: 0, mut: func(s *pb.VitalSample) { s.Consciousness = pb.Consciousness_ALERT }},
	)

	for _, c := range cases {
		s := normal()
		c.mut(s)
		total, _, breakdown := Score(s)
		if breakdown[c.key] != c.score {
			t.Errorf("%s: %+v -> breakdown[%s]=%d, want %d", c.name, s, c.key, breakdown[c.key], c.score)
		}
		if total != c.score {
			t.Errorf("%s: total=%d, want %d", c.name, total, c.score)
		}
	}
}

func TestBreakdownHasAllKeys(t *testing.T) {
	_, _, b := Score(normal())
	for _, k := range []string{"resp_rate", "spo2", "oxygen", "systolic_bp", "pulse", "consciousness", "temperature"} {
		if _, ok := b[k]; !ok {
			t.Errorf("missing key %s", k)
		}
	}
	if len(b) != 7 {
		t.Errorf("want 7 keys, got %d", len(b))
	}
}

func TestRisk(t *testing.T) {
	cases := []struct {
		name  string
		mut   func(s *pb.VitalSample)
		total int
		risk  pb.RiskLevel
	}{
		{"all normal", func(s *pb.VitalSample) {}, 0, pb.RiskLevel_LOW},
		{"single red", func(s *pb.VitalSample) { s.Spo2 = 91 }, 3, pb.RiskLevel_LOW_MEDIUM},
		{"total 4 no red", func(s *pb.VitalSample) { s.OnOxygen = true; s.RespRate = 22 }, 4, pb.RiskLevel_LOW},
		{"total 5", func(s *pb.VitalSample) { s.OnOxygen = true; s.RespRate = 22; s.HeartRate = 95 }, 5, pb.RiskLevel_MEDIUM},
		{"total 6 with red", func(s *pb.VitalSample) { s.Spo2 = 91; s.RespRate = 22; s.HeartRate = 95 }, 6, pb.RiskLevel_MEDIUM},
		{"total 7", func(s *pb.VitalSample) { s.OnOxygen = true; s.RespRate = 22; s.HeartRate = 115; s.Temperature = 38.5 }, 7, pb.RiskLevel_HIGH},
	}
	for _, c := range cases {
		s := normal()
		c.mut(s)
		total, risk, _ := Score(s)
		if total != c.total || risk != c.risk {
			t.Errorf("%s: got (%d,%v) want (%d,%v)", c.name, total, risk, c.total, c.risk)
		}
	}
}

func TestNilSample(t *testing.T) {
	total, risk, b := Score(nil)
	if total != 0 || risk != pb.RiskLevel_RISK_LEVEL_UNSPECIFIED || b != nil {
		t.Fatalf("nil sample: got (%d,%v,%v)", total, risk, b)
	}
}
