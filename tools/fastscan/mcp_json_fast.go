package main

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"math/bits"
)

// rawJSONSpan is a half-open byte range within a JSON document.
type rawJSONSpan struct {
	start int
	end   int
}

// topLevelJSON holds the top-level members of a validated JSON-RPC object.
// The gateway only needs the envelope fields; large `params`/`result` values
// stay in the original frame and are forwarded without decoding.
type topLevelJSON struct {
	jsonrpc    rawJSONSpan
	hasJSONRPC bool
	method     rawJSONSpan
	hasMethod  bool
	id         rawJSONSpan
	hasID      bool
}

const maxFastTopLevelMembers = 32

// scanTopLevelJSONObject locates the top-level envelope members of an object
// that has already been validated with json.Valid. It returns ok=false for
// non-objects, duplicate members, escaped/non-ASCII keys, or unusually wide
// objects; those frames keep the map-based fallback so JSON semantics remain
// exact, including duplicate-key last-wins behavior.
func scanTopLevelJSONObject(data []byte) (topLevelJSON, bool) {
	var info topLevelJSON
	n := len(data)
	i := skipJSONSpace(data, 0)
	if i >= n || data[i] != '{' {
		return info, false
	}
	i++
	var keys [maxFastTopLevelMembers]rawJSONSpan
	keyCount := 0
	for {
		i = skipJSONSpace(data, i)
		if i >= n {
			return info, false
		}
		if data[i] == '}' {
			return info, true
		}
		if data[i] != '"' {
			return info, false
		}
		keyEnd, ok := scanJSONStringEnd(data, i)
		if !ok {
			return info, false
		}
		keyStart := i + 1
		keyLast := keyEnd - 1
		for _, c := range data[keyStart:keyLast] {
			if c < 0x20 || c >= 0x80 || c == '\\' {
				return info, false
			}
		}
		key := data[keyStart:keyLast]
		for k := 0; k < keyCount; k++ {
			if bytes.Equal(data[keys[k].start:keys[k].end], key) {
				return info, false
			}
		}
		if keyCount == len(keys) {
			return info, false
		}
		keys[keyCount] = rawJSONSpan{keyStart, keyLast}
		keyCount++

		i = skipJSONSpace(data, keyEnd)
		if i >= n || data[i] != ':' {
			return info, false
		}
		i = skipJSONSpace(data, i+1)
		if i >= n {
			return info, false
		}
		valueEnd, ok := scanJSONValueEnd(data, i)
		if !ok {
			return info, false
		}
		switch string(key) {
		case "jsonrpc":
			info.jsonrpc = rawJSONSpan{i, valueEnd}
			info.hasJSONRPC = true
		case "method":
			info.method = rawJSONSpan{i, valueEnd}
			info.hasMethod = true
		case "id":
			info.id = rawJSONSpan{i, valueEnd}
			info.hasID = true
		}
		i = skipJSONSpace(data, valueEnd)
		if i >= n {
			return info, false
		}
		switch data[i] {
		case ',':
			i++
		case '}':
			return info, true
		default:
			return info, false
		}
	}
}

func skipJSONSpace(data []byte, i int) int {
	for i < len(data) {
		switch data[i] {
		case ' ', '\t', '\n', '\r':
			i++
		default:
			return i
		}
	}
	return i
}

const (
	swarByteOnes  = uint64(0x0101010101010101)
	swarQuoteByte = uint64(0x2222222222222222)
	swarSlashByte = uint64(0x5c5c5c5c5c5c5c5c)
)

func scanJSONStringEnd(data []byte, start int) (int, bool) {
	n := len(data)
	if start >= n || data[start] != '"' {
		return 0, false
	}
	// SIMD scan handles the plain prefix (the whole string when unescaped).
	// If an escape appears, stop at the first backslash — never re-scan it.
	var i int
	for {
		relQuote := bytes.IndexByte(data[start+1:], '"')
		if relQuote < 0 {
			return 0, false
		}
		from := start + 1
		q := from + relQuote
		relEscape := bytes.IndexByte(data[from:q], '\\')
		if relEscape < 0 {
			return q + 1, true
		}
		i = from + relEscape
		break
	}
	// From the first escape onward, scan 8-byte SWAR words with hardware
	// trailing-zero counting. Dense escapes skip pairs in O(1) without the
	// function-call setup overhead of repeated tiny memchr windows.
	for i+8 <= n {
		word := binary.LittleEndian.Uint64(data[i : i+8])
		a := word ^ swarQuoteByte
		b := word ^ swarSlashByte
		mask := ((a - swarByteOnes) &^ a & 0x8080808080808080) |
			((b - swarByteOnes) &^ b & 0x8080808080808080)
		if mask == 0 {
			i += 8
			continue
		}
		pos := i + (bits.TrailingZeros64(mask) >> 3)
		if data[pos] == '"' {
			return pos + 1, true
		}
		if pos+1 >= n {
			return 0, false
		}
		i = pos + 2
	}
	for ; i < n; i++ {
		switch data[i] {
		case '"':
			return i + 1, true
		case '\\':
			if i+1 >= n {
				return 0, false
			}
			i++
		}
	}
	return 0, false
}

// nextJSONStructureByte returns the next quote or bracket, or -1.
// The scalar prefix avoids scanning the remaining frame repeatedly when
// structural characters are dense (e.g. arrays of vector coordinates).
// SIMD searches use bounded windows on long sparse runs, so every call
// examines only a constant extra number of bytes beyond the next hit.
func nextJSONStructureByte(data []byte) int {
	const prefix = 32
	const window = 1024
	i := 0
	for ; i < len(data) && i < prefix; i++ {
		switch data[i] {
		case '"', '{', '}', '[', ']':
			return i
		}
	}
	for i < len(data) {
		end := i + window
		if end > len(data) {
			end = len(data)
		}
		part := data[i:end]
		best := len(part)
		for _, c := range [...]byte{'"', '}', ']', '{', '['} {
			if p := bytes.IndexByte(part[:best], c); p >= 0 {
				best = p
			}
		}
		if best != len(part) {
			return i + best
		}
		i = end
	}
	return -1
}

func scanJSONValueEnd(data []byte, start int) (int, bool) {
	n := len(data)
	if start >= n {
		return 0, false
	}
	switch data[start] {
	case '"':
		return scanJSONStringEnd(data, start)
	case '{', '[':
		depth := 0
		for i := start; i < n; {
			switch data[i] {
			case '"':
				end, ok := scanJSONStringEnd(data, i)
				if !ok {
					return 0, false
				}
				i = end
			case '{', '[':
				depth++
				i++
			case '}', ']':
				depth--
				i++
				if depth == 0 {
					return i, true
				}
			default:
				rel := nextJSONStructureByte(data[i:])
				if rel < 0 {
					return 0, false
				}
				i += rel
			}
		}
		return 0, false
	default:
		i := start
		for i < n {
			switch data[i] {
			case ',', '}', ']', ' ', '\t', '\n', '\r':
				if i == start {
					return 0, false
				}
				return i, true
			}
			i++
		}
		return i, i > start
	}
}

// decodeJSONStringFast returns a JSON string value's decoded text. Plain
// strings without escapes are copied directly; escaped strings use the
// standard decoder so escape and UTF-8 replacement semantics stay exact.
func decodeJSONStringFast(raw []byte) (string, bool) {
	if len(raw) < 2 || raw[0] != '"' || raw[len(raw)-1] != '"' {
		return "", false
	}
	if bytes.IndexByte(raw[1:len(raw)-1], '\\') < 0 {
		return string(raw[1 : len(raw)-1]), true
	}
	var decoded string
	if err := json.Unmarshal(raw, &decoded); err != nil {
		return "", false
	}
	return decoded, true
}

func isValidJSONRpcIDRaw(raw []byte) bool {
	if len(raw) == 0 {
		return false
	}
	if raw[0] == '"' {
		return true
	}
	return raw[0] == '-' || (raw[0] >= '0' && raw[0] <= '9')
}
