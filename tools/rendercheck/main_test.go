package main

import (
	"strings"
	"testing"
)

func sample() report {
	h := strings.Repeat("a", 64)
	v := 12.0
	r := report{Schema: 1, Benchmark: "nested-drag", Variant: "hand-pan-forward", Fixture: h, Manifest: h, Count: 20000, TierHz: 120,
		FrameHashes: []string{h, h, h}, FirstReleaseMs: &v, Environment: environment{"44", "enabled", []int{1280, 820}, 2}}
	r.ReleaseMs.Samples = []float64{200, 300}
	r.Raf.P95Ms = &v
	return r
}
func TestCompare(t *testing.T) {
	a, b := sample(), sample()
	b.ReleaseMs.Samples = []float64{150, 120}
	c, err := compare(a, b)
	if err != nil || c.WarmRatio != 2 || c.Gate != "OFF" {
		t.Fatal("wrong ratio or verdict")
	}
	for _, bad := range []func(*report){
		func(r *report) { r.FrameHashes[0] = strings.Repeat("c", 64) },
		func(r *report) { r.FrameHashes[1] = strings.Repeat("c", 64) },
		func(r *report) { r.FrameHashes = r.FrameHashes[:2] },
		func(r *report) { r.Environment.DPR = 1 },
		func(r *report) { r.FirstReleaseMs = nil },
		func(r *report) { r.ReleaseMs.Samples[0] = 0 },
		func(r *report) { r.Variant = "hand-pan" },
		func(r *report) { r.Fixture = "bad" },
	} {
		r := sample()
		bad(&r)
		if _, err := compare(a, r); err == nil {
			t.Fatal("accepted invalid pair")
		}
	}
}
