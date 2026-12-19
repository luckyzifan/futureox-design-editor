// Local Multi-AI-Client MCP JSON-RPC 2.0 Session Multiplexer
// (`fastscan --mcp-gateway --listen <local-endpoint> --upstream <local-endpoint>`).
//
// Enables multiple concurrent local AI coding clients (Antigravity, Claude Code,
// Cursor, Codex) to share one authoritative `design-desktop` / `design-mcp`
// session over newline-delimited JSON-RPC 2.0 without request-ID collisions or
// torn socket writes.
//
// Security & AGENTS.md invariants:
//   - Both `--listen` and `--upstream` are strictly validated via `parseLocalEndpoint`
//     (Unix domain sockets or loopback `127.0.0.1` / `::1` only).
//   - Admission caps: at most `maxMcpClients` (32) concurrent client sessions and
//     `maxMcpFrameBytes` (16 MiB) per JSON-RPC line; violations fail closed.
//   - Thin multiplexer: never inspects, caches, or mutates design document models,
//     never widens permissions, and keeps `Stats()` 100% content-free.
package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"os/signal"
	"strconv"
	"sync"
	"sync/atomic"
	"syscall"
)

const (
	maxMcpClients    = 32
	maxMcpFrameBytes = 16 * 1024 * 1024
)

type McpGatewayStats struct {
	ActiveClients   int64  `json:"activeClients"`
	RoutedRequests  uint64 `json:"routedRequests"`
	RoutedResponses uint64 `json:"routedResponses"`
	BroadcastEvents uint64 `json:"broadcastEvents"`
	RejectedFrames  uint64 `json:"rejectedFrames"`
}

type mcpClientSession struct {
	id      uint64
	conn    net.Conn
	writeMu sync.Mutex
}

const maxPooledLineBytes = 64 * 1024

var (
	lineFramePool = sync.Pool{
		New: func() any {
			buf := make([]byte, 0, 1024)
			return &buf
		},
	}
	newlineBytes = []byte{'\n'}
)

func writeFullLine(conn net.Conn, frame []byte) error {
	if len(frame)+1 > maxPooledLineBytes {
		// Large frames avoid an extra full-size copy; net.Buffers uses writev
		// on local Unix/TCP connections and falls back to sequential writes.
		_, err := (&net.Buffers{frame, newlineBytes}).WriteTo(conn)
		return err
	}
	bufPtr := lineFramePool.Get().(*[]byte)
	buf := append((*bufPtr)[:0], frame...)
	buf = append(buf, '\n')
	_, err := conn.Write(buf)
	*bufPtr = buf[:0]
	lineFramePool.Put(bufPtr)
	return err
}

func writeSplicedLine(conn net.Conn, frame []byte, span rawJSONSpan, replacement []byte) error {
	total := len(frame) - (span.end - span.start) + len(replacement)
	if total+1 <= maxPooledLineBytes {
		bufPtr := lineFramePool.Get().(*[]byte)
		buf := append((*bufPtr)[:0], frame[:span.start]...)
		buf = append(buf, replacement...)
		buf = append(buf, frame[span.end:]...)
		buf = append(buf, '\n')
		_, err := conn.Write(buf)
		*bufPtr = buf[:0]
		lineFramePool.Put(bufPtr)
		return err
	}
	bufs := net.Buffers{frame[:span.start], replacement, frame[span.end:], newlineBytes}
	_, err := bufs.WriteTo(conn)
	return err
}

func (c *mcpClientSession) writeSplicedLine(frame []byte, span rawJSONSpan, replacement []byte) error {
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	return writeSplicedLine(c.conn, frame, span, replacement)
}

func (c *mcpClientSession) writeLine(frame []byte) error {
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	return writeFullLine(c.conn, frame)
}

type pendingRoute struct {
	clientID uint64
	rawID    json.RawMessage
}

type McpGateway struct {
	upstreamMu sync.Mutex
	upstream   net.Conn

	mu      sync.Mutex
	clients map[uint64]*mcpClientSession
	pending map[string]pendingRoute

	nextClientID    atomic.Uint64
	nextSeq         atomic.Uint64
	activeClients   atomic.Int64
	routedRequests  atomic.Uint64
	routedResponses atomic.Uint64
	broadcastEvents atomic.Uint64
	rejectedFrames  atomic.Uint64
}

func NewMcpGateway(upstream net.Conn) *McpGateway {
	return &McpGateway{
		upstream: upstream,
		clients:  make(map[uint64]*mcpClientSession),
		pending:  make(map[string]pendingRoute),
	}
}

func (g *McpGateway) Stats() McpGatewayStats {
	return McpGatewayStats{
		ActiveClients:   g.activeClients.Load(),
		RoutedRequests:  g.routedRequests.Load(),
		RoutedResponses: g.routedResponses.Load(),
		BroadcastEvents: g.broadcastEvents.Load(),
		RejectedFrames:  g.rejectedFrames.Load(),
	}
}

func jsonRpcErrorLine(id json.RawMessage, code int, message string) []byte {
	idField := json.RawMessage("null")
	if len(id) > 0 {
		idField = id
	}
	payload := map[string]any{
		"jsonrpc": "2.0",
		"id":      idField,
		"error": map[string]any{
			"code":    code,
			"message": message,
		},
	}
	encoded, _ := json.Marshal(payload)
	return encoded
}

func isValidJsonRpcID(raw json.RawMessage) bool {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return false
	}
	if trimmed[0] == '"' {
		var s string
		return json.Unmarshal(trimmed, &s) == nil
	}
	var num json.Number
	dec := json.NewDecoder(bytes.NewReader(trimmed))
	dec.UseNumber()
	if err := dec.Decode(&num); err != nil {
		return false
	}
	return dec.More() == false
}

func validJSONRpcFast(frame []byte, info topLevelJSON) bool {
	if !info.hasJSONRPC {
		return false
	}
	raw := frame[info.jsonrpc.start:info.jsonrpc.end]
	if bytes.Equal(raw, []byte(`"2.0"`)) {
		return true
	}
	version, ok := decodeJSONStringFast(raw)
	return ok && version == "2.0"
}

func validMethodFast(frame []byte, info topLevelJSON) bool {
	if !info.hasMethod {
		return false
	}
	raw := frame[info.method.start:info.method.end]
	if len(raw) < 2 || raw[0] != '"' {
		return false
	}
	if bytes.IndexByte(raw[1:len(raw)-1], '\\') < 0 {
		return len(raw) > 2
	}
	method, ok := decodeJSONStringFast(raw)
	return ok && method != ""
}

func jsonIDForError(frame []byte, info topLevelJSON) json.RawMessage {
	if !info.hasID {
		return nil
	}
	return frame[info.id.start:info.id.end]
}

func gatewayRouteKey(clientID, seq uint64) (string, []byte) {
	var scratch [48]byte
	b := scratch[:0]
	b = append(b, 'c')
	b = strconv.AppendUint(b, clientID, 10)
	b = append(b, ':')
	b = strconv.AppendUint(b, seq, 10)
	routeKey := string(b)
	raw := make([]byte, 0, len(b)+2)
	raw = append(raw, '"')
	raw = append(raw, b...)
	raw = append(raw, '"')
	return routeKey, raw
}

func (g *McpGateway) writeUpstreamLine(frame []byte) error {
	g.upstreamMu.Lock()
	defer g.upstreamMu.Unlock()
	return writeFullLine(g.upstream, frame)
}

func (g *McpGateway) writeUpstreamSplicedLine(frame []byte, span rawJSONSpan, replacement []byte) error {
	g.upstreamMu.Lock()
	defer g.upstreamMu.Unlock()
	return writeSplicedLine(g.upstream, frame, span, replacement)
}

func (g *McpGateway) pumpUpstream() {
	reader := bufio.NewReaderSize(g.upstream, 64*1024)
	for {
		line, err := readBoundedLine(reader, maxMcpFrameBytes)
		if err != nil {
			g.failAllPending()
			return
		}
		trimmed := bytes.TrimSpace(line)
		if len(trimmed) == 0 {
			continue
		}
		if json.Valid(trimmed) {
			if info, ok := scanTopLevelJSONObject(trimmed); ok {
				g.handleUpstreamObjectFast(trimmed, info)
				continue
			}
		}
		var obj map[string]json.RawMessage
		if err := json.Unmarshal(trimmed, &obj); err != nil {
			g.rejectedFrames.Add(1)
			continue
		}
		rawID, hasID := obj["id"]
		if !hasID || len(bytes.TrimSpace(rawID)) == 0 || bytes.Equal(bytes.TrimSpace(rawID), []byte("null")) {
			// Server notification: broadcast to all connected clients.
			g.broadcastEvents.Add(1)
			g.broadcast(trimmed)
			continue
		}
		var routeKey string
		if err := json.Unmarshal(rawID, &routeKey); err != nil {
			g.rejectedFrames.Add(1)
			continue
		}
		g.mu.Lock()
		route, ok := g.pending[routeKey]
		if ok {
			delete(g.pending, routeKey)
		}
		client := g.clients[route.clientID]
		g.mu.Unlock()
		if !ok || client == nil {
			continue
		}
		obj["id"] = route.rawID
		restored, err := json.Marshal(obj)
		if err != nil {
			continue
		}
		if client.writeLine(restored) == nil {
			g.routedResponses.Add(1)
		}
	}
}

func (g *McpGateway) handleUpstreamObjectFast(frame []byte, info topLevelJSON) {
	if !info.hasID || bytes.Equal(frame[info.id.start:info.id.end], []byte("null")) {
		g.broadcastEvents.Add(1)
		g.broadcast(frame)
		return
	}
	rawID := frame[info.id.start:info.id.end]
	routeKey, ok := decodeJSONStringFast(rawID)
	if !ok {
		g.rejectedFrames.Add(1)
		return
	}
	g.mu.Lock()
	route, found := g.pending[routeKey]
	if found {
		delete(g.pending, routeKey)
	}
	var client *mcpClientSession
	if found {
		client = g.clients[route.clientID]
	}
	g.mu.Unlock()
	if !found || client == nil {
		return
	}
	if client.writeSplicedLine(frame, info.id, route.rawID) == nil {
		g.routedResponses.Add(1)
	}
}

func (g *McpGateway) broadcast(frame []byte) {
	g.mu.Lock()
	targets := make([]*mcpClientSession, 0, len(g.clients))
	for _, c := range g.clients {
		targets = append(targets, c)
	}
	g.mu.Unlock()
	for _, c := range targets {
		_ = c.writeLine(frame)
	}
}

func (g *McpGateway) failAllPending() {
	g.mu.Lock()
	pending := g.pending
	g.pending = make(map[string]pendingRoute)
	clients := make(map[uint64]*mcpClientSession, len(g.clients))
	for id, c := range g.clients {
		clients[id] = c
	}
	g.mu.Unlock()

	for _, route := range pending {
		if c := clients[route.clientID]; c != nil {
			_ = c.writeLine(jsonRpcErrorLine(route.rawID, -32000, "MCP upstream session closed"))
		}
	}
	for _, c := range clients {
		_ = c.conn.Close()
	}
}

func (g *McpGateway) removeClient(clientID uint64) {
	g.mu.Lock()
	if _, existed := g.clients[clientID]; existed {
		delete(g.clients, clientID)
		g.activeClients.Add(-1)
	}
	for k, route := range g.pending {
		if route.clientID == clientID {
			delete(g.pending, k)
		}
	}
	g.mu.Unlock()
}

func (g *McpGateway) serveClient(conn net.Conn) {
	g.mu.Lock()
	if len(g.clients) >= maxMcpClients {
		g.mu.Unlock()
		g.rejectedFrames.Add(1)
		_, _ = conn.Write(append(jsonRpcErrorLine(nil, -32000, "MCP gateway client limit exceeded"), '\n'))
		_ = conn.Close()
		return
	}
	clientID := g.nextClientID.Add(1)
	session := &mcpClientSession{id: clientID, conn: conn}
	g.clients[clientID] = session
	g.activeClients.Add(1)
	g.mu.Unlock()

	defer func() {
		g.removeClient(clientID)
		_ = conn.Close()
	}()

	reader := bufio.NewReaderSize(conn, 64*1024)
	for {
		line, err := readBoundedLine(reader, maxMcpFrameBytes)
		if err != nil {
			if errors.Is(err, errFrameTooLarge) {
				g.rejectedFrames.Add(1)
				_ = session.writeLine(jsonRpcErrorLine(nil, -32600, "MCP frame exceeds 16 MiB allowance"))
			}
			return
		}
		trimmed := bytes.TrimSpace(line)
		if len(trimmed) == 0 {
			continue
		}
		if json.Valid(trimmed) {
			if info, ok := scanTopLevelJSONObject(trimmed); ok {
				if !validJSONRpcFast(trimmed, info) {
					g.rejectedFrames.Add(1)
					_ = session.writeLine(jsonRpcErrorLine(jsonIDForError(trimmed, info), -32600, "Invalid JSON-RPC 2.0 envelope"))
					continue
				}
				if !validMethodFast(trimmed, info) {
					g.rejectedFrames.Add(1)
					_ = session.writeLine(jsonRpcErrorLine(jsonIDForError(trimmed, info), -32600, "Invalid JSON-RPC method"))
					continue
				}
				if !info.hasID {
					if err := g.writeUpstreamLine(trimmed); err != nil {
						return
					}
					g.routedRequests.Add(1)
					continue
				}
				rawID := trimmed[info.id.start:info.id.end]
				if !isValidJSONRpcIDRaw(rawID) {
					g.rejectedFrames.Add(1)
					_ = session.writeLine(jsonRpcErrorLine(nil, -32600, "JSON-RPC request id must be string or number"))
					continue
				}
				seq := g.nextSeq.Add(1)
				routeKey, rawRouteKey := gatewayRouteKey(clientID, seq)
				savedID := append(json.RawMessage(nil), rawID...)
				g.mu.Lock()
				g.pending[routeKey] = pendingRoute{clientID: clientID, rawID: savedID}
				g.mu.Unlock()
				if err := g.writeUpstreamSplicedLine(trimmed, info.id, rawRouteKey); err != nil {
					g.mu.Lock()
					delete(g.pending, routeKey)
					g.mu.Unlock()
					_ = session.writeLine(jsonRpcErrorLine(savedID, -32000, "MCP upstream write failed"))
					return
				}
				g.routedRequests.Add(1)
				continue
			}
		}
		var obj map[string]json.RawMessage
		if err := json.Unmarshal(trimmed, &obj); err != nil {
			g.rejectedFrames.Add(1)
			_ = session.writeLine(jsonRpcErrorLine(nil, -32700, "Parse error"))
			continue
		}
		var version string
		if rawVer, ok := obj["jsonrpc"]; !ok || json.Unmarshal(rawVer, &version) != nil || version != "2.0" {
			g.rejectedFrames.Add(1)
			_ = session.writeLine(jsonRpcErrorLine(obj["id"], -32600, "Invalid JSON-RPC 2.0 envelope"))
			continue
		}
		var method string
		if rawMethod, ok := obj["method"]; !ok || json.Unmarshal(rawMethod, &method) != nil || method == "" {
			g.rejectedFrames.Add(1)
			_ = session.writeLine(jsonRpcErrorLine(obj["id"], -32600, "Invalid JSON-RPC method"))
			continue
		}

		rawID, hasID := obj["id"]
		if !hasID {
			// Client notification (e.g. `notifications/initialized`): forward directly.
			if err := g.writeUpstreamLine(trimmed); err != nil {
				return
			}
			g.routedRequests.Add(1)
			continue
		}
		if !isValidJsonRpcID(rawID) {
			g.rejectedFrames.Add(1)
			_ = session.writeLine(jsonRpcErrorLine(nil, -32600, "JSON-RPC request id must be string or number"))
			continue
		}

		seq := g.nextSeq.Add(1)
		routeKey := fmt.Sprintf("c%d:%d", clientID, seq)
		rawRouteKey, _ := json.Marshal(routeKey)
		savedID := append(json.RawMessage(nil), bytes.TrimSpace(rawID)...)

		g.mu.Lock()
		g.pending[routeKey] = pendingRoute{clientID: clientID, rawID: savedID}
		g.mu.Unlock()

		obj["id"] = rawRouteKey
		rewritten, err := json.Marshal(obj)
		if err != nil {
			g.mu.Lock()
			delete(g.pending, routeKey)
			g.mu.Unlock()
			g.rejectedFrames.Add(1)
			_ = session.writeLine(jsonRpcErrorLine(savedID, -32603, "Internal gateway marshal error"))
			continue
		}
		if err := g.writeUpstreamLine(rewritten); err != nil {
			g.mu.Lock()
			delete(g.pending, routeKey)
			g.mu.Unlock()
			_ = session.writeLine(jsonRpcErrorLine(savedID, -32000, "MCP upstream write failed"))
			return
		}
		g.routedRequests.Add(1)
	}
}

func (g *McpGateway) Serve(ctx context.Context, ln net.Listener) error {
	go g.pumpUpstream()
	go func() {
		<-ctx.Done()
		_ = ln.Close()
		_ = g.upstream.Close()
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
			g.serveClient(c)
		}(conn)
	}
}

func dialLocalEndpoint(endpoint string) (net.Conn, error) {
	network, addr, err := parseLocalEndpoint(endpoint)
	if err != nil {
		return nil, err
	}
	return net.Dial(network, addr)
}

func runMcpGatewayCLI(listenAddr, upstreamAddr string) error {
	upstream, err := dialLocalEndpoint(upstreamAddr)
	if err != nil {
		return err
	}
	defer upstream.Close()
	ln, cleanup, err := listenLocalEndpoint(listenAddr)
	if err != nil {
		return err
	}
	defer cleanup()
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	return NewMcpGateway(upstream).Serve(ctx, ln)
}
