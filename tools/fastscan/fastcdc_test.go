package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"hash"
	"io"
	"math/rand"
	"reflect"
	"sync"
	"testing"
	"testing/iotest"
)

// The functions below freeze the pre-optimization byte-at-a-time implementation
// from origin/main@5d51c2019. They are used only as a correctness oracle and as
// an in-process benchmark baseline for fastcdc.go.

func nextFastCdcCutBaseline(buf []byte, minSize, avgSize, maxSize int, maskS, maskL uint64) int {
	n := len(buf)
	if n <= minSize {
		return n
	}
	if n > maxSize {
		n = maxSize
	}
	normal := avgSize
	if normal > n {
		normal = n
	}
	var fp uint64
	i := minSize
	for ; i < normal; i++ {
		fp = (fp << 1) + gearTable[buf[i]]
		if (fp & maskS) == 0 {
			return i
		}
	}
	for ; i < n; i++ {
		fp = (fp << 1) + gearTable[buf[i]]
		if (fp & maskL) == 0 {
			return i
		}
	}
	return n
}

func chunkReaderBaseline(r io.Reader, minSize, avgSize, maxSize int) (ChunkManifest, error) {
	if minSize == 0 && avgSize == 0 && maxSize == 0 {
		minSize = DefaultMinChunkBytes
		avgSize = DefaultAvgChunkBytes
		maxSize = DefaultMaxChunkBytes
	}
	if err := validateChunkParams(minSize, avgSize, maxSize); err != nil {
		return ChunkManifest{}, err
	}
	maskS, maskL := fastCdcMasks(avgSize)
	rootHasher := sha256Pool.Get().(hash.Hash)
	rootHasher.Reset()
	defer sha256Pool.Put(rootHasher)
	window := make([]byte, maxSize*2)
	start, end := 0, 0
	var offset int64
	chunks := make([]ChunkDescriptor, 0, 32)
	eof := false

	for {
		for !eof && end-start < maxSize {
			if len(window)-end < maxSize && start > 0 {
				copy(window, window[start:end])
				end -= start
				start = 0
			}
			n, err := r.Read(window[end:])
			if n > 0 {
				end += n
				if offset+int64(end-start) > MaxChunkAssetBytes {
					return ChunkManifest{}, errors.New("asset exceeds 512 MiB chunking budget")
				}
			}
			if err == io.EOF {
				eof = true
				break
			}
			if err != nil {
				return ChunkManifest{}, err
			}
		}
		buffered := end - start
		if buffered == 0 {
			break
		}
		var cut int
		if buffered <= minSize && eof {
			cut = buffered
		} else {
			sampleLen := buffered
			if sampleLen > maxSize {
				sampleLen = maxSize
			}
			cut = nextFastCdcCutBaseline(window[start:start+sampleLen], minSize, avgSize, maxSize, maskS, maskL)
		}
		part := window[start : start+cut]
		_, _ = rootHasher.Write(part)
		sum := sha256.Sum256(part)
		chunks = append(chunks, ChunkDescriptor{
			Offset: offset,
			Length: cut,
			Sha256: sumSha256Hex(sum[:]),
		})
		offset += int64(cut)
		start += cut
	}

	var rootSum [sha256.Size]byte
	return ChunkManifest{
		TotalBytes: offset,
		RootSha256: sumSha256Hex(rootHasher.Sum(rootSum[:0])),
		Chunks:     chunks,
	}, nil
}

func deterministicBytes(n int, seed int64) []byte {
	rng := rand.New(rand.NewSource(seed))
	buf := make([]byte, n)
	_, _ = rng.Read(buf)
	return buf
}

func TestFastCdcCutMatchesBaseline(t *testing.T) {
	configs := [][3]int{
		{512, 1024, 2048},
		{2048, 8192, 32768},
		{4096, 16384, 65536},
		{1024, 65536, 131072},
		{512, 512 * 1024, 1024 * 1024},
	}
	for ci, cfg := range configs {
		minSize, avgSize, maxSize := cfg[0], cfg[1], cfg[2]
		maskS, maskL := fastCdcMasks(avgSize)
		data := deterministicBytes(maxSize+64, int64(20261218+ci))
		lengths := []int{
			0, 1, minSize - 1, minSize, minSize + 1, minSize + 7, minSize + 15, minSize + 16, minSize + 17,
			avgSize - 1, avgSize, avgSize + 1,
			maxSize - 1, maxSize, maxSize + 1, maxSize + 31,
		}
		for _, n := range lengths {
			if n < 0 || n > len(data) {
				continue
			}
			buf := data[:n]
			want := nextFastCdcCutBaseline(buf, minSize, avgSize, maxSize, maskS, maskL)
			got := nextFastCdcCut(buf, minSize, avgSize, maxSize, maskS, maskL)
			if got != want {
				t.Fatalf("config %v len %d: cut %d != baseline %d", cfg, n, got, want)
			}
		}
	}

	// Preserve behavior for edge parameter combinations callers can pass directly.
	edgeConfigs := [][3]int{
		{2048, 1024, 8192},
		{2048, 4096, 1024},
		{0, 1024, 2048},
	}
	edgeData := deterministicBytes(12288, 77)
	for _, cfg := range edgeConfigs {
		maskS, maskL := fastCdcMasks(cfg[1])
		for _, n := range []int{0, 1, 511, 1024, 2048, 2049, 4096, 8192, 12288} {
			buf := edgeData[:n]
			want := nextFastCdcCutBaseline(buf, cfg[0], cfg[1], cfg[2], maskS, maskL)
			got := nextFastCdcCut(buf, cfg[0], cfg[1], cfg[2], maskS, maskL)
			if got != want {
				t.Fatalf("edge config %v len %d: cut %d != baseline %d", cfg, n, got, want)
			}
		}
	}

	rng := rand.New(rand.NewSource(9917))
	for trial := 0; trial < 150; trial++ {
		minSize := 512 + rng.Intn(4096)
		avgSize := minSize*2 + rng.Intn(16384)
		maxSize := avgSize*2 + rng.Intn(65536)
		if maxSize > 4*1024*1024 {
			maxSize = 4 * 1024 * 1024
		}
		n := rng.Intn(maxSize + 128)
		buf := deterministicBytes(n, int64(trial)+1)
		maskS, maskL := fastCdcMasks(avgSize)
		want := nextFastCdcCutBaseline(buf, minSize, avgSize, maxSize, maskS, maskL)
		got := nextFastCdcCut(buf, minSize, avgSize, maxSize, maskS, maskL)
		if got != want {
			t.Fatalf("trial %d params (%d,%d,%d) len %d: cut %d != baseline %d", trial, minSize, avgSize, maxSize, n, got, want)
		}
	}
}

func TestChunkReaderMatchesBaselineManifest(t *testing.T) {
	configs := [][3]int{
		{0, 0, 0},
		{512, 1024, 2048},
		{2048, 8192, 32768},
		{1024, 65536, 131072},
	}
	sizes := []int{0, 1, 511, 512, 513, 4095, 4096, 4097, 16384, 65535, 65536, 131072 + 37, 262144 + 91}
	base := deterministicBytes(262144+128, 20261218)
	for _, cfg := range configs {
		for _, size := range sizes {
			if size > len(base) {
				continue
			}
			data := base[:size]
			want, wantErr := chunkReaderBaseline(bytes.NewReader(data), cfg[0], cfg[1], cfg[2])
			got, gotErr := ChunkReader(bytes.NewReader(data), cfg[0], cfg[1], cfg[2])
			if (wantErr != nil) != (gotErr != nil) || (wantErr != nil && wantErr.Error() != gotErr.Error()) {
				t.Fatalf("config %v size %d: errors differ: baseline=%v optimized=%v", cfg, size, wantErr, gotErr)
			}
			if wantErr != nil {
				continue
			}
			if !reflect.DeepEqual(want, got) {
				t.Fatalf("config %v size %d: manifest differs (chunks %d vs %d)", cfg, size, len(want.Chunks), len(got.Chunks))
			}
			wantJSON, err := json.Marshal(want)
			if err != nil {
				t.Fatal(err)
			}
			gotJSON, err := json.Marshal(got)
			if err != nil {
				t.Fatal(err)
			}
			if !bytes.Equal(wantJSON, gotJSON) {
				t.Fatalf("config %v size %d: JSON manifest differs", cfg, size)
			}
		}
	}

	// Streaming and partial-read behavior must remain byte-identical.
	large := deterministicBytes(1<<20, 4040)
	for _, cfg := range [][3]int{{0, 0, 0}, {2048, 8192, 32768}} {
		want, err := chunkReaderBaseline(bytes.NewReader(large), cfg[0], cfg[1], cfg[2])
		if err != nil {
			t.Fatal(err)
		}
		partial, err := ChunkReader(iotest.OneByteReader(bytes.NewReader(large[:64*1024])), cfg[0], cfg[1], cfg[2])
		if err != nil {
			t.Fatal(err)
		}
		wantPartial, err := chunkReaderBaseline(iotest.OneByteReader(bytes.NewReader(large[:64*1024])), cfg[0], cfg[1], cfg[2])
		if err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(wantPartial, partial) {
			t.Fatalf("config %v: partial-read manifest differs", cfg)
		}
		whole, err := ChunkReader(bytes.NewReader(large), cfg[0], cfg[1], cfg[2])
		if err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(want, whole) {
			t.Fatalf("config %v: whole manifest differs under pooled window", cfg)
		}
		chunked, err := ChunkReader(&irregularChunkReader{data: large}, cfg[0], cfg[1], cfg[2])
		if err != nil {
			t.Fatal(err)
		}
		wantChunked, err := chunkReaderBaseline(&irregularChunkReader{data: large}, cfg[0], cfg[1], cfg[2])
		if err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(wantChunked, chunked) {
			t.Fatalf("config %v: irregular-read manifest differs", cfg)
		}
	}
}

type irregularChunkReader struct {
	data []byte
	pos  int
}

func (r *irregularChunkReader) Read(p []byte) (int, error) {
	if r.pos >= len(r.data) {
		return 0, io.EOF
	}
	sizes := [...]int{1, 7, 13, 64, 333, 1024, 4096}
	limit := sizes[(r.pos/17)%len(sizes)]
	if limit > len(p) {
		limit = len(p)
	}
	remaining := len(r.data) - r.pos
	if limit > remaining {
		limit = remaining
	}
	n := copy(p[:limit], r.data[r.pos:])
	r.pos += n
	return n, nil
}

type failingChunkReader struct {
	data []byte
	err  error
	done bool
}

func (r *failingChunkReader) Read(p []byte) (int, error) {
	if len(r.data) > 0 {
		n := copy(p, r.data)
		r.data = r.data[n:]
		return n, nil
	}
	if !r.done {
		r.done = true
		return 0, r.err
	}
	return 0, io.EOF
}

func TestChunkReaderReleasesWindowOnReadError(t *testing.T) {
	sentinel := errors.New("injected read failure")
	payload := deterministicBytes(4096, 11)
	data := append(deterministicBytes(8192, 12), payload...)
	_, wantErr := chunkReaderBaseline(&failingChunkReader{data: data, err: sentinel}, 0, 0, 0)
	_, gotErr := ChunkReader(&failingChunkReader{data: data, err: sentinel}, 0, 0, 0)
	if !errors.Is(wantErr, sentinel) || !errors.Is(gotErr, sentinel) {
		t.Fatalf("read error not propagated: baseline=%v optimized=%v", wantErr, gotErr)
	}
	// Pooled window must still be usable and clean after an error return.
	want, err := chunkReaderBaseline(bytes.NewReader(payload), 0, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	got, err := ChunkReader(bytes.NewReader(payload), 0, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(want, got) {
		t.Fatal("pooled window produced stale data after read error")
	}
}

func TestChunkReaderConcurrentWindowPool(t *testing.T) {
	const workers = 8
	datasets := make([][]byte, workers)
	want := make([]ChunkManifest, workers)
	for i := 0; i < workers; i++ {
		datasets[i] = deterministicBytes(128*1024+i*137, int64(500+i))
		m, err := chunkReaderBaseline(bytes.NewReader(datasets[i]), 2048, 8192, 32768)
		if err != nil {
			t.Fatal(err)
		}
		want[i] = m
	}
	var wg sync.WaitGroup
	errCh := make(chan error, workers)
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			for round := 0; round < 3; round++ {
				got, err := ChunkReader(bytes.NewReader(datasets[i]), 2048, 8192, 32768)
				if err != nil {
					errCh <- err
					return
				}
				if !reflect.DeepEqual(want[i], got) {
					errCh <- errors.New("concurrent pooled window manifest mismatch")
					return
				}
			}
		}(i)
	}
	wg.Wait()
	close(errCh)
	for err := range errCh {
		t.Fatal(err)
	}
}

type cutScanFunc func(buf []byte, minSize, avgSize, maxSize int, maskS, maskL uint64) int

func scanFastCdcChunks(fn cutScanFunc, data []byte, minSize, avgSize, maxSize int) int {
	maskS, maskL := fastCdcMasks(avgSize)
	total := 0
	for pos := 0; pos < len(data); {
		cut := fn(data[pos:], minSize, avgSize, maxSize, maskS, maskL)
		total += cut
		pos += cut
	}
	return total
}

func BenchmarkNextFastCdcCutScan(b *testing.B) {
	data := deterministicBytes(4<<20, 20261218)
	configs := []struct {
		name             string
		minSize, avgSize int
		maxSize          int
	}{
		{"default-4k-16k-64k", 4096, 16384, 65536},
		{"small-2k-8k-32k", 2048, 8192, 32768},
	}
	impls := []struct {
		name string
		fn   cutScanFunc
	}{
		{"baseline", nextFastCdcCutBaseline},
		{"optimized", nextFastCdcCut},
	}
	for _, cfg := range configs {
		for _, impl := range impls {
			b.Run(cfg.name+"/"+impl.name, func(b *testing.B) {
				b.ReportAllocs()
				b.SetBytes(int64(len(data)))
				var total int
				for i := 0; i < b.N; i++ {
					total += scanFastCdcChunks(impl.fn, data, cfg.minSize, cfg.avgSize, cfg.maxSize)
				}
				if total == 0 {
					b.Fatal("unexpected zero scan total")
				}
			})
		}
	}
}

func BenchmarkChunkReader(b *testing.B) {
	data := deterministicBytes(8<<20, 20261218)
	configs := []struct {
		name             string
		minSize, avgSize int
		maxSize          int
	}{
		{"default", 0, 0, 0},
		{"2k-8k-32k", 2048, 8192, 32768},
	}
	impls := []struct {
		name string
		fn   func(io.Reader, int, int, int) (ChunkManifest, error)
	}{
		{"baseline", chunkReaderBaseline},
		{"optimized", ChunkReader},
	}
	for _, cfg := range configs {
		for _, impl := range impls {
			b.Run(cfg.name+"/"+impl.name, func(b *testing.B) {
				b.ReportAllocs()
				b.SetBytes(int64(len(data)))
				for i := 0; i < b.N; i++ {
					if _, err := impl.fn(bytes.NewReader(data), cfg.minSize, cfg.avgSize, cfg.maxSize); err != nil {
						b.Fatal(err)
					}
				}
			})
		}
	}
}
