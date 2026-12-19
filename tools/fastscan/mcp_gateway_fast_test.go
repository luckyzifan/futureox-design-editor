package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net"
	"strings"
	"testing"
	"time"
)

func TestScanTopLevelJSONObjectFindsEnvelopeAndRejectsFallbackShapes(t *testing.T) {
	frame := []byte(" { \"jsonrpc\" : \"2.0\" , \"params\" : {\"nested\":\"}\\\"\"} , \"method\" : \"tools/call\" , \"id\" : -12 } ")
	if !json.Valid(frame) {
		t.Fatal("test frame must be valid JSON")
	}
	info, ok := scanTopLevelJSONObject(frame)
	if !ok || !info.hasJSONRPC || !info.hasMethod || !info.hasID {
		t.Fatalf("scan failed: ok=%v info=%+v", ok, info)
	}
	if got := string(frame[info.jsonrpc.start:info.jsonrpc.end]); got != `"2.0"` {
		t.Fatalf("jsonrpc span = %q", got)
	}
	if got := string(frame[info.method.start:info.method.end]); got != `"tools/call"` {
		t.Fatalf("method span = %q", got)
	}
	if got := string(frame[info.id.start:info.id.end]); got != `-12` {
		t.Fatalf("id span = %q", got)
	}

	for name, raw := range map[string]string{
		"non-object":    `[1,2,3]`,
		"escaped-key":   `{"jsonrpc":"2.0","method":"m","i\u0064":1}`,
		"duplicate-key": `{"jsonrpc":"2.0","method":"m","id":1,"id":2}`,
		"unicode-key":   `{"jsonrpc":"2.0","method":"m","id":1,"参数":2}`,
		"too-many-keys": `{"jsonrpc":"2.0","method":"m","id":1,` + strings.Repeat(`"k":0,`, 40) + `"z":0}`,
	} {
		if !json.Valid([]byte(raw)) {
			t.Fatalf("%s: test frame invalid", name)
		}
		if _, ok := scanTopLevelJSONObject([]byte(raw)); ok {
			t.Fatalf("%s: expected fallback, got fast scan", name)
		}
	}
}

func TestMcpGatewayFastPathPreservesLargeFrameBytesAndRestoresID(t *testing.T) {
	upstreamClientSide, upstreamServerSide := net.Pipe()
	defer upstreamClientSide.Close()
	defer upstreamServerSide.Close()

	payload := strings.Repeat("px", 512*1024)
	rawParams := `{"b":2,"a":"keep\n\u0041","data":"` + payload + `"}`
	upstreamSeen := make(chan string, 4)
	go func() {
		reader := bufio.NewReaderSize(upstreamServerSide, 64*1024)
		for {
			line, err := readBoundedLine(reader, maxMcpFrameBytes)
			if err != nil {
				return
			}
			trimmed := string(bytes.TrimSpace(line))
			upstreamSeen <- trimmed
			var envelope struct {
				ID json.RawMessage `json:"id"`
			}
			if json.Unmarshal([]byte(trimmed), &envelope) != nil {
				return
			}
			response := []byte(`{"result":{"data":"` + payload + `"},"jsonrpc":"2.0","id":` + string(envelope.ID) + `}`)
			// Send a raw response with non-alphabetical member order to prove
			// the gateway restores only the id and preserves the rest.
			if _, err := upstreamServerSide.Write(append(response, '\n')); err != nil {
				return
			}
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

	conn, err := net.Dial("tcp", ln.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	request := `{"jsonrpc":"2.0","params":` + rawParams + `,"method":"tools/call","id":"client-large"}`
	if _, err := conn.Write([]byte(request + "\n")); err != nil {
		t.Fatal(err)
	}

	line, err := bufio.NewReaderSize(conn, 64*1024).ReadBytes('\n')
	if err != nil {
		t.Fatal(err)
	}
	var reply struct {
		ID     json.RawMessage `json:"id"`
		Result struct {
			Data string `json:"data"`
		} `json:"result"`
	}
	if err := json.Unmarshal(bytes.TrimSpace(line), &reply); err != nil {
		t.Fatal(err)
	}
	if string(reply.ID) != `"client-large"` || reply.Result.Data != payload {
		t.Fatalf("restored reply mismatch: id=%s data-len=%d", reply.ID, len(reply.Result.Data))
	}
	rewritten := <-upstreamSeen
	if !strings.HasPrefix(rewritten, `{"jsonrpc":"2.0","params":`+rawParams+`,"method":"tools/call","id":"c1:1"}`) {
		t.Fatalf("upstream frame was not preserved byte-for-byte around id: prefix=%q", rewritten[:min(120, len(rewritten))])
	}
	// The reply keeps upstream's member order and payload bytes; only id changes.
	if !strings.HasPrefix(string(bytes.TrimSpace(line)), `{"result":{"data":"`+payload+`"},"jsonrpc":"2.0","id":"client-large"}`) {
		t.Fatalf("response frame was re-marshaled instead of spliced")
	}
}

func TestMcpGatewayFallsBackForEscapedAndDuplicateIDs(t *testing.T) {
	upstreamClientSide, upstreamServerSide := net.Pipe()
	defer upstreamClientSide.Close()
	defer upstreamServerSide.Close()

	go func() {
		reader := bufio.NewReaderSize(upstreamServerSide, 64*1024)
		for {
			line, err := readBoundedLine(reader, maxMcpFrameBytes)
			if err != nil {
				return
			}
			var msg struct {
				ID json.RawMessage `json:"id"`
			}
			if json.Unmarshal(bytes.TrimSpace(line), &msg) != nil {
				return
			}
			reply, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": msg.ID, "result": "ok"})
			if _, err := upstreamServerSide.Write(append(reply, '\n')); err != nil {
				return
			}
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

	conn, err := net.Dial("tcp", ln.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	dec := json.NewDecoder(conn)
	for _, tc := range []struct {
		frame string
		id    any
	}{
		{`{"jsonrpc":"2.0","method":"m","i\u0064":17}`, float64(17)},
		{`{"jsonrpc":"2.0","method":"m","id":1,"id":2}`, float64(2)},
	} {
		if _, err := conn.Write([]byte(tc.frame + "\n")); err != nil {
			t.Fatal(err)
		}
		var resp struct {
			ID     any    `json:"id"`
			Result string `json:"result"`
		}
		if err := dec.Decode(&resp); err != nil {
			t.Fatal(err)
		}
		if resp.ID != tc.id || resp.Result != "ok" {
			t.Fatalf("frame %s: got id=%v result=%q", tc.frame, resp.ID, resp.Result)
		}
	}
}

var benchmarkFrameSink []byte

type discardConn struct{}

func (discardConn) Read([]byte) (int, error)         { return 0, io.EOF }
func (discardConn) Write(p []byte) (int, error)      { return len(p), nil }
func (discardConn) Close() error                     { return nil }
func (discardConn) LocalAddr() net.Addr              { return nil }
func (discardConn) RemoteAddr() net.Addr             { return nil }
func (discardConn) SetDeadline(time.Time) error      { return nil }
func (discardConn) SetReadDeadline(time.Time) error  { return nil }
func (discardConn) SetWriteDeadline(time.Time) error { return nil }

func BenchmarkMCPGatewayIDRewrite1MiB(b *testing.B) {
	payload := strings.Repeat("a", 1<<20)
	frame := []byte(`{"jsonrpc":"2.0","id":123,"method":"tools/call","params":{"data":"` + payload + `"}}`)
	replacement := []byte(`"c1:9"`)
	b.Run("map_unmarshal_marshal", func(b *testing.B) {
		b.ReportAllocs()
		for i := 0; i < b.N; i++ {
			var obj map[string]json.RawMessage
			if err := json.Unmarshal(frame, &obj); err != nil {
				b.Fatal(err)
			}
			obj["id"] = replacement
			out, err := json.Marshal(obj)
			if err != nil {
				b.Fatal(err)
			}
			benchmarkFrameSink = out
		}
	})
	b.Run("top_level_splice", func(b *testing.B) {
		b.ReportAllocs()
		for i := 0; i < b.N; i++ {
			if !json.Valid(frame) {
				b.Fatal("invalid frame")
			}
			info, ok := scanTopLevelJSONObject(frame)
			if !ok {
				b.Fatal("scan fallback")
			}
			if err := writeSplicedLine(discardConn{}, frame, info.id, replacement); err != nil {
				b.Fatal(err)
			}
		}
	})
}
