package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math/rand"
	"net"
	"os"
	"path/filepath"
	"reflect"
	"sync"
	"testing"
	"testing/iotest"
	"time"
)

func TestHashBatchRejectsPathTraversalAndMatchesSha256(t *testing.T) {
	dir := t.TempDir()
	payload := []byte("futureox-design-cas-verification")
	if err := os.WriteFile(filepath.Join(dir, "doc.fd"), payload, 0o600); err != nil {
		t.Fatal(err)
	}
	hashes, err := hashBatch(dir, []string{"doc.fd"})
	if err != nil {
		t.Fatalf("hashBatch failed: %v", err)
	}
	sum := sha256.Sum256(payload)
	if got, want := hashes["doc.fd"], hex.EncodeToString(sum[:]); got != want {
		t.Fatalf("digest mismatch: got %s want %s", got, want)
	}
	if _, err := hashBatch(dir, []string{"../escape.txt"}); err == nil {
		t.Fatal("expected path traversal outside root to fail closed")
	}
}

func TestFastCdcShiftResilienceAndExactReconstruction(t *testing.T) {
	rng := rand.New(rand.NewSource(20261213))
	base := make([]byte, 256*1024)
	if _, err := rng.Read(base); err != nil {
		t.Fatal(err)
	}

	m1, err := ChunkReader(bytes.NewReader(base), 2048, 8192, 32768)
	if err != nil {
		t.Fatalf("ChunkReader base failed: %v", err)
	}
	if m1.TotalBytes != int64(len(base)) || len(m1.Chunks) < 8 {
		t.Fatalf("unexpected chunk manifest: total=%d chunks=%d", m1.TotalBytes, len(m1.Chunks))
	}
	wantSum := sha256.Sum256(base)
	if m1.RootSha256 != hex.EncodeToString(wantSum[:]) {
		t.Fatalf("root sha256 mismatch: got %s", m1.RootSha256)
	}

	var cursor int64
	known := make(map[string]bool, len(m1.Chunks))
	for _, c := range m1.Chunks {
		if c.Offset != cursor || c.Length <= 0 {
			t.Fatalf("non-contiguous chunk at %+v (cursor=%d)", c, cursor)
		}
		cursor += int64(c.Length)
		known[c.Sha256] = true
	}
	if cursor != int64(len(base)) {
		t.Fatalf("chunks did not cover full asset: %d != %d", cursor, len(base))
	}

	// Prepend an unaligned 137-byte header edit and verify FastCDC resynchronizes.
	edited := append([]byte(bytes.Repeat([]byte("X"), 137)), base...)
	m2, err := ChunkReader(bytes.NewReader(edited), 2048, 8192, 32768)
	if err != nil {
		t.Fatalf("ChunkReader edited failed: %v", err)
	}
	reused := 0
	for _, c := range m2.Chunks {
		if known[c.Sha256] {
			reused++
		}
	}
	if reused < len(m1.Chunks)/2 {
		t.Fatalf("FastCDC failed shift-resilience: reused only %d of %d chunks", reused, len(m1.Chunks))
	}
}

func TestFastCdcStableBoundariesAcrossPartialReads(t *testing.T) {
	rng := rand.New(rand.NewSource(20261213))
	data := make([]byte, 1<<20)
	if _, err := rng.Read(data); err != nil {
		t.Fatal(err)
	}
	whole, err := ChunkReader(bytes.NewReader(data), 0, 0, 0)
	if err != nil {
		t.Fatalf("whole reader failed: %v", err)
	}
	partial, err := ChunkReader(iotest.OneByteReader(bytes.NewReader(data)), 0, 0, 0)
	if err != nil {
		t.Fatalf("partial reader failed: %v", err)
	}
	if !reflect.DeepEqual(whole, partial) {
		t.Fatalf("chunk manifest changed under partial reads")
	}
	if len(whole.Chunks) != 57 || whole.TotalBytes != int64(len(data)) {
		t.Fatalf("unexpected chunk boundary baseline: chunks=%d total=%d", len(whole.Chunks), whole.TotalBytes)
	}
	var fingerprint bytes.Buffer
	for _, c := range whole.Chunks {
		fmt.Fprintf(&fingerprint, "%d:%d:%s\n", c.Offset, c.Length, c.Sha256)
	}
	fmt.Fprintf(&fingerprint, "%d:%s\n", whole.TotalBytes, whole.RootSha256)
	if got := fmt.Sprintf("%x", sha256.Sum256(fingerprint.Bytes())); got != "950c28b3e3bcff69b13dfcf237791c267b557db6abd7b0762e94b18fdcf60405" {
		t.Fatalf("chunk boundary fingerprint changed: %s", got)
	}
}

func TestCasDaemonCacheInvalidationAndFailClosedEndpointPolicy(t *testing.T) {
	if _, _, err := parseLocalEndpoint("0.0.0.0:9123"); err == nil {
		t.Fatal("wildcard bind 0.0.0.0 must be rejected fail-closed")
	}
	if _, _, err := parseLocalEndpoint("192.168.1.10:9123"); err == nil {
		t.Fatal("LAN bind 192.168.1.10 must be rejected fail-closed")
	}

	dir := t.TempDir()
	file := filepath.Join(dir, "scene.fd")
	if err := os.WriteFile(file, []byte("revision-1"), 0o600); err != nil {
		t.Fatal(err)
	}

	ln, cleanup, err := listenLocalEndpoint("127.0.0.1:0")
	if err != nil {
		t.Fatalf("listenLocalEndpoint loopback failed: %v", err)
	}
	defer cleanup()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	daemon := NewCasDaemon()
	go func() { _ = daemon.Serve(ctx, ln) }()

	conn, err := net.Dial("tcp", ln.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()

	enc := json.NewEncoder(conn)
	dec := json.NewDecoder(conn)

	callScan := func() map[string]string {
		t.Helper()
		if err := enc.Encode(map[string]any{
			"id":     1,
			"method": "scan",
			"root":   dir,
			"files":  []string{"scene.fd"},
		}); err != nil {
			t.Fatal(err)
		}
		var resp casRpcResponse
		if err := dec.Decode(&resp); err != nil {
			t.Fatal(err)
		}
		if !resp.Ok {
			t.Fatalf("scan failed: %+v", resp.Error)
		}
		return resp.Hashes
	}

	first := callScan()["scene.fd"]
	second := callScan()["scene.fd"]
	if first != second {
		t.Fatalf("expected deterministic cached digest: %s vs %s", first, second)
	}
	st1 := daemon.Stats()
	if st1.CacheMisses != 1 || st1.CacheHits != 1 {
		t.Fatalf("expected 1 miss + 1 hit, got %+v", st1)
	}

	// Mutate file contents + mtime and verify immediate cache invalidation.
	future := time.Now().Add(2 * time.Second)
	if err := os.WriteFile(file, []byte("revision-2-updated"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(file, future, future); err != nil {
		t.Fatal(err)
	}
	third := callScan()["scene.fd"]
	if third == first {
		t.Fatal("stale digest returned after file modification")
	}
	st2 := daemon.Stats()
	if st2.CacheMisses != 2 {
		t.Fatalf("expected second miss after mutation, got %+v", st2)
	}
}

func TestMcpGatewayMultiplexesConcurrentClientsWithoutIdCollision(t *testing.T) {
	upstreamClientSide, upstreamServerSide := net.Pipe()
	defer upstreamClientSide.Close()
	defer upstreamServerSide.Close()

	// Simulated authoritative MCP upstream echoing `[method, callerTag]` out of order.
	go func() {
		scanner := bufio.NewScanner(upstreamServerSide)
		var writeMu sync.Mutex
		for scanner.Scan() {
			line := append([]byte(nil), scanner.Bytes()...)
			go func(raw []byte) {
				var msg map[string]any
				if json.Unmarshal(raw, &msg) != nil {
					return
				}
				id, hasID := msg["id"]
				if !hasID {
					return
				}
				params, _ := msg["params"].(map[string]any)
				reply, _ := json.Marshal(map[string]any{
					"jsonrpc": "2.0",
					"id":      id,
					"result": map[string]any{
						"echoTag": params["tag"],
						"method":  msg["method"],
					},
				})
				writeMu.Lock()
				_, _ = upstreamServerSide.Write(append(reply, '\n'))
				writeMu.Unlock()
			}(line)
		}
	}()

	ln, cleanup, err := listenLocalEndpoint("127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer cleanup()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	gw := NewMcpGateway(upstreamClientSide)
	go func() { _ = gw.Serve(ctx, ln) }()

	const clients = 6
	const reqsPerClient = 12
	var wg sync.WaitGroup
	errCh := make(chan error, clients*reqsPerClient)

	for c := 0; c < clients; c++ {
		wg.Add(1)
		go func(clientIdx int) {
			defer wg.Done()
			conn, err := net.Dial("tcp", ln.Addr().String())
			if err != nil {
				errCh <- err
				return
			}
			defer conn.Close()
			enc := json.NewEncoder(conn)
			dec := json.NewDecoder(conn)

			// Intentionally reuse identical request IDs (1..reqsPerClient) across all 6 clients!
			for r := 1; r <= reqsPerClient; r++ {
				tag := fmt.Sprintf("client-%d-req-%d", clientIdx, r)
				var reqID any = r
				if r%2 == 0 {
					reqID = fmt.Sprintf("str-%d", r)
				}
				if err := enc.Encode(map[string]any{
					"jsonrpc": "2.0",
					"id":      reqID,
					"method":  "tools/call",
					"params":  map[string]any{"tag": tag},
				}); err != nil {
					errCh <- err
					return
				}
				var resp struct {
					JSONRPC string `json:"jsonrpc"`
					ID      any    `json:"id"`
					Result  struct {
						EchoTag string `json:"echoTag"`
						Method  string `json:"method"`
					} `json:"result"`
				}
				if err := dec.Decode(&resp); err != nil {
					errCh <- err
					return
				}
				if resp.Result.EchoTag != tag {
					errCh <- fmt.Errorf("cross-client routing leak: got %q want %q", resp.Result.EchoTag, tag)
					return
				}
				if fmt.Sprintf("%v", resp.ID) != fmt.Sprintf("%v", reqID) {
					errCh <- fmt.Errorf("restored ID mismatch: got %v want %v", resp.ID, reqID)
					return
				}
			}
		}(c)
	}

	wg.Wait()
	close(errCh)
	for err := range errCh {
		t.Fatal(err)
	}

	st := gw.Stats()
	wantTotal := uint64(clients * reqsPerClient)
	if st.RoutedRequests != wantTotal || st.RoutedResponses != wantTotal || st.RejectedFrames != 0 {
		t.Fatalf("unexpected gateway stats: %+v", st)
	}
}
