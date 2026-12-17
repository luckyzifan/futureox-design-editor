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
package main

import (
	"crypto/sha256"
	"encoding/hex"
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

const hashBufferSize = 32 * 1024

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

func hashFileSha256(absPath string) (string, error) {
	f, err := os.Open(absPath)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256Pool.Get().(hash.Hash)
	h.Reset()
	bufPtr := hashBufferPool.Get().(*[]byte)
	buf := *bufPtr
	var copyErr error
	for {
		n, readErr := f.Read(buf)
		if n > 0 {
			_, _ = h.Write(buf[:n])
		}
		if readErr != nil {
			if readErr != io.EOF {
				copyErr = readErr
			}
			break
		}
	}
	hashBufferPool.Put(bufPtr)
	if copyErr != nil {
		sha256Pool.Put(h)
		return "", copyErr
	}
	var sum [sha256.Size]byte
	digest := hex.EncodeToString(h.Sum(sum[:0]))
	sha256Pool.Put(h)
	return digest, nil
}

// hashFilesParallel hashes each logical file with a fixed worker pool and
// assigns results by input slot so the output map needs no per-file lock.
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
	jobs := make(chan int)
	sums := make([]string, len(files))
	var (
		wg       sync.WaitGroup
		errOnce  sync.Once
		firstErr error
		failed   atomic.Bool
	)
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for index := range jobs {
				if failed.Load() {
					continue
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
	for index := range files {
		if failed.Load() {
			break
		}
		jobs <- index
	}
	close(jobs)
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
		listenAddr := fs.String("listen", "", "local unix socket path or 127.0.0.1:port")
		upstreamAddr := fs.String("upstream", "", "upstream MCP unix socket path or 127.0.0.1:port")
		if err := fs.Parse(os.Args[1:]); err != nil {
			fmt.Fprintln(os.Stderr, "fastscan:", err)
			os.Exit(2)
		}
		if *casMode && *mcpMode {
			fmt.Fprintln(os.Stderr, "fastscan: --cas-daemon and --mcp-gateway are mutually exclusive")
			os.Exit(2)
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
