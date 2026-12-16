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

func nextFastCdcCut(buf []byte, minSize, avgSize, maxSize int, maskS, maskL uint64) int {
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

func validateChunkParams(minSize, avgSize, maxSize int) error {
	if minSize < 512 || avgSize < minSize*2 || maxSize < avgSize*2 || maxSize > 4*1024*1024 {
		return errors.New("invalid FastCDC chunk bounds (require 512 <= min*2 <= avg && avg*2 <= max <= 4MiB)")
	}
	return nil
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
	window := make([]byte, maxSize*2)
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
