// Command fastscan hashes a list of build-input files in parallel using
// goroutines and crypto/sha256 (hardware SHA extensions on arm64). It is an
// optional accelerator for scripts/fastscan.mjs; the Node fallback produces
// byte-identical digests. Request: {"root":DIR,"files":[REL,...]} on stdin.
// Response: {REL:sha256hex,...} on stdout.
package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"sync"
)

type request struct {
	Root  string   `json:"root"`
	Files []string `json:"files"`
}

func main() {
	var req request
	if err := json.NewDecoder(os.Stdin).Decode(&req); err != nil {
		fmt.Fprintln(os.Stderr, "fastscan: invalid request:", err)
		os.Exit(2)
	}
	out := make(map[string]string, len(req.Files))
	var mu sync.Mutex
	var wg sync.WaitGroup
	sem := make(chan struct{}, runtime.NumCPU())
	var firstErr error
	fail := func(err error) {
		mu.Lock()
		if firstErr == nil {
			firstErr = err
		}
		mu.Unlock()
	}
	for _, rel := range req.Files {
		wg.Add(1)
		sem <- struct{}{}
		go func(rel string) {
			defer wg.Done()
			defer func() { <-sem }()
			f, err := os.Open(filepath.Join(req.Root, rel))
			if err != nil {
				fail(err)
				return
			}
			defer f.Close()
			h := sha256.New()
			if _, err := io.Copy(h, f); err != nil {
				fail(err)
				return
			}
			sum := hex.EncodeToString(h.Sum(nil))
			mu.Lock()
			out[rel] = sum
			mu.Unlock()
		}(rel)
	}
	wg.Wait()
	if firstErr != nil {
		fmt.Fprintln(os.Stderr, "fastscan:", firstErr)
		os.Exit(1)
	}
	if err := json.NewEncoder(os.Stdout).Encode(out); err != nil {
		os.Exit(1)
	}
}
