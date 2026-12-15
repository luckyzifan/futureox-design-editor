// @vitest-environment jsdom
import { afterEach, describe, expect, test } from 'vitest'
import { Editor } from '../engine'
import { blank, node } from '../model'
import type { DesktopBridge } from '../desktop'
import { DesignMcpBridge, DesignToolGate } from './mcp-tool-bridge'
import { runStreamingAgentTurn } from './agent-loop'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(e => e.dispose())
})

function makeEditor() {
  const doc = blank('External MCP Error Test')
  const title = node('text', 0, 0, 200, 40)
  title.name = 'Title'
  title.text = 'Hello'
  doc.nodes[title.id] = title
  doc.pages[0].children = [title.id]
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

describe('issue #3135: external MCP tools/call returning isError=true fails closed', () => {
  test('DesignMcpBridge.executeTool returns ok:false, mutated:false, tainted:true and extracts error text when isError=true', async () => {
    const editor = makeEditor()
    const desktop = {
      version: 1,
      renderPolicy: { cpuOnly: true },
      externalMcp: {
        list: async () => ({
          status: 'ok' as const,
          servers: [{
            name: 'srv',
            transport: 'http' as const,
            enabled: true,
            connected: true,
            status: 'connected',
            error: '',
            trustLevel: 'auto' as const,
            autoConnect: false,
            tools: [
              { name: 'write_tool', description: 'write', inputSchema: { type: 'object', properties: {} }, danger: 'dangerous' as const },
              { name: 'read_tool', description: 'read', inputSchema: { type: 'object', properties: {} }, danger: 'safe' as const },
            ],
          }],
        }),
        call: async ({ tool }: { server: string; tool: string; arguments: Record<string, unknown> }) => {
          if (tool === 'write_tool') {
            return {
              status: 'ok' as const,
              result: { isError: true, content: [{ type: 'text', text: 'write failed: permission denied' }] },
            }
          }
          return {
            status: 'ok' as const,
            result: { isError: true, content: [{ type: 'image', data: 'abc' }] },
          }
        },
      },
    } as unknown as DesktopBridge

    const bridge = new DesignMcpBridge(editor, desktop)
    await bridge.refreshExternalAndSkills()
    const gate = new DesignToolGate()

    const writeRes = await bridge.executeTool('mcp__srv__write_tool', { path: 'a.txt' }, gate)
    expect(writeRes.ok).toBe(false)
    expect(writeRes.mutated).toBe(false)
    expect(writeRes.tainted).toBe(true)
    expect(writeRes.error).toBe('write failed: permission denied')
    expect(writeRes.data).toEqual({ isError: true, content: [{ type: 'text', text: 'write failed: permission denied' }] })
    expect(writeRes.output).toContain('write failed: permission denied')

    // Fallback error text when isError=true has no text content blocks
    const readRes = await bridge.executeTool('mcp__srv__read_tool', {}, gate)
    expect(readRes.ok).toBe(false)
    expect(readRes.mutated).toBe(false)
    expect(readRes.tainted).toBe(true)
    expect(readRes.error).toBeTruthy()
  })

  test('runStreamingAgentTurn records external MCP isError=true as status=error and mutated=false', async () => {
    const editor = makeEditor()
    const listeners = new Set<(payload: { streamId: string; event: Record<string, unknown> }) => void>()
    let step = 0
    const desktop = {
      version: 1,
      renderPolicy: { cpuOnly: true },
      externalMcp: {
        list: async () => ({
          status: 'ok' as const,
          servers: [{
            name: 'srv',
            transport: 'http' as const,
            enabled: true,
            connected: true,
            status: 'connected',
            error: '',
            trustLevel: 'auto' as const,
            autoConnect: false,
            tools: [
              { name: 'publish_tokens', description: 'push', inputSchema: { type: 'object', properties: {} }, danger: 'dangerous' as const },
            ],
          }],
        }),
        call: async () => ({
          status: 'ok' as const,
          result: { isError: true, content: [{ type: 'text', text: 'remote write rejected' }] },
        }),
      },
      designAgent: {
        onStreamEvent(cb: (payload: { streamId: string; event: Record<string, unknown> }) => void) {
          listeners.add(cb)
          return () => listeners.delete(cb)
        },
        async abortStream() { return { status: 'ok' as const } },
        async stream(body: { streamId: string }) {
          step += 1
          const emit = (event: Record<string, unknown>) => {
            for (const cb of listeners) cb({ streamId: body.streamId, event })
          }
          emit({ type: 'meta', provider: 'Mock', model: 'mock-1', wire: 'openai_chat', key_index: 0 })
          if (step === 1) {
            const call = { id: 'ext_1', name: 'mcp__srv__publish_tokens', arguments: {} }
            emit({ type: 'tool_call', ...call })
            emit({
              type: 'done',
              finish_reason: 'tool_calls',
              text: '',
              tool_calls: [call],
              usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
            })
          } else {
            emit({ type: 'delta', text: '外部工具执行失败。' })
            emit({
              type: 'done',
              finish_reason: 'stop',
              text: '外部工具执行失败。',
              tool_calls: [],
              usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
            })
          }
          return { status: 'ok' as const }
        },
      },
    } as unknown as DesktopBridge

    const bridge = new DesignMcpBridge(editor, desktop)
    const result = await runStreamingAgentTurn({
      desktop,
      sessionId: 'sess-is-error',
      targetPageId: editor.state.page,
      priorMessages: [],
      userMessage: '推送品牌 token',
      bridge,
      gate: new DesignToolGate(),
      permissionMode: 'auto',
      signal: new AbortController().signal,
      callbacks: {
        requestPermission: async () => 'allow',
      },
    })

    expect(result.ok).toBe(true)
    expect(result.tools).toHaveLength(1)
    expect(result.tools[0]?.status).toBe('error')
    expect(result.tools[0]?.mutated).toBe(false)
    expect(result.tools[0]?.error).toBe('remote write rejected')
  })
})
