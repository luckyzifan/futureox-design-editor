// Command rendercheck verifies paired nested-drag reports offline. It never
// opens a document or a socket and prints no file names, hashes or input data.
package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"runtime"
	"sync"
)

type environment struct {
	Electron string
	WebGPU   string
	Size     []int
	DPR      float64
}
type report struct {
	Schema                                int
	Benchmark, Variant, Fixture, Manifest string
	Count, TierHz                         int
	Environment                           environment
	FrameHashes                           []string
	FirstReleaseMs                        *float64
	ReleaseMs                             struct{ Samples []float64 }
	Raf                                   struct{ P95Ms *float64 }
	Gates                                 *struct{ Verdict string }
}
type comparison struct {
	Pair       int     `json:"pair"`
	FirstRatio float64 `json:"firstReleaseRatio"`
	WarmRatio  float64 `json:"worstWarmReleaseRatio"`
	RafRatio   float64 `json:"rafP95Ratio"`
	Gate       string  `json:"candidateGate"`
}

const maxBytes = 96 * 1024

var invalid = errors.New("invalid or incomparable reports")

func digest(s string) bool {
	if len(s) != 64 {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if (c < '0' || c > '9') && (c < 'a' || c > 'f') && (c < 'A' || c > 'F') {
			return false
		}
	}
	return true
}
func valid(r report) bool {
	e := r.Environment
	if r.Schema != 1 || r.Benchmark != "nested-drag" || !digest(r.Manifest) || !digest(r.Fixture) ||
		len(r.FrameHashes) != 3 || len(r.ReleaseMs.Samples) != 2 || r.FirstReleaseMs == nil ||
		r.Raf.P95Ms == nil || *r.Raf.P95Ms <= 0 || *r.FirstReleaseMs <= 0 || r.ReleaseMs.Samples[0] <= 0 || r.ReleaseMs.Samples[1] <= 0 ||
		r.TierHz != 60 && r.TierHz != 120 || e.WebGPU != "enabled" || e.DPR <= 0 || len(e.Size) != 2 || e.Size[0] <= 0 || e.Size[1] <= 0 ||
		e.Electron == "" || r.Variant == "" || (r.Count != 300 && r.Count != 3000 && r.Count != 20000) {
		return false
	}
	for _, s := range r.FrameHashes {
		if !digest(s) {
			return false
		}
	}
	if r.Gates != nil && r.Gates.Verdict != "PASS" && r.Gates.Verdict != "FAIL" && r.Gates.Verdict != "NOT_ASSERTED" {
		return false
	}
	return true
}
func read(name string) (report, error) {
	var r report
	info, err := os.Lstat(name)
	if err != nil || !info.Mode().IsRegular() || info.Size() > maxBytes {
		return r, invalid
	}
	f, err := os.Open(name)
	if err != nil {
		return r, invalid
	}
	defer f.Close()
	if info.Size() < 0 {
		return r, invalid
	}
	capacity := int64(maxBytes + 1)
	if info.Size() < capacity {
		capacity = info.Size() + 1
	}
	b := make([]byte, 0, int(capacity))
	limited := io.LimitReader(f, maxBytes+1)
	for {
		if len(b) == cap(b) {
			b = append(b, 0)[:len(b)]
		}
		n, readErr := limited.Read(b[len(b):cap(b)])
		b = b[:len(b)+n]
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			return r, invalid
		}
	}
	if len(b) > maxBytes || json.Unmarshal(b, &r) != nil || !valid(r) {
		return r, invalid
	}
	return r, nil
}
func compare(a, b report) (comparison, error) {
	if !valid(a) || !valid(b) {
		return comparison{}, invalid
	}
	return compareValidated(a, b)
}
func compareValidated(a, b report) (comparison, error) {
	var c comparison
	if a.Count != b.Count || a.Variant != b.Variant || a.Fixture != b.Fixture ||
		a.TierHz != b.TierHz || a.Environment.Electron != b.Environment.Electron || a.Environment.DPR != b.Environment.DPR ||
		a.Environment.Size[0] != b.Environment.Size[0] || a.Environment.Size[1] != b.Environment.Size[1] {
		return c, invalid
	}
	for i, h := range a.FrameHashes {
		if h != b.FrameHashes[i] {
			return c, errors.New("precise frame mismatch")
		}
	}
	worst := func(r report) float64 { return math.Max(r.ReleaseMs.Samples[0], r.ReleaseMs.Samples[1]) }
	c.FirstRatio = *a.FirstReleaseMs / *b.FirstReleaseMs
	c.WarmRatio = worst(a) / worst(b)
	c.RafRatio = *a.Raf.P95Ms / *b.Raf.P95Ms
	c.Gate = "OFF"
	if b.Gates != nil {
		c.Gate = b.Gates.Verdict
	}
	return c, nil
}
func run(names []string) int {
	if len(names) == 0 || len(names)%2 != 0 || len(names) > 128 {
		fmt.Fprintln(os.Stderr, "usage: rendercheck BASE.json CANDIDATE.json [BASE.json CANDIDATE.json ...] (max 64 pairs)")
		return 2
	}
	results := make([]comparison, len(names)/2)
	errs := make([]error, len(results))
	jobs := make(chan int)
	var workers sync.WaitGroup
	for w := 0; w < min(4, runtime.GOMAXPROCS(0), len(results)); w++ {
		workers.Add(1)
		go func() {
			defer workers.Done()
			for i := range jobs {
				a, err := read(names[2*i])
				if err != nil {
					errs[i] = err
					continue
				}
				b, err := read(names[2*i+1])
				if err != nil {
					errs[i] = err
					continue
				}
				results[i], errs[i] = compareValidated(a, b)
				results[i].Pair = i + 1
			}
		}()
	}
	for i := range results {
		jobs <- i
	}
	close(jobs)
	workers.Wait()
	code := 0
	for i, err := range errs {
		if err != nil {
			fmt.Fprintf(os.Stderr, "pair %d: %s\n", i+1, err)
			return 2
		}
		if results[i].Gate != "PASS" {
			code = 1
		}
	}
	if json.NewEncoder(os.Stdout).Encode(results) != nil {
		return 2
	}
	return code
}
func main() { os.Exit(run(os.Args[1:])) }
