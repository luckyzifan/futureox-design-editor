// Deterministic FastCDC (Gear-hash Content-Defined Chunking) for `.fd`, `.fig`,
// `.sketch`, and offline font-pack delta synchronization.
//
// Uses a SplitMix64-generated 256-entry 64-bit gear table and normalized
// two-stage FastCDC masks (`maskS` before `avgSize`, `maskL` after `avgSize`)
// so insertions/edits near the start of a multi-megabyte design document shift
// at most 1-2 local chunks while preserving >80% downstream chunk SHA-256 hits.
package main

import (
	"crypto/sha256"
	"errors"
	"hash"
	"io"
	"math/bits"
	"os"
	"sync"
)

const lowerHexDigits = "0123456789abcdef"

func sumSha256Hex(sum []byte) string {
	var encoded [sha256.Size * 2]byte
	for i, b := range sum {
		encoded[i*2] = lowerHexDigits[b>>4]
		encoded[i*2+1] = lowerHexDigits[b&0x0f]
	}
	return string(encoded[:len(sum)*2])
}

const (
	DefaultMinChunkBytes = 4 * 1024
	DefaultAvgChunkBytes = 16 * 1024
	DefaultMaxChunkBytes = 64 * 1024
	MaxChunkAssetBytes   = 512 * 1024 * 1024
)

type ChunkDescriptor struct {
	Offset int64  `json:"offset"`
	Length int    `json:"length"`
	Sha256 string `json:"sha256"`
}

type ChunkManifest struct {
	TotalBytes int64             `json:"totalBytes"`
	RootSha256 string            `json:"rootSha256"`
	Chunks     []ChunkDescriptor `json:"chunks"`
}

var gearTable = buildGearTable()

func buildGearTable() [256]uint64 {
	var table [256]uint64
	state := uint64(0x4655545552454F58) // "FUTUREOX" deterministic seed
	for i := 0; i < 256; i++ {
		state += 0x9E3779B97F4A7C15
		z := state
		z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9
		z = (z ^ (z >> 27)) * 0x94D049BB133111EB
		z = z ^ (z >> 31)
		table[i] = z
	}
	return table
}

func fastCdcMasks(avgSize int) (maskS uint64, maskL uint64) {
	b := bits.Len(uint(avgSize)) - 1
	if b < 8 {
		b = 8
	}
	if b > 24 {
		b = 24
	}
	// Left-aligned masks over the top bits of the shifted 64-bit gear hash.
	bitsS := uint(b + 2)
	bitsL := uint(b - 2)
	maskS = ((uint64(1) << bitsS) - 1) << (64 - bitsS)
	maskL = ((uint64(1) << bitsL) - 1) << (64 - bitsL)
	return maskS, maskL
}

// cutRegion16 scans data with one FastCDC mask using algebraically fused Gear
// steps. The Gear recurrence fp' = (fp<<1) + g[b] is linear over uint64, so for
// byte pairs h = (g0<<1) + g1 each 8-byte block evaluates as
//
//	fp1 = fp<<1 + g0
//	fp2 = fp<<2 + h0
//	fp3 = fp2<<1 + g2
//	fp4 = fp2<<2 + h1
//
// and likewise for fp5..fp8. This preserves every intermediate fingerprint
// (and therefore every cut position) bit-for-bit while shortening the
// loop-carried dependency chain and eliminating per-byte slice bounds checks.
// The loop is unrolled to 16 bytes to amortize slice re-slicing, with a scalar
// tail for the final 0..15 bytes. It returns the cut offset within data, or -1
// with the updated fingerprint when the mask never matched.
func cutRegion16(data []byte, fp uint64, mask uint64, gt *[256]uint64) (int, uint64) {
	_ = gt[0] // hoist the nil check out of the scan loop; gt is always &gearTable
	orig := len(data)
	for len(data) >= 16 {
		// First 8 bytes.
		g0 := gt[data[0]]
		g1 := gt[data[1]]
		g2 := gt[data[2]]
		g3 := gt[data[3]]
		g4 := gt[data[4]]
		g5 := gt[data[5]]
		g6 := gt[data[6]]
		g7 := gt[data[7]]
		h0 := (g0 << 1) + g1
		h1 := (g2 << 1) + g3
		h2 := (g4 << 1) + g5
		h3 := (g6 << 1) + g7
		fp1 := (fp << 1) + g0
		fp2 := (fp << 2) + h0
		fp3 := (fp2 << 1) + g2
		fp4 := (fp2 << 2) + h1
		fp5 := (fp4 << 1) + g4
		fp6 := (fp4 << 2) + h2
		fp7 := (fp6 << 1) + g6
		fp8 := (fp6 << 2) + h3
		if fp1&mask == 0 {
			return orig - len(data), 0
		}
		if fp2&mask == 0 {
			return orig - len(data) + 1, 0
		}
		if fp3&mask == 0 {
			return orig - len(data) + 2, 0
		}
		if fp4&mask == 0 {
			return orig - len(data) + 3, 0
		}
		if fp5&mask == 0 {
			return orig - len(data) + 4, 0
		}
		if fp6&mask == 0 {
			return orig - len(data) + 5, 0
		}
		if fp7&mask == 0 {
			return orig - len(data) + 6, 0
		}
		if fp8&mask == 0 {
			return orig - len(data) + 7, 0
		}
		fp = fp8

		// Second 8 bytes.
		g8 := gt[data[8]]
		g9 := gt[data[9]]
		g10 := gt[data[10]]
		g11 := gt[data[11]]
		g12 := gt[data[12]]
		g13 := gt[data[13]]
		g14 := gt[data[14]]
		g15 := gt[data[15]]
		h4 := (g8 << 1) + g9
		h5 := (g10 << 1) + g11
		h6 := (g12 << 1) + g13
		h7 := (g14 << 1) + g15
		fp9 := (fp << 1) + g8
		fp10 := (fp << 2) + h4
		fp11 := (fp10 << 1) + g10
		fp12 := (fp10 << 2) + h5
		fp13 := (fp12 << 1) + g12
		fp14 := (fp12 << 2) + h6
		fp15 := (fp14 << 1) + g14
		fp16 := (fp14 << 2) + h7
		if fp9&mask == 0 {
			return orig - len(data) + 8, 0
		}
		if fp10&mask == 0 {
			return orig - len(data) + 9, 0
		}
		if fp11&mask == 0 {
			return orig - len(data) + 10, 0
		}
		if fp12&mask == 0 {
			return orig - len(data) + 11, 0
		}
		if fp13&mask == 0 {
			return orig - len(data) + 12, 0
		}
		if fp14&mask == 0 {
			return orig - len(data) + 13, 0
		}
		if fp15&mask == 0 {
			return orig - len(data) + 14, 0
		}
		if fp16&mask == 0 {
			return orig - len(data) + 15, 0
		}
		fp = fp16
		data = data[16:]
	}
	base := orig - len(data)
	for j := 0; j < len(data); j++ {
		fp = (fp << 1) + gt[data[j]]
		if fp&mask == 0 {
			return base + j, 0
		}
	}
	return -1, fp
}

func nextFastCdcCut(buf []byte, minSize, avgSize, maxSize int, maskS, maskL uint64) int {
	n := len(buf)
	if n <= minSize {
		return n
	}
	if n > maxSize {
		n = maxSize
	}
	if n <= minSize {
		return n
	}
	normal := avgSize
	if normal > n {
		normal = n
	}
	gt := &gearTable
	var fp uint64
	if normal > minSize {
		cut, nextFP := cutRegion16(buf[minSize:normal], 0, maskS, gt)
		if cut >= 0 {
			return minSize + cut
		}
		fp = nextFP
	}
	if normal < n {
		start := normal
		if start < minSize {
			start = minSize
		}
		if cut, _ := cutRegion16(buf[start:n], fp, maskL, gt); cut >= 0 {
			return start + cut
		}
	}
	return n
}

func validateChunkParams(minSize, avgSize, maxSize int) error {
	if minSize < 512 || avgSize < minSize*2 || maxSize < avgSize*2 || maxSize > 4*1024*1024 {
		return errors.New("invalid FastCDC chunk bounds (require 512 <= min*2 <= avg && avg*2 <= max <= 4MiB)")
	}
	return nil
}

// maxPooledChunkWindowBytes bounds per-P reuse to the default 2*maxSize scan
// window (128 KiB); callers requesting larger maxSize chunks allocate directly.
const maxPooledChunkWindowBytes = DefaultMaxChunkBytes * 2

var chunkWindowPool = sync.Pool{
	New: func() any {
		buf := make([]byte, 0)
		return &buf
	},
}

func acquireChunkWindow(size int) ([]byte, *[]byte) {
	if size > maxPooledChunkWindowBytes {
		return make([]byte, size), nil
	}
	ptr := chunkWindowPool.Get().(*[]byte)
	if cap(*ptr) < size {
		*ptr = make([]byte, size)
	}
	return (*ptr)[:size], ptr
}

func releaseChunkWindow(ptr *[]byte) {
	if ptr != nil {
		chunkWindowPool.Put(ptr)
	}
}

// ChunkReader streams r into deterministic FastCDC chunks with bounded memory.
func ChunkReader(r io.Reader, minSize, avgSize, maxSize int) (ChunkManifest, error) {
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
	window, windowPtr := acquireChunkWindow(maxSize * 2)
	defer releaseChunkWindow(windowPtr)
	start, end := 0, 0
	var offset int64
	chunks := make([]ChunkDescriptor, 0, 32)
	eof := false

	for {
		for !eof && end-start < maxSize {
			if len(window)-end < maxSize && start > 0 {
				// Compact only when the read tail can no longer hold a full scan
				// window instead of shifting the leftover after every chunk.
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
			cut = nextFastCdcCut(window[start:start+sampleLen], minSize, avgSize, maxSize, maskS, maskL)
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

func ChunkFile(absPath string, minSize, avgSize, maxSize int) (ChunkManifest, error) {
	info, err := os.Stat(absPath)
	if err != nil {
		return ChunkManifest{}, err
	}
	if !info.Mode().IsRegular() {
		return ChunkManifest{}, errors.New("chunk target must be a regular file")
	}
	if info.Size() > MaxChunkAssetBytes {
		return ChunkManifest{}, errors.New("asset exceeds 512 MiB chunking budget")
	}
	f, err := os.Open(absPath)
	if err != nil {
		return ChunkManifest{}, err
	}
	defer f.Close()
	return ChunkReader(f, minSize, avgSize, maxSize)
}
