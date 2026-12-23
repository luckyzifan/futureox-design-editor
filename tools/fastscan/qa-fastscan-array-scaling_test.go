package main

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
)

func TestDesignCoordinateArrayScanMatchesReference(t *testing.T) {
	for _, n := range []int{1, 128, 1024, 4096, 16384} {
		frame := []byte(`{"jsonrpc":"2.0","id":123,"method":"tools/call","params":{"points":[` + strings.Repeat("[12.25,-18.5],", n-1) + "[12.25,-18.5]]}}")
		if !json.Valid(frame) {
			t.Fatal("bad fixture")
		}
		got, ok := scanJSONValueEnd(frame, 0)
		want, wok := referenceScanJSONValueEnd(frame, 0)
		if got != want || ok != wok || !ok || got != len(frame) {
			t.Fatalf("n=%d got=%d,%v want=%d,%v", n, got, ok, want, wok)
		}
	}
}
func BenchmarkDesignCoordinateArrays(b *testing.B) {
	for _, n := range []int{256, 1024, 4096, 16384} {
		frame := []byte(`{"jsonrpc":"2.0","id":123,"method":"tools/call","params":{"points":[` + strings.Repeat("[12.25,-18.5],", n-1) + "[12.25,-18.5]]}}")
		for _, sc := range []struct {
			name string
			scan func([]byte, int) (int, bool)
		}{{"production", scanJSONValueEnd}, {"reference", referenceScanJSONValueEnd}} {
			b.Run(fmt.Sprintf("%d/%s", n, sc.name), func(b *testing.B) {
				b.SetBytes(int64(len(frame)))
				b.ReportAllocs()
				for i := 0; i < b.N; i++ {
					end, ok := sc.scan(frame, 0)
					if !ok || end != len(frame) {
						b.Fatal("bad scan")
					}
				}
			})
		}
	}
}

func TestDesignStructureScanWindowBoundaries(t *testing.T) {
	for _, offset := range []int{0, 1, 30, 31, 32, 33, 1023, 1024, 1055, 1056, 1057, 2079, 2080, 4095, 4096} {
		for _, c := range []byte{'"', '{', '}', '[', ']'} {
			data := []byte(strings.Repeat("1", offset) + string(c) + "[]")
			if got := nextJSONStructureByte(data); got != offset {
				t.Fatalf("byte=%q off=%d got=%d", c, offset, got)
			}
		}
		if got := nextJSONStructureByte([]byte(strings.Repeat("1", offset))); got != -1 {
			t.Fatalf("absent off=%d got=%d", offset, got)
		}
	}
}

// The production gateway validates and splices the ID; cover that entire path
// for vector coordinate payloads as well as the isolated scanner.
func BenchmarkDesignCoordinatePipeline(b *testing.B) {
	for _, n := range []int{1024, 16384} {
		frame := []byte(`{"jsonrpc":"2.0","id":123,"method":"tools/call","params":{"points":[` + strings.Repeat("[12.25,-18.5],", n-1) + "[12.25,-18.5]]}}")
		b.Run(fmt.Sprint(n), func(b *testing.B) {
			b.SetBytes(int64(len(frame)))
			b.ReportAllocs()
			for i := 0; i < b.N; i++ {
				if !json.Valid(frame) {
					b.Fatal("invalid frame")
				}
				info, ok := scanTopLevelJSONObject(frame)
				if !ok || !info.hasID {
					b.Fatal("scan failed")
				}
				if err := writeSplicedLine(discardConn{}, frame, info.id, []byte(`"c1:9"`)); err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}
