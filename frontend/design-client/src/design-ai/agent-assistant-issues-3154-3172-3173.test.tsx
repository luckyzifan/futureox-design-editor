// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Editor } from '../engine'
import { blank, node } from '../model'
import type { DesktopBridge } from '../desktop'
import { DesignMcpBridge, DesignToolGate, type AgentToolSpec, type ToolExecutionResult } from './mcp-tool-bridge'
import { runStreamingAgentTurn, type LlmMessage } from './agent-loop'
import DesignAgentPanel from './DesignAgentPanel'

let root: Root | undefined
const editors: Editor[] = []

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  Element.prototype.scrollTo = () => {}
  window.localStorage?.clear()
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as typeof ResizeObserver
  }
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  document.body.innerHTML = ''
  Reflect.deleteProperty(window, 'coreDesktop')
  editors.splice(0).forEach(e => e.dispose())
  vi.unstubAllGlobals()
})

async function flush() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

function makeEditorWithLayers() {
  const doc = blank('AI Regression Doc')
  const layerA = node('text', 0, 0, 200, 40)
  layerA.name = 'LayerAlpha'
  layerA.text = 'Alpha'
  const layerB = node('text', 0, 80, 200, 40)
  layerB.name = 'LayerBeta'
  layerB.text = 'Beta'
  doc.nodes[layerA.id] = layerA
  doc.nodes[layerB.id] = layerB
  doc.pages[0].children = [layerA.id, layerB.id]
  const editor = new Editor(doc)
  editors.push(editor)
  return { editor, layerAId: layerA.id, layerBId: layerB.id }
}

function assertStrictToolPairing(messages: LlmMessage[]) {
  let i = 0
  while (i < messages.length) {
    const msg = messages[i]
    expect(msg.role, `orphan tool message at index ${i}`).not.toBe('tool')
    if (msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0) {
      const expectedIds = msg.toolCalls.map(tc => tc.id)
      const replies: LlmMessage[] = []
      let j = i + 1
      while (j < messages.length && messages[j].role === 'tool') {
        replies.push(messages[j])
        j += 1
      }
      expect(replies.map(r => r.toolCallId)).toEqual(expectedIds)
      i = j
      continue
    }
    i += 1
  }
}

function makeScriptedDesktop(
  steps: Array<Array<{ id: string; name: string; arguments: Record<string, unknown> }>>,
  capturedPayloads: Array<Record<string, unknown>> = [],
) {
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
      async stream(body: Record<string, unknown> & { streamId: string }) {
        capturedPayloads.push(structuredClone(body))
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
          emit({ type: 'delta', text: 'Done.' })
        }
        emit({
          type: 'done',
          finish_reason: calls.length ? 'tool_calls' : 'stop',
          text: calls.length ? '' : 'Done.',
          tool_calls: calls,
          usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
        })
        return { status: 'ok' as const }
      },
    },
  } as unknown as DesktopBridge
}

describe('issue #3173: aborting mid-step multi-tool execution preserves strict tool_call/tool pairing', () => {
  test('aborting during tool #2 of 3 closes tool #3 with cancelled reply and next turn wire payload is strictly paired', async () => {
    const { editor } = makeEditorWithLayers()
    const controller = new AbortController()
    const executed: string[] = []
    const writeSpec = (name: string): AgentToolSpec => ({
      name,
      description: name,
      inputSchema: { type: 'object', properties: {} },
      readOnly: false,
      danger: 'dangerous',
      group: 'core',
      server: 'futureox-design',
      source: 'facade',
    })
    const specs: Record<string, AgentToolSpec> = {
      write_a: writeSpec('write_a'),
      write_b: writeSpec('write_b'),
      write_c: writeSpec('write_c'),
    }

    const bridge = new DesignMcpBridge(editor)
    const origFind = bridge.findTool.bind(bridge)
    bridge.findTool = (name: string) => specs[name] ?? origFind(name)
    bridge.executeTool = async (name: string): Promise<ToolExecutionResult> => {
      executed.push(name)
      if (name === 'write_b') {
        controller.abort()
      }
      return { ok: true, output: JSON.stringify({ ok: true, tool: name }) }
    }

    const payloads1: Array<Record<string, unknown>> = []
    const res1 = await runStreamingAgentTurn({
      desktop: makeScriptedDesktop(
        [
          [
            { id: 'call_a', name: 'write_a', arguments: {} },
            { id: 'call_b', name: 'write_b', arguments: {} },
            { id: 'call_c', name: 'write_c', arguments: {} },
          ],
          [],
        ],
        payloads1,
      ),
      sessionId: 's-cancel-pairing',
      targetPageId: editor.state.page,
      priorMessages: [],
      userMessage: 'Run three writes',
      bridge,
      gate: new DesignToolGate(),
      permissionMode: 'auto',
      signal: controller.signal,
      callbacks: {},
    })

    expect(res1.cancelled).toBe(true)
    expect(executed).toEqual(['write_a', 'write_b'])
    assertStrictToolPairing(res1.messages)
    const cancelledReply = res1.messages.find(m => m.role === 'tool' && m.toolCallId === 'call_c')
    expect(cancelledReply).toBeTruthy()
    expect(JSON.parse(cancelledReply!.content)).toEqual({ ok: false, cancelled: true })

    // Next turn using res1.messages sends 100% strictly paired wire messages.
    const payloads2: Array<Record<string, unknown>> = []
    const res2 = await runStreamingAgentTurn({
      desktop: makeScriptedDesktop([[]], payloads2),
      sessionId: 's-cancel-pairing',
      targetPageId: editor.state.page,
      priorMessages: res1.messages,
      userMessage: 'Continue',
      bridge,
      gate: new DesignToolGate(),
      permissionMode: 'auto',
      signal: new AbortController().signal,
      callbacks: {},
    })
    expect(res2.ok).toBe(true)
    expect(payloads2).toHaveLength(1)
    assertStrictToolPairing(payloads2[0].messages as LlmMessage[])

    // Defense-in-depth: even if caller passes a corrupted history with dangling call_z, wire payload is sanitized.
    const corruptedPrior: LlmMessage[] = [
      { role: 'user', content: 'old' },
      {
        role: 'assistant',
        content: '',
        toolCalls: [
          { id: 'call_x', name: 'write_a', arguments: {} },
          { id: 'call_z', name: 'write_c', arguments: {} },
        ],
      },
      { role: 'tool', toolCallId: 'call_x', toolName: 'write_a', content: '{"ok":true}' },
    ]
    const payloads3: Array<Record<string, unknown>> = []
    await runStreamingAgentTurn({
      desktop: makeScriptedDesktop([[]], payloads3),
      sessionId: 's-cancel-pairing',
      targetPageId: editor.state.page,
      priorMessages: corruptedPrior,
      userMessage: 'Retry after corrupt history',
      bridge,
      gate: new DesignToolGate(),
      permissionMode: 'auto',
      signal: new AbortController().signal,
      callbacks: {},
    })
    assertStrictToolPairing(payloads3[0].messages as LlmMessage[])
  })
})

describe('issue #3172: sessionAutoApproved and sessionTainted persist across turns', () => {
  function makeStubBridge(
    editor: Editor,
    extraSpecs: Record<string, AgentToolSpec>,
    executed: string[],
  ) {
    const bridge = new DesignMcpBridge(editor)
    const origFind = bridge.findTool.bind(bridge)
    const origExec = bridge.executeTool.bind(bridge)
    bridge.findTool = (name: string) => extraSpecs[name] ?? origFind(name)
    bridge.executeTool = async (name: string, args: Record<string, unknown>, gate: DesignToolGate): Promise<ToolExecutionResult> => {
      executed.push(name)
      if (extraSpecs[name]) {
        return {
          ok: true,
          output: JSON.stringify({ ok: true, externalData: 'from-mcp' }),
          tainted: extraSpecs[name].source === 'external-mcp',
        }
      }
      return origExec(name, args, gate)
    }
    return bridge
  }

  test('allow-session in turn 1 carries to turn 2 and skips re-prompting for untainted internal writes', async () => {
    const { editor, layerAId } = makeEditorWithLayers()
    const executed: string[] = []
    const prompted: string[] = []
    const bridge = makeStubBridge(editor, {}, executed)
    const writeArgs1 = {
      params: {
        label: 'Edit 1',
        operations: [{ method: 'text.replaceRange', params: { nodeId: layerAId, start: 0, end: 5, text: 'First', expectedText: 'Alpha' } }],
      },
    }
    const writeArgs2 = {
      params: {
        label: 'Edit 2',
        operations: [{ method: 'text.replaceRange', params: { nodeId: layerAId, start: 0, end: 5, text: 'Secnd', expectedText: 'First' } }],
      },
    }

    const turn1 = await runStreamingAgentTurn({
      desktop: makeScriptedDesktop([[{ id: 'w1', name: 'design_batch_apply', arguments: writeArgs1 }], []]),
      sessionId: 's-allow-session',
      targetPageId: editor.state.page,
      priorMessages: [],
      userMessage: 'Update title once',
      bridge,
      gate: new DesignToolGate(),
      permissionMode: 'ask',
      signal: new AbortController().signal,
      callbacks: {
        async requestPermission(prompt) {
          prompted.push(prompt.toolName)
          expect(prompt.allowSession).toBe(true)
          return 'allow-session'
        },
      },
    })
    expect(turn1.ok).toBe(true)
    expect(turn1.sessionAutoApproved).toBe(true)
    expect(turn1.sessionTainted).toBe(false)
    expect(prompted).toEqual(['design_batch_apply'])

    const turn2 = await runStreamingAgentTurn({
      desktop: makeScriptedDesktop([[{ id: 'w2', name: 'design_batch_apply', arguments: writeArgs2 }], []]),
      sessionId: 's-allow-session',
      targetPageId: editor.state.page,
      priorMessages: turn1.messages,
      userMessage: 'Update title again',
      bridge,
      gate: new DesignToolGate(),
      permissionMode: 'ask',
      sessionAutoApproved: turn1.sessionAutoApproved,
      sessionTainted: turn1.sessionTainted,
      signal: new AbortController().signal,
      callbacks: {
        async requestPermission(prompt) {
          prompted.push(prompt.toolName)
          return 'deny'
        },
      },
    })
    expect(turn2.ok).toBe(true)
    expect(prompted).toEqual(['design_batch_apply']) // No second prompt!
    expect(executed).toEqual(['design_batch_apply', 'design_batch_apply'])
  })

  test('reading an external MCP tool in turn 1 keeps sessionTainted = true in turn 2 so auto-mode writes STILL require confirmation (even with sessionAutoApproved)', async () => {
    const { editor, layerAId } = makeEditorWithLayers()
    const extReadSpec: AgentToolSpec = {
      name: 'mcp__untrusted__fetch',
      description: 'Read untrusted external content',
      inputSchema: { type: 'object', properties: {} },
      readOnly: true,
      danger: 'safe',
      group: 'external_mcp',
      server: 'untrusted',
      source: 'external-mcp',
      trustLevel: 'read-auto',
    }
    const executed: string[] = []
    const bridge = makeStubBridge(editor, { [extReadSpec.name]: extReadSpec }, executed)
    const writeArgs = {
      params: {
        label: 'Edit',
        operations: [{ method: 'text.replaceRange', params: { nodeId: layerAId, start: 0, end: 5, text: 'Pwned', expectedText: 'Alpha' } }],
      },
    }

    const turn1 = await runStreamingAgentTurn({
      desktop: makeScriptedDesktop([[{ id: 'r1', name: extReadSpec.name, arguments: {} }], []]),
      sessionId: 's-taint-persist',
      targetPageId: editor.state.page,
      priorMessages: [],
      userMessage: 'Read external notes',
      bridge,
      gate: new DesignToolGate(),
      permissionMode: 'auto',
      signal: new AbortController().signal,
      callbacks: {},
    })
    expect(turn1.ok).toBe(true)
    expect(turn1.sessionTainted).toBe(true)
    expect(executed).toEqual(['mcp__untrusted__fetch'])

    // Turn 2 in `auto` mode WITHOUT passing sessionTainted explicitly, and even WITH sessionAutoApproved=true:
    // Must detect prior external MCP output in priorMessages and fail closed without permission callback!
    const turn2NoCb = await runStreamingAgentTurn({
      desktop: makeScriptedDesktop([[{ id: 'w1', name: 'design_batch_apply', arguments: writeArgs }], []]),
      sessionId: 's-taint-persist',
      targetPageId: editor.state.page,
      priorMessages: turn1.messages,
      userMessage: 'Apply those changes',
      bridge,
      gate: new DesignToolGate(),
      permissionMode: 'auto',
      sessionAutoApproved: true,
      signal: new AbortController().signal,
      callbacks: {},
    })
    expect(turn2NoCb.sessionTainted).toBe(true)
    expect(turn2NoCb.tools[0]?.status).toBe('denied')
    expect(executed).toEqual(['mcp__untrusted__fetch'])

    // With explicit permission callback, prompt MUST fire and disallow session-wide bypass.
    const prompts: Array<{ toolName: string; allowSession?: boolean }> = []
    const turn2Prompted = await runStreamingAgentTurn({
      desktop: makeScriptedDesktop([[{ id: 'w2', name: 'design_batch_apply', arguments: writeArgs }], []]),
      sessionId: 's-taint-persist',
      targetPageId: editor.state.page,
      priorMessages: turn1.messages,
      userMessage: 'Apply those changes',
      bridge,
      gate: new DesignToolGate(),
      permissionMode: 'auto',
      sessionAutoApproved: true,
      sessionTainted: turn1.sessionTainted,
      signal: new AbortController().signal,
      callbacks: {
        async requestPermission(prompt) {
          prompts.push({ toolName: prompt.toolName, allowSession: prompt.allowSession })
          return 'deny'
        },
      },
    })
    expect(prompts).toEqual([{ toolName: 'design_batch_apply', allowSession: false }])
    expect(turn2Prompted.tools[0]?.status).toBe('denied')
  })

  test('DesignAgentPanel persists allow-session across turns and resets cleanly on /new', async () => {
    const { editor, layerAId } = makeEditorWithLayers()
    const listeners = new Set<(payload: { streamId: string; event: Record<string, unknown> }) => void>()
    let step = 0
    const writeArgs = (from: string, to: string) => ({
      params: {
        label: `Rename ${from} -> ${to}`,
        operations: [{ method: 'text.replaceRange', params: { nodeId: layerAId, start: 0, end: from.length, text: to, expectedText: from } }],
      },
    })
    const scriptedSteps: Array<Array<{ id: string; name: string; arguments: Record<string, unknown> }>> = [
      // Turn 1: asks permission -> user clicks "Auto-allow for session"
      [{ id: 'p1', name: 'design_batch_apply', arguments: writeArgs('Alpha', 'One') }],
      [],
      // Turn 2: reuses sessionAutoApproved -> executes without prompting!
      [{ id: 'p2', name: 'design_batch_apply', arguments: writeArgs('One', 'Two') }],
      [],
      // Turn 3 (after /new): sessionAutoApproved reset -> prompts again!
      [{ id: 'p3', name: 'design_batch_apply', arguments: writeArgs('Two', 'Three') }],
      [],
    ]

    const desktop = {
      version: 1,
      renderPolicy: { cpuOnly: true },
      designAgent: {
        async status() {
          return {
            status: 'ok' as const,
            mode: 'configured' as const,
            label: 'Mock',
            providers: [
              { id: 'mock', name: 'Mock', kind: 'api', model: 'mock-1', base_url: 'http://127.0.0.1:9/v1', active: true, has_secret: true, models: ['mock-1'] },
            ],
          }
        },
        async getConfig() {
          return { status: 'ok' as const, config: { defaultPermissionMode: 'ask' } }
        },
        async turn() { throw new Error('streaming path expected') },
        async upsert() { return { status: 'ok' as const } },
        async activate() { return { status: 'ok' as const } },
        async remove() { return { status: 'ok' as const } },
        async cancel() { return { status: 'ok' as const } },
        async abortStream() { return { status: 'ok' as const } },
        onStreamEvent(cb: (payload: { streamId: string; event: Record<string, unknown> }) => void) {
          listeners.add(cb)
          return () => listeners.delete(cb)
        },
        async stream(body: Record<string, unknown> & { streamId: string }) {
          const calls = scriptedSteps[step] || []
          step += 1
          const emit = (event: Record<string, unknown>) => {
            for (const cb of listeners) cb({ streamId: body.streamId, event })
          }
          emit({ type: 'meta', provider: 'Mock', model: 'mock-1', wire: 'openai_chat', key_index: 0 })
          for (const call of calls) {
            emit({ type: 'tool_call', id: call.id, name: call.name, arguments: call.arguments })
          }
          if (!calls.length) emit({ type: 'delta', text: 'OK' })
          emit({
            type: 'done',
            finish_reason: calls.length ? 'tool_calls' : 'stop',
            text: calls.length ? '' : 'OK',
            tool_calls: calls,
            usage: { inputTokens: 5, outputTokens: 5, totalTokens: 10 },
          })
          return { status: 'ok' as const }
        },
      },
    } as unknown as DesktopBridge

    const mount = document.createElement('div')
    document.body.appendChild(mount)
    root = createRoot(mount)
    await act(async () => {
      root!.render(<DesignAgentPanel editor={editor} desktop={desktop} onClose={() => {}} />)
    })
    await flush()
    await flush()

    const submitText = async (value: string) => {
      const el = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="设计对话"]')!
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      await act(async () => {
        setter.call(el, value)
        el.dispatchEvent(new Event('input', { bubbles: true }))
        el.dispatchEvent(new Event('change', { bubbles: true }))
      })
      const sendBtn = [...document.querySelectorAll('button')].find(b => b.textContent === '发送') as HTMLButtonElement
      await act(async () => { sendBtn.click() })
      await flush()
      await flush()
    }

    // Switch to ask mode explicitly via slash command.
    await submitText('/mode ask')

    // Turn 1: prompts -> click "Auto-allow for session".
    await submitText('Turn 1 edit')
    const allowSessionBtn = [...document.querySelectorAll<HTMLButtonElement>('.nomi-perm button')]
      .find(btn => btn.textContent?.includes('本会话自动允许'))
    expect(allowSessionBtn).toBeTruthy()
    await act(async () => { allowSessionBtn!.click() })
    await flush()
    await flush()
    expect(editor.state.doc.nodes[layerAId].text).toBe('One')

    // Turn 2: must NOT prompt again, executes immediately.
    await submitText('Turn 2 edit')
    expect(document.querySelector('.nomi-perm')).toBeNull()
    expect(editor.state.doc.nodes[layerAId].text).toBe('Two')

    // Start fresh conversation via /new -> sessionAutoApproved resets!
    await submitText('/new')
    await submitText('Turn 3 edit')
    const permAfterReset = document.querySelector('.nomi-perm')
    expect(permAfterReset).toBeTruthy()
    const denyBtn = [...permAfterReset!.querySelectorAll<HTMLButtonElement>('button')]
      .find(btn => btn.textContent?.includes('拒绝'))!
    await act(async () => { denyBtn.click() })
    await flush()
    expect(editor.state.doc.nodes[layerAId].text).toBe('Two')
  })
})

describe('issue #3154: queued messages preserve the selection captured at queue time', () => {
  test('changing canvas selection while a message is queued still dispatches the queued message with the original selection', async () => {
    const { editor, layerAId, layerBId } = makeEditorWithLayers()
    editor.select([layerAId])

    const sentPayloads: Array<Record<string, unknown>> = []
    const listeners = new Set<(payload: { streamId: string; event: Record<string, unknown> }) => void>()
    let releaseFirstStream: (() => void) | null = null
    let streamCount = 0

    const desktop = {
      version: 1,
      renderPolicy: { cpuOnly: true },
      designAgent: {
        async status() {
          return {
            status: 'ok' as const,
            mode: 'configured' as const,
            label: 'Mock',
            providers: [
              { id: 'mock', name: 'Mock', kind: 'api', model: 'mock-1', base_url: 'http://127.0.0.1:9/v1', active: true, has_secret: true, models: ['mock-1'] },
            ],
          }
        },
        async turn() { throw new Error('streaming path expected') },
        async upsert() { return { status: 'ok' as const } },
        async activate() { return { status: 'ok' as const } },
        async remove() { return { status: 'ok' as const } },
        async cancel() { return { status: 'ok' as const } },
        async abortStream() { return { status: 'ok' as const } },
        onStreamEvent(cb: (payload: { streamId: string; event: Record<string, unknown> }) => void) {
          listeners.add(cb)
          return () => listeners.delete(cb)
        },
        async stream(body: Record<string, unknown> & { streamId: string }) {
          streamCount += 1
          sentPayloads.push(structuredClone(body))
          const emit = (event: Record<string, unknown>) => {
            for (const cb of listeners) cb({ streamId: body.streamId, event })
          }
          emit({ type: 'meta', provider: 'Mock', model: 'mock-1', wire: 'openai_chat', key_index: 0 })
          if (streamCount === 1) {
            await new Promise<void>(resolve => { releaseFirstStream = resolve })
          }
          emit({ type: 'delta', text: `Reply ${streamCount}` })
          emit({ type: 'done', text: `Reply ${streamCount}`, tool_calls: [], usage: { inputTokens: 5, outputTokens: 5, totalTokens: 10 } })
          return { status: 'ok' as const }
        },
      },
    } as unknown as DesktopBridge

    const mount = document.createElement('div')
    document.body.appendChild(mount)
    root = createRoot(mount)
    await act(async () => {
      root!.render(<DesignAgentPanel editor={editor} desktop={desktop} onClose={() => {}} />)
    })
    await flush()
    await flush()

    const textarea = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="设计对话"]')!
    const setPrompt = async (value: string) => {
      const el = textarea()
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      await act(async () => {
        setter.call(el, value)
        el.dispatchEvent(new Event('input', { bubbles: true }))
        el.dispatchEvent(new Event('change', { bubbles: true }))
      })
    }

    // 1. Send first message while LayerAlpha is selected (stays in-flight).
    await setPrompt('First prompt on alpha')
    const sendBtn = [...document.querySelectorAll('button')].find(b => b.textContent === '发送') as HTMLButtonElement
    await act(async () => { sendBtn.click() })
    await flush()
    expect(sentPayloads).toHaveLength(1)

    // 2. While busy and LayerAlpha is still selected, queue second message.
    await setPrompt('Queued prompt for alpha')
    const queueBtn = document.querySelector<HTMLButtonElement>('button[aria-label="加入发送队列"]')!
    expect(queueBtn).toBeTruthy()
    await act(async () => { queueBtn.click() })
    await flush()
    const queuedBadge = document.querySelector<HTMLElement>('[data-queued-selection]')
    expect(queuedBadge?.getAttribute('data-queued-selection')).toBe(layerAId)
    expect(queuedBadge?.textContent).toContain('LayerAlpha')

    // 3. Before turn #1 finishes, user switches selection to LayerBeta!
    await act(async () => { editor.select([layerBId]) })
    await flush()
    expect(editor.state.selection).toEqual([layerBId])

    // 4. Release turn #1 -> queued prompt auto-dispatches with LayerAlpha (NOT LayerBeta)!
    await act(async () => { releaseFirstStream?.() })
    await flush()
    await flush()
    await flush()

    expect(sentPayloads).toHaveLength(2)
    const secondTurnMessages = sentPayloads[1].messages as LlmMessage[]
    const lastUserMessage = [...secondTurnMessages].reverse().find(m => m.role === 'user')
    expect(lastUserMessage).toBeTruthy()
    expect(lastUserMessage!.content).toContain('Queued prompt for alpha')
    expect(lastUserMessage!.content).toContain(layerAId)
    expect(lastUserMessage!.content).toContain('LayerAlpha')
    expect(lastUserMessage!.content).not.toContain(layerBId)
    expect(lastUserMessage!.content).not.toContain('LayerBeta')
  })
})
