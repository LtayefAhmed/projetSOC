// Package news2 implements the Royal College of Physicians NEWS2 score (SpO2 scale 1).
package news2

import (
	"math"

	pb "hadconnect/telemetry/gen/telemetryv1"
)

// Breakdown keys (shared with the proto News2.breakdown map).
const (
	KeyResp          = "resp_rate"
	KeySpO2          = "spo2"
	KeyOxygen        = "oxygen"
	KeySBP           = "systolic_bp"
	KeyPulse         = "pulse"
	KeyConsciousness = "consciousness"
	KeyTemperature   = "temperature"
)

// Integer-valued parameters are rounded to the nearest unit, temperature to 0.1 °C,
// so that band boundaries behave like the clinical chart.
func round(v float64) float64  { return math.Round(v) }
func round1(v float64) float64 { return math.Round(v*10) / 10 }

func respScore(v float64) int {
	v = round(v)
	switch {
	case v <= 8:
		return 3
	case v <= 11:
		return 1
	case v <= 20:
		return 0
	case v <= 24:
		return 2
	default:
		return 3
	}
}

func spo2Score(v float64) int {
	v = round(v)
	switch {
	case v <= 91:
		return 3
	case v <= 93:
		return 2
	case v <= 95:
		return 1
	default:
		return 0
	}
}

func sbpScore(v float64) int {
	v = round(v)
	switch {
	case v <= 90:
		return 3
	case v <= 100:
		return 2
	case v <= 110:
		return 1
	case v <= 219:
		return 0
	default:
		return 3
	}
}

func pulseScore(v float64) int {
	v = round(v)
	switch {
	case v <= 40:
		return 3
	case v <= 50:
		return 1
	case v <= 90:
		return 0
	case v <= 110:
		return 1
	case v <= 130:
		return 2
	default:
		return 3
	}
}

func tempScore(v float64) int {
	v = round1(v)
	switch {
	case v <= 35.0:
		return 3
	case v <= 36.0:
		return 1
	case v <= 38.0:
		return 0
	case v <= 39.0:
		return 1
	default:
		return 2
	}
}

// Score returns the NEWS2 total, the clinical risk level and the per-parameter breakdown.
// A nil sample yields (0, RISK_LEVEL_UNSPECIFIED, nil).
func Score(s *pb.VitalSample) (total int, risk pb.RiskLevel, breakdown map[string]int) {
	if s == nil {
		return 0, pb.RiskLevel_RISK_LEVEL_UNSPECIFIED, nil
	}
	breakdown = map[string]int{
		KeyResp:          respScore(s.GetRespRate()),
		KeySpO2:          spo2Score(s.GetSpo2()),
		KeyOxygen:        0,
		KeySBP:           sbpScore(s.GetSystolicBp()),
		KeyPulse:         pulseScore(s.GetHeartRate()),
		KeyConsciousness: 0,
		KeyTemperature:   tempScore(s.GetTemperature()),
	}
	if s.GetOnOxygen() {
		breakdown[KeyOxygen] = 2
	}
	if s.GetConsciousness() == pb.Consciousness_CVPU {
		breakdown[KeyConsciousness] = 3
	}
	red := false
	for _, v := range breakdown {
		total += v
		if v == 3 {
			red = true
		}
	}
	switch {
	case total >= 7:
		risk = pb.RiskLevel_HIGH
	case total >= 5:
		risk = pb.RiskLevel_MEDIUM
	case red:
		risk = pb.RiskLevel_LOW_MEDIUM
	default:
		risk = pb.RiskLevel_LOW
	}
	return total, risk, breakdown
}
