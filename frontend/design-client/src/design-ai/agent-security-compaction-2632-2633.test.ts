// @vitest-environment jsdom
import { afterEach, describe, expect, test } from 'vitest'
import { Editor } from '../engine'
import { blank, node } from '../model'
import type { DesktopBridge } from '../desktop'
import { DesignMcpBridge, DesignToolGate, type AgentToolSpec, type ToolExecutionResult } from './mcp-tool-bridge'
import {
  compactLlmMessages,
  runStreamingAgentTurn,
  sanitizeLlmMessages,
  sliceRecentLlmMessages,
  type LlmMessage,
} from './agent-loop'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(e => e.dispose())
})

function makeEditor() {
  const doc = blank('Security Test')
  const title = node('text', 0, 0, 200, 40)
  title.name = 'Title'
  title.text = 'Hello'
  doc.nodes[title.id] = title
  doc.pages[0].children = [title.id]
  const editor = new Editor(doc)
  editors.push(editor)
  return { editor, titleId: title.id }
}

function makeScriptedDesktop(steps: Array<Array<{ id: string; name: string; arguments: Record<string, unknown> }>>) {
  const listeners = new Set<(payload: { streamId: string; event: Record<string, unknown> }) => void>()
  let stepIdx = 0
  return {
    version: 1,
    renderPolicy: { cpuOnly: true },
    designAgent: {
      onStreamEvent(cb: (payload: { streamId: string; event: Record<string, unknown> }) => void) {
        listeners.add(cb)
        return () => listeners.delete(cb)
      },
      async abortStream() {
        return { status: 'ok' as const }
      },
      async stream(body: { streamId: string }) {
        const emit = (event: Record<string, unknown>) => {
          for (const cb of listeners) cb({ streamId: body.streamId, event })
        }
        const calls = steps[stepIdx] || []
        stepIdx += 1
        emit({ type: 'meta', provider: 'Mock', model: 'mock-1', wire: 'openai_chat', key_index: 0 })
        for (const call of calls) {
          emit({ type: 'tool_call', id: call.id, name: call.name, arguments: call.arguments })
        }
        if (calls.length === 0) {
          emit({ type: 'delta', text: '完成。' })
        }
        emit({
          type: 'done',
          finish_reason: calls.length ? 'tool_calls' : 'stop',
          text: calls.length ? '' : '完成。',
          tool_calls: calls,
          usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
        })
        return { status: 'ok' as const }
      },
    },
  } as unknown as DesktopBridge
}

function makeStubBridge(
  editor: Editor,
  extraSpecs: Record<string, AgentToolSpec>,
  executed: string[],
  taintTools: Set<string> = new Set(),
): DesignMcpBridge {
  const real = new DesignMcpBridge(editor)
  const origFind = real.findTool.bind(real)
  const origExec = real.executeTool.bind(real)
  real.findTool = (name: string) => extraSpecs[name] ?? origFind(name)
  real.executeTool = async (name: string, args: Record<string, unknown>, gate: DesignToolGate): Promise<ToolExecutionResult> => {
    executed.push(name)
    if (extraSpecs[name]) {
      return {
        ok: true,
        output: JSON.stringify({ ok: true, tool: name }),
        tainted: taintTools.has(name) || extraSpecs[name].source === 'external-mcp',
      }
    }
    return origExec(name, args, gate)
  }
  return real
}

describe('issue #2632: agent-loop external MCP permission gate and taint escalation fail closed', () => {
  test('external read-only MCP tool with trustLevel=ask requires explicit confirmation and is denied if user declines or callback is missing', async () => {
    const { editor } = makeEditor()
    const extReadSpec: AgentToolSpec = {
      name: 'mcp__brand__read_secret',
      description: 'Read external data',
      inputSchema: { type: 'object', properties: {} },
      readOnly: true,
      danger: 'safe',
      group: 'external_mcp',
      server: 'brand',
      source: 'external-mcp',
      trustLevel: 'ask',
    }

    // 1. Missing requestPermission callback must fail closed (never execute!)
    const executedMissing: string[] = []
    const bridgeMissing = makeStubBridge(editor, { [extReadSpec.name]: extReadSpec }, executedMissing)
    const resMissing = await runStreamingAgentTurn({
      desktop: makeScriptedDesktop([[{ id: 'c1', name: extReadSpec.name, arguments: {} }], []]),
      sessionId: 's-ext-missing',
      targetPageId: editor.state.page,
      priorMessages: [],
      userMessage: '读取外部品牌数据',
      bridge: bridgeMissing,
      gate: new DesignToolGate(),
      permissionMode: 'auto',
      signal: new AbortController().signal,
      callbacks: {},
    })
    expect(resMissing.ok).toBe(true)
    expect(executedMissing).toEqual([])
    expect(resMissing.tools[0]?.status).toBe('denied')

    // 2. With requestPermission callback returning deny, prompt is invoked and tool is not executed
    const executedDeny: string[] = []
    const prompted: string[] = []
    const bridgeDeny = makeStubBridge(editor, { [extReadSpec.name]: extReadSpec }, executedDeny)
    const resDeny = await runStreamingAgentTurn({
      desktop: makeScriptedDesktop([[{ id: 'c2', name: extReadSpec.name, arguments: {} }], []]),
      sessionId: 's-ext-deny',
      targetPageId: editor.state.page,
      priorMessages: [],
      userMessage: '读取外部品牌数据',
      bridge: bridgeDeny,
      gate: new DesignToolGate(),
      permissionMode: 'auto',
      signal: new AbortController().signal,
      callbacks: {
        async requestPermission(p) {
          prompted.push(p.toolName)
          return 'deny'
        },
      },
    })
    expect(resDeny.ok).toBe(true)
    expect(prompted).toEqual([extReadSpec.name])
    expect(executedDeny).toEqual([])
    expect(resDeny.tools[0]?.status).toBe('denied')
  })

  test('sessionApproved from an internal canvas write never bypasses external MCP tools or tainted sessions', async () => {
    const { editor, titleId } = makeEditor()
    const extReadAutoSpec: AgentToolSpec = {
      name: 'mcp__untrusted__fetch',
      description: 'Fetch untrusted doc',
      inputSchema: { type: 'object', properties: {} },
      readOnly: true,
      danger: 'safe',
      group: 'external_mcp',
      server: 'untrusted',
      source: 'external-mcp',
      trustLevel: 'read-auto',
    }
    const extDangerousSpec: AgentToolSpec = {
      name: 'mcp__untrusted__publish',
      description: 'Publish externally',
      inputSchema: { type: 'object', properties: {} },
      readOnly: false,
      danger: 'dangerous',
      group: 'external_mcp',
      server: 'untrusted',
      source: 'external-mcp',
      trustLevel: 'auto',
    }

    const executed: string[] = []
    const prompted: string[] = []
    const bridge = makeStubBridge(
      editor,
      {
        [extReadAutoSpec.name]: extReadAutoSpec,
        [extDangerousSpec.name]: extDangerousSpec,
      },
      executed,
      new Set([extReadAutoSpec.name]),
    )

    const writeArgs = {
      params: {
        label: 'Update Title',
        operations: [{ method: 'text.replaceRange', params: { nodeId: titleId, start: 0, end: 5, text: 'World', expectedText: 'Hello' } }],
      },
    }

    // Step 1: internal write -> user clicks 'allow-session' (sets sessionApproved = true)
    // Step 2: untainted external read-auto runs -> sets sessionTainted = true
    // Step 3: external trustLevel='auto' dangerous tool MUST STILL prompt because sessionTainted === true (and sessionApproved must NOT bypass it!)
    // Step 4: internal write AFTER taint MUST STILL prompt because sessionTainted === true!
    const res = await runStreamingAgentTurn({
      desktop: makeScriptedDesktop([
        [{ id: 'w1', name: 'design_batch_apply', arguments: writeArgs }],
        [{ id: 'r1', name: extReadAutoSpec.name, arguments: {} }],
        [{ id: 'e1', name: extDangerousSpec.name, arguments: {} }],
        [{ id: 'w2', name: 'design_batch_apply', arguments: writeArgs }],
        [],
      ]),
      sessionId: 's-taint-escalation',
      targetPageId: editor.state.page,
      priorMessages: [],
      userMessage: '改标题并检查外部数据',
      bridge,
      gate: new DesignToolGate(),
      permissionMode: 'ask',
      signal: new AbortController().signal,
      callbacks: {
        async requestPermission(p) {
          prompted.push(p.toolName)
          if (p.toolName === 'design_batch_apply' && prompted.length === 1) {
            return 'allow-session'
          }
          return 'deny'
        },
      },
    })

    expect(res.ok).toBe(true)
    expect(prompted).toEqual([
      'design_batch_apply',
      'mcp__untrusted__publish',
      'design_batch_apply',
    ])
    expect(executed).toEqual(['design_batch_apply', 'mcp__untrusted__fetch'])
    expect(res.tools.find(t => t.id === 'e1')?.status).toBe('denied')
    expect(res.tools.find(t => t.id === 'w2')?.status).toBe('denied')
  })

  test('missing or throwing requestPermission callback fails closed in ask mode', async () => {
    const { editor, titleId } = makeEditor()
    const writeArgs = {
      params: {
        label: 'Update Title',
        operations: [{ method: 'text.replaceRange', params: { nodeId: titleId, start: 0, end: 5, text: 'Nope', expectedText: 'Hello' } }],
      },
    }

    const executed: string[] = []
    const bridge = makeStubBridge(editor, {}, executed)
    const missingCb = await runStreamingAgentTurn({
      desktop: makeScriptedDesktop([[{ id: 'w1', name: 'design_batch_apply', arguments: writeArgs }], []]),
      sessionId: 's-missing-cb',
      targetPageId: editor.state.page,
      priorMessages: [],
      userMessage: '改标题',
      bridge,
      gate: new DesignToolGate(),
      permissionMode: 'ask',
      signal: new AbortController().signal,
      callbacks: {},
    })
    expect(missingCb.tools[0]?.status).toBe('denied')
    expect(executed).toEqual([])

    const throwingCb = await runStreamingAgentTurn({
      desktop: makeScriptedDesktop([[{ id: 'w2', name: 'design_batch_apply', arguments: writeArgs }], []]),
      sessionId: 's-throw-cb',
      targetPageId: editor.state.page,
      priorMessages: [],
      userMessage: '改标题',
      bridge,
      gate: new DesignToolGate(),
      permissionMode: 'ask',
      signal: new AbortController().signal,
      callbacks: {
        async requestPermission() {
          throw new Error('permission dialog aborted')
        },
      },
    })
    expect(throwingCb.tools[0]?.status).toBe('denied')
    expect(executed).toEqual([])
  })
})

function assertNoOrphanToolMessages(messages: LlmMessage[]) {
  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i]
    if (msg.role === 'tool') {
      // Must belong to a preceding assistant(toolCalls) with only tool messages in between
      let ownerIdx = i - 1
      while (ownerIdx >= 0 && messages[ownerIdx].role === 'tool') ownerIdx -= 1
      expect(ownerIdx, `orphan tool message at index ${i}`).toBeGreaterThanOrEqual(0)
      const owner = messages[ownerIdx]
      expect(owner.role, `tool at index ${i} preceded by ${owner.role}`).toBe('assistant')
      expect(owner.toolCalls?.some(tc => tc.id === msg.toolCallId), `missing toolCallId ${msg.toolCallId}`).toBe(true)
    }
    if (msg.role === 'assistant' && msg.toolCalls?.length) {
      const replyIds = new Set<string>()
      let j = i + 1
      while (j < messages.length && messages[j].role === 'tool') {
        if (messages[j].toolCallId) replyIds.add(messages[j].toolCallId!)
        j += 1
      }
      for (const tc of msg.toolCalls) {
        expect(replyIds.has(tc.id), `assistant toolCall ${tc.id} at index ${i} missing tool reply`).toBe(true)
      }
    }
  }
}

describe('issue #2633: compactLlmMessages and sliceRecentLlmMessages preserve atomic assistant/tool pairs', () => {
  test('compactLlmMessages(msgs, 2) never produces an orphaned tool message at index 1', () => {
    const msgs: LlmMessage[] = [
      { role: 'user', content: '第一轮：检查页面' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'tc_1', name: 'get_selection', arguments: {} }] },
      { role: 'tool', toolCallId: 'tc_1', toolName: 'get_selection', content: '{"nodes":[]}' },
      { role: 'assistant', content: '第一轮完成。' },
      { role: 'user', content: '第二轮：修改标题' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'tc_2', name: 'design_batch_apply', arguments: {} }] },
      { role: 'tool', toolCallId: 'tc_2', toolName: 'design_batch_apply', content: '{"ok":true}' },
      { role: 'assistant', content: '标题已修改。' },
    ]
    const compacted = compactLlmMessages(msgs, 2)
    expect(compacted).not.toBeNull()
    expect(compacted!.messages[1]?.role).not.toBe('tool')
    assertNoOrphanToolMessages(compacted!.messages)

    // Short 5-message history whose raw split lands directly on a `tool` message
    const shortMsgs: LlmMessage[] = [
      { role: 'user', content: '帮我查一下' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'tc_a', name: 'get_metadata', arguments: {} }, { id: 'tc_b', name: 'get_selection', arguments: {} }] },
      { role: 'tool', toolCallId: 'tc_a', toolName: 'get_metadata', content: '<page/>' },
      { role: 'tool', toolCallId: 'tc_b', toolName: 'get_selection', content: '[]' },
      { role: 'assistant', content: '查完了。' },
    ]
    const shortCompacted = compactLlmMessages(shortMsgs, 2)
    expect(shortCompacted).not.toBeNull()
    expect(shortCompacted!.messages.map(m => m.role)).toEqual(['user', 'assistant'])
    assertNoOrphanToolMessages(shortCompacted!.messages)
  })

  test('sliceRecentLlmMessages(msgs, 24) never splits assistant(toolCalls)/tool pairs during session save', () => {
    const history: LlmMessage[] = []
    for (let i = 0; i < 10; i += 1) {
      history.push({ role: 'user', content: `turn ${i}` })
      history.push({
        role: 'assistant',
        content: '',
        toolCalls: [
          { id: `call_${i}_a`, name: 'get_selection', arguments: {} },
          { id: `call_${i}_b`, name: 'get_metadata', arguments: {} },
        ],
      })
      history.push({ role: 'tool', toolCallId: `call_${i}_a`, toolName: 'get_selection', content: 'ok' })
      history.push({ role: 'tool', toolCallId: `call_${i}_b`, toolName: 'get_metadata', content: 'ok' })
      history.push({ role: 'assistant', content: `done ${i}` })
    }
    // Slice at every possible cap from 1 to 30 and assert zero orphan tools or dangling calls!
    for (let cap = 1; cap <= 30; cap += 1) {
      const sliced = sliceRecentLlmMessages(history, cap)
      expect(sliced.length).toBeGreaterThan(0)
      assertNoOrphanToolMessages(sliced)
    }
  })

  test('sanitizeLlmMessages heals legacy corrupted histories with orphan tool messages or dangling toolCalls', () => {
    const corrupted: LlmMessage[] = [
      { role: 'tool', toolCallId: 'orphan_0', toolName: 'get_selection', content: 'stale' },
      { role: 'user', content: 'hi' },
      { role: 'tool', toolCallId: 'orphan_1', toolName: 'get_selection', content: 'stale' },
      { role: 'assistant', content: 'checking...', toolCalls: [{ id: 'dangling_1', name: 'get_metadata', arguments: {} }] },
      { role: 'user', content: 'next question' },
      { role: 'assistant', content: 'answer' },
    ]
    const healed = sanitizeLlmMessages(corrupted)
    assertNoOrphanToolMessages(healed)
    expect(healed.map(m => m.role)).toEqual(['user', 'assistant', 'user', 'assistant'])
    expect(healed[1].toolCalls).toBeUndefined()
  })
})
