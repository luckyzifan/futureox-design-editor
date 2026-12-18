package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

// BenchmarkHashBatchRealBuildInputs measures a real build-input batch when
// FASTSCAN_BENCH_LIST points at a JSON {"root":...,"files":[...]} request (for
// example generated from frontend/design-desktop/scripts/build-inputs.mjs).
func BenchmarkHashBatchRealBuildInputs(b *testing.B) {
	listPath := os.Getenv("FASTSCAN_BENCH_LIST")
	if listPath == "" {
		b.Skip("set FASTSCAN_BENCH_LIST to a JSON {root, files} request")
	}
	data, err := os.ReadFile(listPath)
	if err != nil {
		b.Fatal(err)
	}
	var req request
	if err := json.Unmarshal(data, &req); err != nil {
		b.Fatal(err)
	}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		out, err := hashBatch(req.Root, req.Files)
		if err != nil {
			b.Fatal(err)
		}
		if len(out) != len(req.Files) {
			b.Fatalf("got %d digests, want %d", len(out), len(req.Files))
		}
	}
}

// BenchmarkHashBatchSmallFiles covers the common build-input shape: hundreds
// of regular files between 1 KiB and 64 KiB, all below smallFileHashLimit.
func BenchmarkHashBatchSmallFiles(b *testing.B) {
	dir := b.TempDir()
	const fileCount = 512
	files := make([]string, 0, fileCount)
	var total int64
	for i := 0; i < fileCount; i++ {
		name := fmt.Sprintf("input-%04d.bin", i)
		size := 1024 + (i*127)%(63*1024)
		payload := make([]byte, size)
		for j := range payload {
			payload[j] = byte(i*31 + j*7)
		}
		if err := os.WriteFile(filepath.Join(dir, name), payload, 0o600); err != nil {
			b.Fatal(err)
		}
		files = append(files, name)
		total += int64(size)
	}
	b.SetBytes(total)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		out, err := hashBatch(dir, files)
		if err != nil {
			b.Fatal(err)
		}
		if len(out) != len(files) {
			b.Fatalf("got %d digests, want %d", len(out), len(files))
		}
	}
}
