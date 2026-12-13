// Resident local CAS & FastCDC daemon (`fastscan --cas-daemon --listen <addr>`).
//
// Security & AGENTS.md invariants:
// - Host-owned local-only binding: accepts ONLY Unix domain sockets or loopback
//   TCP (`127.0.0.1:<port>` / `[::1]:<port>`). Any wildcard or external address
//   is rejected fail-closed before opening a socket.
// - Bounded memory: metadata-keyed SHA-256 cache is capped at `maxCasCacheEntries`
//   (65,536 files) and RPC request lines are capped at `maxCasFrameBytes` (4 MiB).
// - Content-free diagnostics: `stats` returns bounded numeric counters only
//   (never file paths, document IDs, digests, or raw error strings).
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
)

const (
	maxCasCacheEntries = 65536
	maxCasFrameBytes   = 4 * 1024 * 1024
)

type casFileStamp struct {
	size      int64
	mtimeNano int64
	sha256Hex string
}

type CasStats struct {
	Requests      uint64 `json:"requests"`
	CacheHits     uint64 `json:"cacheHits"`
	CacheMisses   uint64 `json:"cacheMisses"`
	CachedEntries int    `json:"cachedEntries"`
	ChunksEmitted uint64 `json:"chunksEmitted"`
}

type CasDaemon struct {
	mu            sync.RWMutex
	cache         map[string]casFileStamp
	requests      atomic.Uint64
	cacheHits     atomic.Uint64
	cacheMisses   atomic.Uint64
	chunksEmitted atomic.Uint64
}

func NewCasDaemon() *CasDaemon {
	return &CasDaemon{
		cache: make(map[string]casFileStamp, 1024),
	}
}

func parseLocalEndpoint(endpoint string) (network string, address string, err error) {
	trimmed := strings.TrimSpace(endpoint)
	if trimmed == "" {
		return "", "", errors.New("missing local endpoint")
	}
	if strings.HasPrefix(trimmed, "unix://") {
		sock := strings.TrimPrefix(trimmed, "unix://")
		if sock == "" || !filepath.IsAbs(sock) {
			return "", "", errors.New("unix endpoint must be an absolute path")
		}
		return "unix", sock, nil
	}
	if filepath.IsAbs(trimmed) || strings.HasSuffix(trimmed, ".sock") {
		abs, err := filepath.Abs(trimmed)
		if err != nil {
			return "", "", err
		}
		return "unix", abs, nil
	}
	host, port, splitErr := net.SplitHostPort(trimmed)
	if splitErr != nil || port == "" {
		return "", "", errors.New("endpoint must be an absolute unix socket path or loopback host:port")
	}
	ip := net.ParseIP(host)
	if ip == nil || !ip.IsLoopback() {
		return "", "", errors.New("non-loopback TCP endpoint rejected by host-only policy")
	}
	return "tcp", net.JoinHostPort(ip.String(), port), nil
}

func listenLocalEndpoint(endpoint string) (net.Listener, func(), error) {
	network, addr, err := parseLocalEndpoint(endpoint)
	if err != nil {
		return nil, nil, err
	}
	if network == "unix" {
		_ = os.Remove(addr)
		ln, err := net.Listen("unix", addr)
		if err != nil {
			return nil, nil, err
		}
		_ = os.Chmod(addr, 0o600)
		return ln, func() {
			_ = ln.Close()
			_ = os.Remove(addr)
		}, nil
	}
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return nil, nil, err
	}
	return ln, func() { _ = ln.Close() }, nil
}

func (d *CasDaemon) HashOne(absPath string) (string, error) {
	info, err := os.Stat(absPath)
	if err != nil {
		return "", err
	}
	if !info.Mode().IsRegular() {
		return "", errors.New("target is not a regular file")
	}
	size := info.Size()
	mtime := info.ModTime().UnixNano()

	d.mu.RLock()
	entry, ok := d.cache[absPath]
	d.mu.RUnlock()
	if ok && entry.size == size && entry.mtimeNano == mtime {
		d.cacheHits.Add(1)
		return entry.sha256Hex, nil
	}

	d.cacheMisses.Add(1)
	sum, err := hashFileSha256(absPath)
	if err != nil {
		return "", err
	}
	// Re-stat after hashing so concurrent in-flight writes cannot poison the cache.
	after, err := os.Stat(absPath)
	if err == nil && after.Mode().IsRegular() && after.Size() == size && after.ModTime().UnixNano() == mtime {
		d.mu.Lock()
		if len(d.cache) >= maxCasCacheEntries {
			// Bounded eviction: drop half the map rather than growing unbounded.
			removed := 0
			for k := range d.cache {
				delete(d.cache, k)
				removed++
				if removed >= maxCasCacheEntries/2 {
					break
				}
			}
		}
		d.cache[absPath] = casFileStamp{
			size:      size,
			mtimeNano: mtime,
			sha256Hex: sum,
		}
		d.mu.Unlock()
	}
	return sum, nil
}

func (d *CasDaemon) ScanBatch(root string, files []string) (map[string]string, error) {
	if root == "" {
		return nil, errors.New("missing root directory")
	}
	rootAbs, err := filepath.Abs(root)
	if err != nil {
		return nil, err
	}
	out := make(map[string]string, len(files))
	if len(files) == 0 {
		return out, nil
	}
	workers := runtime.NumCPU()
	if workers < 1 {
		workers = 1
	}
	sem := make(chan struct{}, workers)
	var mu sync.Mutex
	var wg sync.WaitGroup
	var firstErr error
	fail := func(err error) {
		mu.Lock()
		if firstErr == nil {
			firstErr = err
		}
		mu.Unlock()
	}
	for _, rel := range files {
		wg.Add(1)
		sem <- struct{}{}
		go func(rel string) {
			defer wg.Done()
			defer func() { <-sem }()
			target, err := resolveContainedPath(rootAbs, rel)
			if err != nil {
				fail(err)
				return
			}
			sum, err := d.HashOne(target)
			if err != nil {
				fail(err)
				return
			}
			mu.Lock()
			out[rel] = sum
			mu.Unlock()
		}(rel)
	}
	wg.Wait()
	if firstErr != nil {
		return nil, firstErr
	}
	return out, nil
}

func (d *CasDaemon) Stats() CasStats {
	d.mu.RLock()
	entries := len(d.cache)
	d.mu.RUnlock()
	return CasStats{
		Requests:      d.requests.Load(),
		CacheHits:     d.cacheHits.Load(),
		CacheMisses:   d.cacheMisses.Load(),
		CachedEntries: entries,
		ChunksEmitted: d.chunksEmitted.Load(),
	}
}

type casRpcRequest struct {
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method"`
	Root    string          `json:"root,omitempty"`
	Files   []string        `json:"files,omitempty"`
	File    string          `json:"file,omitempty"`
	MinSize int             `json:"minSize,omitempty"`
	AvgSize int             `json:"avgSize,omitempty"`
	MaxSize int             `json:"maxSize,omitempty"`
}

type casRpcError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

type casRpcResponse struct {
	ID     json.RawMessage `json:"id,omitempty"`
	Ok     bool            `json:"ok"`
	Hashes map[string]string `json:"hashes,omitempty"`
	Chunk  *ChunkManifest  `json:"chunk,omitempty"`
	Stats  *CasStats       `json:"stats,omitempty"`
	Error  *casRpcError    `json:"error,omitempty"`
}

func (d *CasDaemon) handleRpcLine(line []byte) casRpcResponse {
	d.requests.Add(1)
	var req casRpcRequest
	if err := json.Unmarshal(line, &req); err != nil {
		return casRpcResponse{
			Ok:    false,
			Error: &casRpcError{Code: "INVALID_JSON", Message: "malformed CAS RPC payload"},
		}
	}
	switch req.Method {
	case "scan":
		hashes, err := d.ScanBatch(req.Root, req.Files)
		if err != nil {
			return casRpcResponse{
				ID:    req.ID,
				Ok:    false,
				Error: &casRpcError{Code: "SCAN_FAILED", Message: "batch hash failed"},
			}
		}
		return casRpcResponse{ID: req.ID, Ok: true, Hashes: hashes}
	case "chunk":
		if req.Root == "" || req.File == "" {
			return casRpcResponse{
				ID:    req.ID,
				Ok:    false,
				Error: &casRpcError{Code: "INVALID_ARGUMENT", Message: "chunk requires root and relative file"},
			}
		}
		rootAbs, err := filepath.Abs(req.Root)
		if err != nil {
			return casRpcResponse{
				ID:    req.ID,
				Ok:    false,
				Error: &casRpcError{Code: "INVALID_ARGUMENT", Message: "invalid root path"},
			}
		}
		target, err := resolveContainedPath(rootAbs, req.File)
		if err != nil {
			return casRpcResponse{
				ID:    req.ID,
				Ok:    false,
				Error: &casRpcError{Code: "PATH_REJECTED", Message: "file escapes root"},
			}
		}
		manifest, err := ChunkFile(target, req.MinSize, req.AvgSize, req.MaxSize)
		if err != nil {
			return casRpcResponse{
				ID:    req.ID,
				Ok:    false,
				Error: &casRpcError{Code: "CHUNK_FAILED", Message: "FastCDC chunking failed"},
			}
		}
		d.chunksEmitted.Add(uint64(len(manifest.Chunks)))
		return casRpcResponse{ID: req.ID, Ok: true, Chunk: &manifest}
	case "stats":
		st := d.Stats()
		return casRpcResponse{ID: req.ID, Ok: true, Stats: &st}
	default:
		return casRpcResponse{
			ID:    req.ID,
			Ok:    false,
			Error: &casRpcError{Code: "UNKNOWN_METHOD", Message: "unsupported CAS RPC method"},
		}
	}
}

var errFrameTooLarge = errors.New("frame exceeds maximum byte allowance")

func readBoundedLine(r *bufio.Reader, maxBytes int) ([]byte, error) {
	var buf []byte
	for {
		frag, isPrefix, err := r.ReadLine()
		if len(frag) > 0 {
			if len(buf)+len(frag) > maxBytes {
				return nil, errFrameTooLarge
			}
			buf = append(buf, frag...)
		}
		if err != nil {
			if err == io.EOF && len(buf) > 0 {
				return buf, nil
			}
			return nil, err
		}
		if !isPrefix {
			return buf, nil
		}
	}
}

func (d *CasDaemon) ServeConn(conn net.Conn) {
	defer conn.Close()
	reader := bufio.NewReaderSize(conn, 64*1024)
	enc := json.NewEncoder(conn)
	for {
		line, err := readBoundedLine(reader, maxCasFrameBytes)
		if err != nil {
			if errors.Is(err, errFrameTooLarge) {
				_ = enc.Encode(casRpcResponse{
					Ok:    false,
					Error: &casRpcError{Code: "FRAME_TOO_LARGE", Message: "RPC frame exceeds 4 MiB limit"},
				})
			}
			return
		}
		if len(strings.TrimSpace(string(line))) == 0 {
			continue
		}
		resp := d.handleRpcLine(line)
		if err := enc.Encode(resp); err != nil {
			return
		}
	}
}

func (d *CasDaemon) Serve(ctx context.Context, ln net.Listener) error {
	go func() {
		<-ctx.Done()
		_ = ln.Close()
	}()
	var wg sync.WaitGroup
	for {
		conn, err := ln.Accept()
		if err != nil {
			if ctx.Err() != nil || errors.Is(err, net.ErrClosed) {
				wg.Wait()
				return nil
			}
			return err
		}
		wg.Add(1)
		go func(c net.Conn) {
			defer wg.Done()
			d.ServeConn(c)
		}(conn)
	}
}

func runCasDaemonCLI(listenAddr string) error {
	ln, cleanup, err := listenLocalEndpoint(listenAddr)
	if err != nil {
		return err
	}
	defer cleanup()
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	return NewCasDaemon().Serve(ctx, ln)
}
