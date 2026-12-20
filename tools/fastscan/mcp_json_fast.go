package main

import (
	"bytes"
	"encoding/json"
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

func scanJSONStringEnd(data []byte, start int) (int, bool) {
	if start >= len(data) || data[start] != '"' {
		return 0, false
	}
	for i := start + 1; i < len(data); i++ {
		switch data[i] {
		case '"':
			return i + 1, true
		case '\\':
			if i+1 >= len(data) {
				return 0, false
			}
			i++
		}
	}
	return 0, false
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
		for i := start; i < n; i++ {
			switch data[i] {
			case '"':
				end, ok := scanJSONStringEnd(data, i)
				if !ok {
					return 0, false
				}
				i = end - 1
			case '{', '[':
				depth++
			case '}', ']':
				depth--
				if depth == 0 {
					return i + 1, true
				}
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
