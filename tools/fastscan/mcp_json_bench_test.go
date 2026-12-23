package main

import (
	"encoding/json"
	"math/rand"
	"strings"
	"testing"
)

// Reference byte-by-byte scanners retained as test oracles for the fast
// memchr-style (bytes.IndexByte) scanners. Keep semantics identical even for
// inputs that were not pre-validated with json.Valid.
func referenceScanJSONStringEnd(data []byte, start int) (int, bool) {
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

func referenceScanJSONValueEnd(data []byte, start int) (int, bool) {
	n := len(data)
	if start >= n {
		return 0, false
	}
	switch data[start] {
	case '"':
		return referenceScanJSONStringEnd(data, start)
	case '{', '[':
		depth := 0
		for i := start; i < n; i++ {
			switch data[i] {
			case '"':
				end, ok := referenceScanJSONStringEnd(data, i)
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

func TestFastJSONScannersMatchReferenceByteForByte(t *testing.T) {
	inputs := [][]byte{
		[]byte(`""`), []byte(`"abc"`), []byte(`"a\"b\\c\\\\"`), []byte(`"unterminated`), []byte(`"trailing\`),
		[]byte(`{}`), []byte(`{"a":[1,{"b":"}\"}],"c":true}tail`), []byte(`{"unclosed":"x\"}`), []byte(`[1,2,]`), []byte(`[}`),
		[]byte(`{ "a" : "x" , "id" : 12 }`), []byte(`{ "id": null }`), []byte(`{,}`), []byte(`"a` + "\x00\n" + `b"`),
	}
	for _, at := range []int{126, 127, 128, 129, 254, 255, 256, 257, 4094, 4095, 4096} {
		for _, tail := range []string{`\"x\"y"`, `\\"next"`, `\\\"`, `abc"rest"`, `\`, `a\"end"`, strings.Repeat("x", 300) + `"`} {
			inputs = append(inputs, []byte(`"`+strings.Repeat("a", at)+tail))
			inputs = append(inputs, []byte(`{"k":"`+strings.Repeat("b", at)+tail+`","id":7}`))
		}
	}
	// Exhaustive 2-byte combinations catch SWAR borrow-bit false positives.
	for a := 0; a < 256; a++ {
		for b := 0; b < 256; b++ {
			inputs = append(inputs, []byte{'"', byte(a), byte(b), '"', 'x'}, []byte{'"', 'a', byte(a), '\\', byte(b), '"'})
		}
	}
	rng := rand.New(rand.NewSource(0x4655545552454F58))
	alphabet := []byte(`"\\{}[],: abcxyz012\t\n\r`)
	for i := 0; i < 40_000; i++ {
		n := 1 + rng.Intn(128)
		buf := make([]byte, n)
		for j := range buf {
			buf[j] = alphabet[rng.Intn(len(alphabet))]
		}
		inputs = append(inputs, buf)
	}
	for idx, data := range inputs {
		for start := 0; start <= len(data); start += max(1, len(data)/7) {
			gotEnd, gotOK := scanJSONStringEnd(data, start)
			wantEnd, wantOK := referenceScanJSONStringEnd(data, start)
			if gotEnd != wantEnd || gotOK != wantOK {
				t.Fatalf("case %d string start=%d: got (%d,%v), want (%d,%v) data=%q", idx, start, gotEnd, gotOK, wantEnd, wantOK, data)
			}
			gotEnd, gotOK = scanJSONValueEnd(data, start)
			wantEnd, wantOK = referenceScanJSONValueEnd(data, start)
			if gotEnd != wantEnd || gotOK != wantOK {
				t.Fatalf("case %d value start=%d: got (%d,%v), want (%d,%v) data=%q", idx, start, gotEnd, gotOK, wantEnd, wantOK, data)
			}
		}
	}
}

func BenchmarkMCPGatewayScanPhases1MiB(b *testing.B) {
	plain := strings.Repeat("a", 1<<20)
	var escaped strings.Builder
	for i := 0; i < (1<<20)/16; i++ {
		escaped.WriteString(`abc\"def\\ghi`)
		escaped.WriteString("世界")
	}
	plainFrame := []byte(`{"jsonrpc":"2.0","id":123,"method":"tools/call","params":{"data":"` + plain + `"}}`)
	escapedFrame := []byte(`{"jsonrpc":"2.0","id":123,"method":"tools/call","params":{"items":[{"text":"` + escaped.String() + `"}]}}`)
	replacement := []byte(`"c1:9"`)

	for name, frame := range map[string][]byte{"plain": plainFrame, "escaped": escapedFrame} {
		b.Run(name+"/json_valid", func(b *testing.B) {
			b.SetBytes(int64(len(frame)))
			b.ReportAllocs()
			for i := 0; i < b.N; i++ {
				if !json.Valid(frame) {
					b.Fatal("invalid frame")
				}
			}
		})
		b.Run(name+"/scan_top_level_only", func(b *testing.B) {
			b.SetBytes(int64(len(frame)))
			b.ReportAllocs()
			for i := 0; i < b.N; i++ {
				info, ok := scanTopLevelJSONObject(frame)
				if !ok || !info.hasID {
					b.Fatal("scan failed")
				}
			}
		})
		b.Run(name+"/full_fast_pipeline", func(b *testing.B) {
			b.SetBytes(int64(len(frame)))
			b.ReportAllocs()
			for i := 0; i < b.N; i++ {
				if !json.Valid(frame) {
					b.Fatal("invalid frame")
				}
				info, ok := scanTopLevelJSONObject(frame)
				if !ok {
					b.Fatal("scan failed")
				}
				if err := writeSplicedLine(discardConn{}, frame, info.id, replacement); err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}
