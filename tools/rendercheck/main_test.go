package main

import (
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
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
func TestDigestMatchesHexDecoder(t *testing.T) {
	for _, length := range []int{0, 1, 63, 64, 65} {
		s := strings.Repeat("a", length)
		_, err := hex.DecodeString(s)
		want := length == 64 && err == nil
		if got := digest(s); got != want {
			t.Fatalf("digest length %d = %t, want %t (decoder error = %v)", length, got, want, err)
		}
	}
	for i := 0; i < 256; i++ {
		s := []byte(strings.Repeat("a", 64))
		s[17] = byte(i)
		_, err := hex.DecodeString(string(s))
		if got := digest(string(s)); got != (err == nil) {
			t.Fatalf("digest byte %#x = %t, decoder error = %v", i, got, err)
		}
	}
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

func reportJSON(t testing.TB, r report, size int) []byte {
	t.Helper()
	if size == 0 {
		data, err := json.Marshal(r)
		if err != nil {
			t.Fatal(err)
		}
		return data
	}
	type paddedReport struct {
		report
		Padding string `json:"Padding"`
	}
	empty, err := json.Marshal(paddedReport{report: r})
	if err != nil {
		t.Fatal(err)
	}
	if size < len(empty) {
		t.Fatalf("report size %d is below minimum %d", size, len(empty))
	}
	data, err := json.Marshal(paddedReport{report: r, Padding: strings.Repeat("x", size-len(empty))})
	if err != nil {
		t.Fatal(err)
	}
	if len(data) != size {
		t.Fatalf("report size = %d, want %d", len(data), size)
	}
	return data
}

func writeReport(t testing.TB, name string, data []byte) {
	t.Helper()
	if err := os.WriteFile(name, data, 0o600); err != nil {
		t.Fatal(err)
	}
}

func invokeRun(t *testing.T, names []string) (int, []byte, []byte) {
	t.Helper()
	dir := t.TempDir()
	stdout, err := os.Create(filepath.Join(dir, "stdout"))
	if err != nil {
		t.Fatal(err)
	}
	stderr, err := os.Create(filepath.Join(dir, "stderr"))
	if err != nil {
		t.Fatal(err)
	}
	oldStdout, oldStderr := os.Stdout, os.Stderr
	os.Stdout, os.Stderr = stdout, stderr
	code := run(names)
	os.Stdout, os.Stderr = oldStdout, oldStderr
	if err := stdout.Close(); err != nil {
		t.Fatal(err)
	}
	if err := stderr.Close(); err != nil {
		t.Fatal(err)
	}
	out, err := os.ReadFile(stdout.Name())
	if err != nil {
		t.Fatal(err)
	}
	diagnostics, err := os.ReadFile(stderr.Name())
	if err != nil {
		t.Fatal(err)
	}
	return code, out, diagnostics
}

func TestRunBatchOutputAndErrors(t *testing.T) {
	dir := t.TempDir()
	var names []string
	for i := 0; i < 3; i++ {
		a, b := sample(), sample()
		b.ReleaseMs.Samples = []float64{150, 120}
		b.Gates = &struct{ Verdict string }{Verdict: "PASS"}
		baseName := filepath.Join(dir, fmt.Sprintf("base-%d.json", i))
		candidateName := filepath.Join(dir, fmt.Sprintf("candidate-%d.json", i))
		writeReport(t, baseName, reportJSON(t, a, 0))
		writeReport(t, candidateName, reportJSON(t, b, 0))
		names = append(names, baseName, candidateName)
	}
	code, out, diagnostics := invokeRun(t, names)
	if code != 0 || len(diagnostics) != 0 {
		t.Fatalf("run = %d, stderr = %q", code, diagnostics)
	}
	want := `[{"pair":1,"firstReleaseRatio":1,"worstWarmReleaseRatio":2,"rafP95Ratio":1,"candidateGate":"PASS"},{"pair":2,"firstReleaseRatio":1,"worstWarmReleaseRatio":2,"rafP95Ratio":1,"candidateGate":"PASS"},{"pair":3,"firstReleaseRatio":1,"worstWarmReleaseRatio":2,"rafP95Ratio":1,"candidateGate":"PASS"}]` + "\n"
	if string(out) != want {
		t.Fatalf("stdout:\n%s\nwant:\n%s", out, want)
	}

	mismatch := sample()
	mismatch.FrameHashes[0] = strings.Repeat("c", 64)
	mismatchName := filepath.Join(dir, "mismatch.json")
	writeReport(t, mismatchName, reportJSON(t, mismatch, 0))
	code, out, diagnostics = invokeRun(t, []string{names[0], names[1], names[2], mismatchName, names[4], names[5]})
	if code != 2 || len(out) != 0 || string(diagnostics) != "pair 2: precise frame mismatch\n" {
		t.Fatalf("mismatch run = %d, stdout = %q, stderr = %q", code, out, diagnostics)
	}
}

func TestReadSizeAndSyntaxBoundaries(t *testing.T) {
	dir := t.TempDir()
	atLimit := filepath.Join(dir, "at-limit.json")
	writeReport(t, atLimit, reportJSON(t, sample(), maxBytes))
	if _, err := read(atLimit); err != nil {
		t.Fatalf("read report at size limit: %v", err)
	}
	overLimit := filepath.Join(dir, "over-limit.json")
	writeReport(t, overLimit, reportJSON(t, sample(), maxBytes+1))
	if _, err := read(overLimit); err != invalid {
		t.Fatalf("read report over size limit: %v", err)
	}
	malformed := filepath.Join(dir, "malformed.json")
	writeReport(t, malformed, append(reportJSON(t, sample(), 0), '\n', '{'))
	if _, err := read(malformed); err != invalid {
		t.Fatalf("read malformed report: %v", err)
	}
}

var (
	benchmarkReport     report
	benchmarkComparison comparison
	benchmarkErr        error
	benchmarkCode       int
)

func BenchmarkRead(b *testing.B) {
	for _, size := range []int{0, 64 * 1024} {
		name := "small"
		if size != 0 {
			name = "large"
		}
		b.Run(name, func(b *testing.B) {
			name := filepath.Join(b.TempDir(), "report.json")
			writeReport(b, name, reportJSON(b, sample(), size))
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				benchmarkReport, benchmarkErr = read(name)
				if benchmarkErr != nil {
					b.Fatal(benchmarkErr)
				}
			}
		})
	}
}

func BenchmarkCompare(b *testing.B) {
	a, candidate := sample(), sample()
	candidate.ReleaseMs.Samples = []float64{150, 120}
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		benchmarkComparison, benchmarkErr = compare(a, candidate)
		if benchmarkErr != nil {
			b.Fatal(benchmarkErr)
		}
	}
}

func BenchmarkRunBatch(b *testing.B) {
	null, err := os.OpenFile(os.DevNull, os.O_WRONLY, 0)
	if err != nil {
		b.Fatal(err)
	}
	oldStdout, oldStderr := os.Stdout, os.Stderr
	os.Stdout, os.Stderr = null, null
	b.Cleanup(func() {
		os.Stdout, os.Stderr = oldStdout, oldStderr
		null.Close()
	})
	for _, tc := range []struct {
		name     string
		pairs    int
		size     int
		mismatch bool
		wantCode int
	}{
		{name: "small_1_pair", pairs: 1},
		{name: "small_64_pairs", pairs: 64},
		{name: "large_8_pairs", pairs: 8, size: 64 * 1024},
		{name: "frame_mismatch", pairs: 1, mismatch: true, wantCode: 2},
	} {
		b.Run(tc.name, func(b *testing.B) {
			dir := b.TempDir()
			names := make([]string, 0, 2*tc.pairs)
			for i := 0; i < tc.pairs; i++ {
				a, candidate := sample(), sample()
				candidate.ReleaseMs.Samples = []float64{150, 120}
				candidate.Gates = &struct{ Verdict string }{Verdict: "PASS"}
				if tc.mismatch {
					candidate.FrameHashes[0] = strings.Repeat("c", 64)
				}
				baseName := filepath.Join(dir, fmt.Sprintf("base-%d.json", i))
				candidateName := filepath.Join(dir, fmt.Sprintf("candidate-%d.json", i))
				writeReport(b, baseName, reportJSON(b, a, tc.size))
				writeReport(b, candidateName, reportJSON(b, candidate, tc.size))
				names = append(names, baseName, candidateName)
			}
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				benchmarkCode = run(names)
				if benchmarkCode != tc.wantCode {
					b.Fatalf("run = %d, want %d", benchmarkCode, tc.wantCode)
				}
			}
		})
	}
}
