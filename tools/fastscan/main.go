// Command fastscan provides three zero-dependency local acceleration modes:
//  1. Default CLI mode (no flags): parallel SHA-256 build-input batch hasher
//     (`{"root":DIR,"files":[REL,...]}` on stdin -> `{REL:sha256hex,...}` on stdout),
//     producing byte-identical digests to `scripts/fastscan.mjs`.
//  2. Resident CAS & FastCDC asset daemon (`--cas-daemon --listen <endpoint>`):
//     local-only Unix socket / loopback incremental SHA-256 cache + FastCDC
//     content-defined chunker for `.fd` / `.fig` / `.sketch` delta sync.
//  3. Multi-AI-Client MCP session multiplexer (`--mcp-gateway --listen <endpoint> --upstream <endpoint>`):
//     routes concurrent local AI coding clients over one authoritative MCP session
//     with per-client JSON-RPC ID isolation, 16 MiB frame admission, and content-free metrics.
//  4. WASM input fingerprint helper (`--wasm-fingerprint`):
//     reads `{"root":DIR,"options":"...","files":[REL,...]}` on stdin and prints
//     the same SHA-256 framing as `design-studio/scripts/build-web.py`.
package main

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"hash"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
)

const (
	// smallFileHashLimit is the largest file hashed directly from the pooled
	// read buffer. Larger files continue streaming with the same buffer.
	smallFileHashLimit = 256 * 1024
	// hashBufferSize holds smallFileHashLimit plus one byte, so a single read
	// window decides whether the whole file fits without a stat syscall.
	hashBufferSize = smallFileHashLimit + 1
)

var hashBufferPool = sync.Pool{
	New: func() any {
		buf := make([]byte, hashBufferSize)
		return &buf
	},
}

var sha256Pool = sync.Pool{
	New: func() any { return sha256.New() },
}

type request struct {
	Root  string   `json:"root"`
	Files []string `json:"files"`
}

func resolveContainedPath(rootAbs string, rel string) (string, error) {
	if rel == "" {
		return "", errors.New("empty relative path")
	}
	if filepath.IsAbs(rel) {
		return "", errors.New("absolute file path rejected")
	}
	joined := filepath.Join(rootAbs, rel)
	relCheck, err := filepath.Rel(rootAbs, joined)
	if err != nil {
		return "", err
	}
	if relCheck == ".." || strings.HasPrefix(relCheck, ".."+string(filepath.Separator)) {
		return "", errors.New("path escapes root directory")
	}
	return joined, nil
}

// hashFileSha256 hashes one file with bounded memory. The first read fills a
// pooled buffer of smallFileHashLimit+1 bytes: a file that ends inside that
// window (the common build-input case) is hashed directly with sha256.Sum256,
// skipping the pooled hash.Hash interface. Larger files hash that prefix and
// keep streaming with the same buffer and a pooled hash.Hash.
func hashFileSha256(absPath string) (string, error) {
	f, err := os.Open(absPath)
	if err != nil {
		return "", err
	}
	defer f.Close()
	bufPtr := hashBufferPool.Get().(*[]byte)
	buf := *bufPtr
	defer hashBufferPool.Put(bufPtr)

	n, readErr := io.ReadFull(f, buf)
	if readErr == io.EOF || readErr == io.ErrUnexpectedEOF {
		sum := sha256.Sum256(buf[:n])
		return sumSha256Hex(sum[:]), nil
	}
	if readErr != nil {
		return "", readErr
	}
	h := sha256Pool.Get().(hash.Hash)
	h.Reset()
	_, _ = h.Write(buf[:n])
	for {
		n, readErr = f.Read(buf)
		if n > 0 {
			_, _ = h.Write(buf[:n])
		}
		if readErr != nil {
			if readErr == io.EOF {
				break
			}
			sha256Pool.Put(h)
			return "", readErr
		}
	}
	var sum [sha256.Size]byte
	digest := sumSha256Hex(h.Sum(sum[:0]))
	sha256Pool.Put(h)
	return digest, nil
}

// hashFilesParallel hashes each logical file with a fixed worker pool and
// assigns results by input slot so the output map needs no per-file lock.
// Workers claim slots through an atomic counter instead of a per-file channel
// handoff.
func hashFilesParallel(files []string, hash func(string) (string, error)) (map[string]string, error) {
	out := make(map[string]string, len(files))
	if len(files) == 0 {
		return out, nil
	}
	workers := runtime.NumCPU()
	if workers < 1 {
		workers = 1
	}
	if workers > len(files) {
		workers = len(files)
	}
	sums := make([]string, len(files))
	var (
		wg       sync.WaitGroup
		errOnce  sync.Once
		firstErr error
		failed   atomic.Bool
		next     atomic.Int64
	)
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for {
				if failed.Load() {
					return
				}
				index := int(next.Add(1) - 1)
				if index >= len(files) {
					return
				}
				sum, err := hash(files[index])
				if err != nil {
					errOnce.Do(func() {
						firstErr = err
						failed.Store(true)
					})
					continue
				}
				sums[index] = sum
			}
		}()
	}
	wg.Wait()
	if firstErr != nil {
		return nil, firstErr
	}
	for index, rel := range files {
		out[rel] = sums[index]
	}
	return out, nil
}

func hashBatch(root string, files []string) (map[string]string, error) {
	if root == "" {
		return nil, errors.New("missing root directory")
	}
	rootAbs, err := filepath.Abs(root)
	if err != nil {
		return nil, err
	}
	if len(files) == 0 {
		return make(map[string]string), nil
	}
	return hashFilesParallel(files, func(rel string) (string, error) {
		target, err := resolveContainedPath(rootAbs, rel)
		if err != nil {
			return "", err
		}
		return hashFileSha256(target)
	})
}

func main() {
	if len(os.Args) > 1 {
		fs := flag.NewFlagSet("fastscan", flag.ContinueOnError)
		casMode := fs.Bool("cas-daemon", false, "run resident local CAS & FastCDC daemon")
		mcpMode := fs.Bool("mcp-gateway", false, "run local multi-client MCP JSON-RPC multiplexer")
		fingerprintMode := fs.Bool("wasm-fingerprint", false, "hash canonical WASM build inputs from a JSON request on stdin")
		listenAddr := fs.String("listen", "", "local unix socket path or 127.0.0.1:port")
		upstreamAddr := fs.String("upstream", "", "upstream MCP unix socket path or 127.0.0.1:port")
		if err := fs.Parse(os.Args[1:]); err != nil {
			fmt.Fprintln(os.Stderr, "fastscan:", err)
			os.Exit(2)
		}
		if *casMode && *mcpMode || *fingerprintMode && (*casMode || *mcpMode) {
			fmt.Fprintln(os.Stderr, "fastscan: --cas-daemon, --mcp-gateway and --wasm-fingerprint are mutually exclusive")
			os.Exit(2)
		}
		if *fingerprintMode {
			var req wasmFingerprintRequest
			if err := json.NewDecoder(os.Stdin).Decode(&req); err != nil {
				fmt.Fprintln(os.Stderr, "fastscan wasm-fingerprint: invalid request:", err)
				os.Exit(2)
			}
			digest, err := wasmInputFingerprint(req)
			if err != nil {
				fmt.Fprintln(os.Stderr, "fastscan wasm-fingerprint:", err)
				os.Exit(1)
			}
			fmt.Println(digest)
			return
		}
		if *casMode {
			if err := runCasDaemonCLI(*listenAddr); err != nil {
				fmt.Fprintln(os.Stderr, "fastscan cas-daemon:", err)
				os.Exit(1)
			}
			return
		}
		if *mcpMode {
			if err := runMcpGatewayCLI(*listenAddr, *upstreamAddr); err != nil {
				fmt.Fprintln(os.Stderr, "fastscan mcp-gateway:", err)
				os.Exit(1)
			}
			return
		}
	}

	var req request
	if err := json.NewDecoder(os.Stdin).Decode(&req); err != nil {
		fmt.Fprintln(os.Stderr, "fastscan: invalid request:", err)
		os.Exit(2)
	}
	out, err := hashBatch(req.Root, req.Files)
	if err != nil {
		fmt.Fprintln(os.Stderr, "fastscan:", err)
		os.Exit(1)
	}
	if err := json.NewEncoder(os.Stdout).Encode(out); err != nil {
		os.Exit(1)
	}
}
