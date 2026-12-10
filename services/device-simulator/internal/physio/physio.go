// Package physio generates physiologically plausible vital signs: a bounded
// random walk pulled toward a per-pathology baseline (stable) or toward a
// scenario target that ramps over time (deterioration scenarios).
package physio

import (
	"math"
	"math/rand"
	"strings"
	"time"
)

// Scenarios supported by the simulator.
var Scenarios = []string{"stable", "sepsis", "copd_desaturation", "hypoglycemia", "fall", "tachyarrhythmia", "silent"}

// Valid reports whether s is a known scenario.
func Valid(s string) bool {
	for _, x := range Scenarios {
		if x == s {
			return true
		}
	}
	return false
}

// Vitals is one simulated measurement.
type Vitals struct {
	HR, RR, SpO2, SBP, Temp float64
	OnOxygen, CVPU          bool
	Glucose                 float64 // g/L, meaningful when HasGlucose
	HasGlucose              bool
}

// IsDiabetic reports whether the pathology implies a glucometer.
func IsDiabetic(pathology string) bool { return strings.HasPrefix(pathology, "DIABETES") }

// Initial returns the stable baseline of a pathology.
func Initial(pathology string) Vitals {
	v := Vitals{HR: 75, RR: 16, SpO2: 97, SBP: 126, Temp: 36.8}
	switch pathology {
	case "HEART_FAILURE":
		v = Vitals{HR: 76, RR: 16, SpO2: 96, SBP: 125, Temp: 36.7}
	case "COPD":
		v = Vitals{HR: 82, RR: 17, SpO2: 95.2, SBP: 130, Temp: 36.8}
	case "DIABETES_T1", "DIABETES_T2":
		v = Vitals{HR: 74, RR: 15, SpO2: 97.5, SBP: 128, Temp: 36.7}
	case "POST_OP":
		v = Vitals{HR: 80, RR: 16, SpO2: 96.5, SBP: 124, Temp: 37.1}
	}
	if IsDiabetic(pathology) {
		v.Glucose, v.HasGlucose = 1.25, true
	}
	return v
}

// Noise amplitudes (uniform ±a per step). With the stable pull k the walk is
// provably bounded: |x - baseline| <= a/k.
const (
	aHR, aRR, aSpO2, aSBP, aTemp, aGlu = 1.0, 0.25, 0.1, 1.0, 0.04, 0.01
	kStable                            = 0.1
	kScenario                          = 0.35
)

type target struct {
	HR, RR, SpO2, SBP, Temp, Glucose float64
	ramp                             time.Duration
}

func scenarioTarget(base Vitals, scenario string) (target, bool) {
	t := target{HR: base.HR, RR: base.RR, SpO2: base.SpO2, SBP: base.SBP, Temp: base.Temp, Glucose: base.Glucose, ramp: time.Second}
	switch scenario {
	case "sepsis": // rising HR/RR/temp, falling BP over ~60 s
		t.HR, t.RR, t.Temp, t.SBP, t.SpO2, t.ramp = 130, 28, 39.4, 88, 93, 60*time.Second
	case "copd_desaturation":
		t.SpO2, t.RR, t.HR, t.ramp = 85, 25, 105, 45*time.Second
	case "hypoglycemia":
		t.Glucose, t.HR, t.ramp = 0.45, 100, 30*time.Second
	case "tachyarrhythmia":
		t.HR, t.SBP, t.RR, t.ramp = 150, 105, 22, 10*time.Second
	default:
		return t, false
	}
	return t, true
}

func uni(rng *rand.Rand, a float64) float64 { return (rng.Float64()*2 - 1) * a }

func clamp(v, lo, hi float64) float64 { return math.Max(lo, math.Min(hi, v)) }

// Next computes the next sample. elapsed is the time since the scenario started.
func Next(prev Vitals, pathology, scenario string, elapsed time.Duration, rng *rand.Rand) Vitals {
	base := Initial(pathology)
	if scenario == "fall" {
		base.HR -= 6 // lying on the floor, low activity
	}
	if scenario == "hypoglycemia" && !base.HasGlucose {
		base.Glucose, base.HasGlucose = 1.0, true
	}
	if base.HasGlucose && !prev.HasGlucose {
		prev.Glucose, prev.HasGlucose = base.Glucose, true
	}

	k := kStable
	goal := target{HR: base.HR, RR: base.RR, SpO2: base.SpO2, SBP: base.SBP, Temp: base.Temp, Glucose: base.Glucose}
	if tg, ok := scenarioTarget(base, scenario); ok {
		k = kScenario
		p := math.Min(1, float64(elapsed)/float64(tg.ramp))
		lerp := func(from, to float64) float64 { return from + (to-from)*p }
		goal = target{HR: lerp(base.HR, tg.HR), RR: lerp(base.RR, tg.RR), SpO2: lerp(base.SpO2, tg.SpO2),
			SBP: lerp(base.SBP, tg.SBP), Temp: lerp(base.Temp, tg.Temp), Glucose: lerp(base.Glucose, tg.Glucose)}
	}
	step := func(x, g, a float64) float64 { return x + k*(g-x) + uni(rng, a) }

	v := Vitals{
		HR:   clamp(step(prev.HR, goal.HR, aHR), 30, 220),
		RR:   clamp(step(prev.RR, goal.RR, aRR), 4, 50),
		SpO2: clamp(step(prev.SpO2, goal.SpO2, aSpO2), 60, 100),
		SBP:  clamp(step(prev.SBP, goal.SBP, aSBP), 60, 240),
		Temp: clamp(step(prev.Temp, goal.Temp, aTemp), 34, 42),
	}
	if base.HasGlucose {
		v.Glucose, v.HasGlucose = clamp(step(prev.Glucose, goal.Glucose, aGlu), 0.2, 4), true
	}
	return v
}
