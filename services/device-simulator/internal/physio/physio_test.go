package physio

import (
	"math/rand"
	"testing"
	"time"
)

var pathologies = []string{"HEART_FAILURE", "COPD", "DIABETES_T1", "DIABETES_T2", "POST_OP", "UNKNOWN"}

// run simulates n 1-second steps of a scenario starting from the pathology baseline.
func run(pathology, scenario string, n int, seed int64, each func(i int, v Vitals)) Vitals {
	rng := rand.New(rand.NewSource(seed))
	v := Initial(pathology)
	for i := 1; i <= n; i++ {
		v = Next(v, pathology, scenario, time.Duration(i)*time.Second, rng)
		if each != nil {
			each(i, v)
		}
	}
	return v
}

func TestStableStaysInNormalRanges(t *testing.T) {
	for _, p := range pathologies {
		for seed := int64(1); seed <= 20; seed++ {
			run(p, "stable", 600, seed, func(i int, v Vitals) {
				if v.HR < 55 || v.HR > 95 || v.SpO2 < 94 || v.SpO2 > 100 || v.RR < 12 || v.RR > 20 ||
					v.SBP < 111 || v.SBP > 150 || v.Temp < 36.1 || v.Temp > 37.8 || v.OnOxygen || v.CVPU {
					t.Fatalf("%s seed %d step %d out of range: %+v", p, seed, i, v)
				}
			})
		}
	}
}

func TestStableDiabeticHasGlucose(t *testing.T) {
	v := run("DIABETES_T1", "stable", 600, 1, func(i int, v Vitals) {
		if !v.HasGlucose || v.Glucose < 0.9 || v.Glucose > 1.8 {
			t.Fatalf("step %d glucose: %+v", i, v)
		}
	})
	_ = v
	if run("HEART_FAILURE", "stable", 10, 1, nil).HasGlucose {
		t.Fatal("non-diabetic device must not report glucose")
	}
}

func TestSepsis(t *testing.T) {
	for _, p := range pathologies {
		for seed := int64(1); seed <= 20; seed++ {
			v := run(p, "sepsis", 60, seed, nil)
			if v.HR < 111 || v.RR < 21 || v.Temp < 38.1 || v.SBP > 100 {
				t.Fatalf("%s seed %d sepsis after 60s: %+v", p, seed, v)
			}
		}
	}
}

func TestCopdDesaturation(t *testing.T) {
	for _, p := range pathologies {
		for seed := int64(1); seed <= 20; seed++ {
			if v := run(p, "copd_desaturation", 45, seed, nil); v.SpO2 > 91 {
				t.Fatalf("%s seed %d SpO2 after 45s: %+v", p, seed, v)
			}
		}
	}
}

func TestHypoglycemia(t *testing.T) {
	for _, p := range pathologies {
		for seed := int64(1); seed <= 20; seed++ {
			v := run(p, "hypoglycemia", 30, seed, nil)
			if !v.HasGlucose || v.Glucose >= 0.70 {
				t.Fatalf("%s seed %d glucose after 30s: %+v", p, seed, v)
			}
		}
	}
}

func TestTachyarrhythmia(t *testing.T) {
	if v := run("HEART_FAILURE", "tachyarrhythmia", 20, 1, nil); v.HR < 131 {
		t.Fatalf("tachyarrhythmia after 20s: %+v", v)
	}
}

func TestReturnToStable(t *testing.T) {
	rng := rand.New(rand.NewSource(3))
	v := run("COPD", "sepsis", 90, 3, nil)
	for i := 1; i <= 180; i++ {
		v = Next(v, "COPD", "stable", time.Duration(i)*time.Second, rng)
	}
	if v.HR > 95 || v.Temp > 37.8 || v.SBP < 111 {
		t.Fatalf("did not recover after 3 min of stable: %+v", v)
	}
}

func TestScenarios(t *testing.T) {
	for _, s := range []string{"stable", "sepsis", "copd_desaturation", "hypoglycemia", "fall", "tachyarrhythmia", "silent"} {
		if !Valid(s) {
			t.Errorf("%s should be valid", s)
		}
	}
	if Valid("zombie") || len(Scenarios) != 7 {
		t.Fatal("scenario list")
	}
}
