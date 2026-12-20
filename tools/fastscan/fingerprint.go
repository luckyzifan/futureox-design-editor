package main

import (
	"crypto/sha256"
	"errors"
)

// wasmFingerprintRequest mirrors the framing consumed by
// design-studio/scripts/build-web.py::kernel_input_fingerprint. Options is the
// already-canonical JSON string so Go and Python hash identical bytes.
type wasmFingerprintRequest struct {
	Root    string   `json:"root"`
	Options string   `json:"options"`
	Files   []string `json:"files"`
}

// wasmInputFingerprint hashes the same option/member framing as the Python
// build driver, while hashing file contents through the bounded parallel
// fastscan worker pool. Member order is preserved exactly as supplied.
func wasmInputFingerprint(req wasmFingerprintRequest) (string, error) {
	if req.Root == "" {
		return "", errors.New("missing root directory")
	}
	sums, err := hashBatch(req.Root, req.Files)
	if err != nil {
		return "", err
	}
	digest := sha256.New()
	_, _ = digest.Write([]byte(req.Options))
	_, _ = digest.Write([]byte{0})
	for _, rel := range req.Files {
		_, _ = digest.Write([]byte(rel))
		_, _ = digest.Write([]byte{0})
		_, _ = digest.Write([]byte(sums[rel]))
		_, _ = digest.Write([]byte{'\n'})
	}
	return sumSha256Hex(digest.Sum(nil)), nil
}
