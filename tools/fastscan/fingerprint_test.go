package main

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"testing"
)

func TestWasmInputFingerprintMatchesPythonFraming(t *testing.T) {
	root := t.TempDir()
	files := map[string][]byte{
		"a.rs":            []byte("alpha"),
		"nested/b.rs":     []byte("beta"),
		"nested/long.txt": []byte("gamma"),
	}
	for rel, data := range files {
		target := filepath.Join(root, rel)
		if err := os.MkdirAll(filepath.Dir(target), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(target, data, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	options := `{"keepNames": false, "profile": "desktop-dev", "simd": true, "wasmOpt": false}`
	order := []string{"a.rs", "nested/b.rs", "nested/long.txt"}
	got, err := wasmInputFingerprint(wasmFingerprintRequest{Root: root, Options: options, Files: order})
	if err != nil {
		t.Fatal(err)
	}
	digest := sha256.New()
	digest.Write([]byte(options))
	digest.Write([]byte{0})
	for _, rel := range order {
		sum := sha256.Sum256(files[rel])
		digest.Write([]byte(rel))
		digest.Write([]byte{0})
		digest.Write([]byte(hex.EncodeToString(sum[:])))
		digest.Write([]byte{'\n'})
	}
	want := hex.EncodeToString(digest.Sum(nil))
	if got != want {
		t.Fatalf("fingerprint mismatch: got %s want %s", got, want)
	}

	empty, err := wasmInputFingerprint(wasmFingerprintRequest{Root: root, Options: options})
	if err != nil {
		t.Fatal(err)
	}
	emptyDigest := sha256.New()
	emptyDigest.Write([]byte(options))
	emptyDigest.Write([]byte{0})
	if empty != hex.EncodeToString(emptyDigest.Sum(nil)) {
		t.Fatalf("empty fingerprint mismatch: %s", empty)
	}
	if _, err := wasmInputFingerprint(wasmFingerprintRequest{Files: order}); err == nil {
		t.Fatal("missing root must fail")
	}
	if _, err := wasmInputFingerprint(wasmFingerprintRequest{Root: root, Files: []string{"../escape"}}); err == nil {
		t.Fatal("path traversal must fail closed")
	}
}
