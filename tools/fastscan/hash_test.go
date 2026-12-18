package main

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"testing"
)

// hashFileSha256 switches between a single-read small-file path and the pooled
// streaming path. Cover both sides of smallFileHashLimit plus empty and
// non-aligned payloads so the two paths stay byte-identical to crypto/sha256.
func TestHashFileSha256SmallAndLargePathsMatchStdlib(t *testing.T) {
	dir := t.TempDir()
	cases := map[string]int{
		"empty.bin":          0,
		"one-byte.bin":       1,
		"small.bin":          4096,
		"limit.bin":          smallFileHashLimit,
		"limit-plus-one.bin": smallFileHashLimit + 1,
		"large.bin":          1024*1024 + 17,
	}
	for name, size := range cases {
		payload := make([]byte, size)
		for i := range payload {
			payload[i] = byte(i*31 + len(name))
		}
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, payload, 0o600); err != nil {
			t.Fatal(err)
		}
		want := sha256.Sum256(payload)
		got, err := hashFileSha256(path)
		if err != nil {
			t.Fatalf("%s: hashFileSha256 failed: %v", name, err)
		}
		if got != hex.EncodeToString(want[:]) {
			t.Fatalf("%s: digest mismatch: got %s want %x", name, got, want)
		}
	}
}

func TestHashBatchMixedSizesMatchesStdlibAndRejectsMissingFile(t *testing.T) {
	dir := t.TempDir()
	files := map[string][]byte{
		"empty.bin":        {},
		"small.bin":        []byte("futureox-design-kernel"),
		"limit.bin":        make([]byte, smallFileHashLimit),
		"large.bin":        make([]byte, smallFileHashLimit+1024),
		"nested/large.bin": make([]byte, 2*1024*1024),
	}
	for i := range files["limit.bin"] {
		files["limit.bin"][i] = byte(i * 7)
	}
	for i := range files["large.bin"] {
		files["large.bin"][i] = byte(i * 13)
	}
	for i := range files["nested/large.bin"] {
		files["nested/large.bin"][i] = byte(i * 29)
	}
	names := make([]string, 0, len(files))
	for rel, payload := range files {
		path := filepath.Join(dir, rel)
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, payload, 0o600); err != nil {
			t.Fatal(err)
		}
		names = append(names, rel)
	}

	got, err := hashBatch(dir, names)
	if err != nil {
		t.Fatalf("hashBatch failed: %v", err)
	}
	if len(got) != len(names) {
		t.Fatalf("got %d digests, want %d", len(got), len(names))
	}
	for _, rel := range names {
		want := sha256.Sum256(files[rel])
		if got[rel] != hex.EncodeToString(want[:]) {
			t.Fatalf("%s: digest mismatch: got %s want %x", rel, got[rel], want)
		}
	}

	if _, err := hashBatch(dir, []string{"missing.bin"}); err == nil {
		t.Fatal("expected a missing file to fail closed")
	}
}
