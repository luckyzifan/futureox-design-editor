// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Editor } from '../engine'
import { blank, node } from '../model'
import type { DesktopBridge } from '../desktop'
import DesignAgentPanel from './DesignAgentPanel'
import { DesignMcpBridge, DesignToolGate } from './mcp-tool-bridge'
import { compactLlmMessages, runStreamingAgentTurn, type LlmMessage } from './agent-loop'
import { truncateLlmMessagesBeforeUser, truncateLlmMessagesThroughRow } from './conversation-history'
import { AI_STORE_CHANGED } from './local-ai-store'

let root: Root | undefined
const editors: Editor[] = []

beforeEach(() => {
  Element.prototype.scrollTo = () => {}
  window.localStorage.clear()
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as typeof ResizeObserver
  }
})

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  document.body.innerHTML = ''
  editors.splice(0).forEach(editor => editor.dispose())
})

async function flush() {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0))
  })
}

async function mountPanel(editor: Editor, desktop: DesktopBridge) {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root?.render(<DesignAgentPanel editor={editor} desktop={desktop} onClose={() => {}} />)
  })
  await flush()
}

function makeScriptedDesktop(options: {
  steps: Array<Array<{ id: string; name: string; arguments: Record<string, unknown> }>>
  bodies?: Array<Record<string, unknown>>
  defaultPermissionMode?: 'auto' | 'ask' | 'plan'
}) {
  const listeners = new Set<(payload: { streamId: string; event: Record<string, unknown> }) => void>()
  let stepIndex = 0
  return {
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
        return { status: 'ok' as const, config: { defaultPermissionMode: options.defaultPermissionMode ?? 'auto', autoCompactTokens: 32_000 } }
      },
      async turn() { throw new Error('streaming path expected') },
      async upsert() { return { status: 'ok' as const } },
      async activate() { return { status: 'ok' as const } },
      async remove() { return { status: 'ok' as const } },
      async cancel() { return { status: 'ok' as const } },
      async abortStream() { return { status: 'ok' as const } },
      onStreamEvent(callback: (payload: { streamId: string; event: Record<string, unknown> }) => void) {
        listeners.add(callback)
        return () => listeners.delete(callback)
      },
      async stream(body: Record<string, unknown> & { streamId: string }) {
        options.bodies?.push(structuredClone(body))
        const calls = options.steps[stepIndex] || []
        stepIndex += 1
        const emit = (event: Record<string, unknown>) => {
          for (const callback of listeners) callback({ streamId: body.streamId, event })
        }
        emit({ type: 'meta', provider: 'Mock', model: 'mock-1', wire: 'openai_chat', key_index: 0 })
        for (const call of calls) emit({ type: 'tool_call', id: call.id, name: call.name, arguments: call.arguments })
        if (!calls.length) emit({ type: 'delta', text: '已完成。' })
        emit({
          type: 'done',
          finish_reason: calls.length ? 'tool_calls' : 'stop',
          text: calls.length ? '' : '已完成。',
          tool_calls: calls,
          usage: { inputTokens: 5, outputTokens: 5, totalTokens: 10 },
        })
        return { status: 'ok' as const }
      },
    },
  } as unknown as DesktopBridge
}

test('issue #4488: Plan mode stays read-only across AI store change events', async () => {
  const editor = new Editor(blank('Permission Policy'))
  editors.push(editor)
  const desktop = makeScriptedDesktop({ steps: [], defaultPermissionMode: 'auto' })
  await mountPanel(editor, desktop)
  const permissionButton = () => [...document.querySelectorAll<HTMLButtonElement>('button.nomi-pill-btn')]
    .find(button => /^(自动|确认|规划)/.test((button.textContent || '').trim()))!
  expect(permissionButton().textContent).toContain('自动')
  await act(async () => { permissionButton().click() })
  expect(permissionButton().textContent).toContain('确认')
  await act(async () => { permissionButton().click() })
  expect(permissionButton().textContent).toContain('规划')

  await act(async () => { window.dispatchEvent(new Event(AI_STORE_CHANGED)) })
  await flush()
  expect(permissionButton().textContent).toContain('规划')
})

test('issue #4489: excluded selection chips stay out of the streaming system prompt and get_selection, then reset', async () => {
  const doc = blank('Selection Exclusion')
  const layerA = node('text', 0, 0, 120, 30)
  layerA.name = 'Layer Alpha'
  layerA.text = 'Alpha'
  const layerB = node('text', 0, 40, 120, 30)
  layerB.name = 'Layer Beta'
  layerB.text = 'Beta'
  doc.nodes[layerA.id] = layerA
  doc.nodes[layerB.id] = layerB
  doc.pages[0].children = [layerA.id, layerB.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([layerA.id, layerB.id])
  const bodies: Array<Record<string, unknown>> = []
  const desktop = makeScriptedDesktop({
    steps: [
      [{ id: 'sel-1', name: 'get_selection', arguments: {} }],
      [],
    ],
    bodies,
  })
  await mountPanel(editor, desktop)
  const chips = document.querySelector<HTMLElement>('[data-testid="agent-selection-context"]')!
  const toggleB = chips.querySelector<HTMLButtonElement>(`[data-context-toggle="${layerB.id}"]`)!
  await act(async () => { toggleB.click() })
  expect(chips.querySelector(`[data-context-node="${layerB.id}"]`)?.getAttribute('data-excluded')).toBe('true')
  expect(editor.state.selection).toEqual([layerA.id, layerB.id])

  const area = document.querySelector<HTMLTextAreaElement>('.design-agent-composer textarea')!
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
  await act(async () => {
    setter?.call(area, '检查选中文案')
    area.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const send = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '发送')!
  await act(async () => { send.click() })
  await flush()
  await flush()

  expect(bodies.length).toBeGreaterThanOrEqual(2)
  expect(String(bodies[0].system)).toContain('Layer Alpha')
  expect(String(bodies[0].system)).not.toContain('Layer Beta')
  const toolMessage = (bodies[1].messages as Array<{ role: string; toolName?: string; content: string }>)
    .find(message => message.role === 'tool' && message.toolName === 'get_selection' || message.role === 'tool' && message.content.includes('selectionCount'))
  expect(toolMessage).toBeTruthy()
  const selectionPayload = JSON.parse(toolMessage!.content) as { selectionCount: number; selection: Array<{ name: string }> }
  expect(selectionPayload.selectionCount).toBe(1)
  expect(selectionPayload.selection.map(item => item.name)).toEqual(['Layer Alpha'])
  expect(chips.querySelector(`[data-context-node="${layerB.id}"]`)?.getAttribute('data-excluded')).toBeNull()
  expect(chips.querySelector<HTMLButtonElement>(`[data-context-toggle="${layerB.id}"]`)?.getAttribute('aria-pressed')).toBe('false')
})

test('issue #4489: compacted conversation history truncates edit/regenerate/fork without stale future messages', () => {
  const rows = [
    { id: 'u1', role: 'user', text: '第一轮' },
    { id: 'a1', role: 'agent', text: '回复一' },
    { id: 'u2', role: 'user', text: '第二轮' },
    { id: 'a2', role: 'agent', text: '回复二' },
    { id: 'u3', role: 'user', text: '第三轮' },
    { id: 'a3', role: 'agent', text: '回复三' },
  ]
  const messages: LlmMessage[] = [
    { role: 'user', content: '第一轮', sourceRowId: 'u1' },
    { role: 'assistant', content: '回复一' },
    { role: 'user', content: '第二轮', sourceRowId: 'u2' },
    { role: 'assistant', content: '回复二' },
    { role: 'user', content: '第三轮', sourceRowId: 'u3' },
    { role: 'assistant', content: '回复三' },
  ]
  const compacted = compactLlmMessages(messages, 2)
  expect(compacted).not.toBeNull()
  const afterCompact = compacted!.messages
  expect(afterCompact).toHaveLength(3)
  expect(afterCompact[1].sourceRowId).toBe('u3')

  const edited = truncateLlmMessagesBeforeUser(rows, 4, afterCompact)
  expect(edited).toHaveLength(1)
  expect(edited[0].content).toContain('上下文已自动压缩')
  expect(edited.some(message => message.content === '第三轮')).toBe(false)
  expect(truncateLlmMessagesBeforeUser(rows, 2, afterCompact)).toEqual([])

  const forkLatest = truncateLlmMessagesThroughRow(rows, 5, afterCompact)
  expect(forkLatest).toHaveLength(3)
  const forkMid = truncateLlmMessagesThroughRow(rows, 3, afterCompact)
  expect(forkMid).toHaveLength(1)
  expect(forkMid[0].content).toContain('上下文已自动压缩')
  expect(truncateLlmMessagesThroughRow(rows, 1, afterCompact)).toEqual([])
})

test('issue #4488: aborting design_image_generate cancels the host request and never mutates the canvas', async () => {
  const editor = new Editor(blank('Image Abort'))
  editors.push(editor)
  let requestBody: { requestId?: string; mode?: string } | undefined
  const cancelledRequests: Array<{ requestId: string }> = []
  const desktop = {
    version: 1,
    designAi: {
      async status() { return { status: 'ok' as const, configured: true, busy: false } },
      async configure() { return { status: 'ok' as const, configured: true, busy: false } },
      run(request: { requestId: string; mode: string }) {
        requestBody = request
        return new Promise(() => {})
      },
      async cancel(request: { requestId: string }) {
        cancelledRequests.push(request)
        return { status: 'ok' as const }
      },
    },
  } as unknown as DesktopBridge
  const bridge = new DesignMcpBridge(editor, desktop)
  const gate = new DesignToolGate()
  gate.unlockGroup('image')
  const controller = new AbortController()
  const pending = bridge.executeTool('design_image_generate', { prompt: '海报' }, gate, { signal: controller.signal })
  await Promise.resolve()
  expect(requestBody?.requestId).toBeTruthy()
  controller.abort()
  const result = await pending
  expect(cancelledRequests).toEqual([{ requestId: requestBody!.requestId }])
  expect(result.ok).toBe(false)
  expect(JSON.parse(result.output)).toMatchObject({ ok: false, cancelled: true, code: 'DESIGN_AI_CANCELLED' })
  expect(Object.keys(editor.state.doc.nodes)).toHaveLength(0)
  expect(editor.state.doc.pages[0].children).toHaveLength(0)

  let runCalls = 0
  const preAbortedDesktop = {
    version: 1,
    designAi: {
      async status() { return { status: 'ok' as const, configured: true, busy: false } },
      async configure() { return { status: 'ok' as const, configured: true, busy: false } },
      async run() {
        runCalls += 1
        return { status: 'cancelled' as const }
      },
      async cancel() { return { status: 'ok' as const } },
    },
  } as unknown as DesktopBridge
  const preAbortedBridge = new DesignMcpBridge(editor, preAbortedDesktop)
  const aborted = new AbortController()
  aborted.abort()
  const preResult = await preAbortedBridge.executeTool('design_image_generate', { prompt: '海报' }, gate, { signal: aborted.signal })
  expect(preResult.ok).toBe(false)
  expect(JSON.parse(preResult.output)).toMatchObject({ code: 'DESIGN_AI_CANCELLED' })
  expect(runCalls).toBe(0)
})

test('issue #4488: agent-loop forwards its AbortSignal to tool execution', async () => {
  const editor = new Editor(blank('Signal Propagation'))
  editors.push(editor)
  const bridge = new DesignMcpBridge(editor, null)
  let observedSignal: AbortSignal | undefined
  bridge.executeTool = (async (name: string, args: Record<string, unknown>, gate: DesignToolGate, context?: { signal?: AbortSignal } | AbortSignal) => {
    observedSignal = context && 'aborted' in context ? context : context?.signal
    return { ok: true, output: JSON.stringify({ ok: true, name, args, gate: Boolean(gate) }) }
  }) as typeof bridge.executeTool
  const desktop = makeScriptedDesktop({
    steps: [
      [{ id: 'sel-1', name: 'get_selection', arguments: {} }],
      [],
    ],
  })
  const controller = new AbortController()
  const result = await runStreamingAgentTurn({
    desktop,
    sessionId: 'signal-test',
    targetPageId: editor.state.page,
    priorMessages: [],
    userMessage: '读取选区',
    bridge,
    gate: new DesignToolGate(),
    permissionMode: 'auto',
    signal: controller.signal,
    callbacks: {},
  })
  expect(result.ok).toBe(true)
  expect(observedSignal).toBe(controller.signal)
})

async function typeAndSend(text: string) {
  const area = document.querySelector<HTMLTextAreaElement>('.design-agent-composer textarea')!
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
  await act(async () => {
    setter?.call(area, text)
    area.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const send = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '发送')!
  await act(async () => { send.click() })
  await flush()
  await flush()
}

test('issue #4489: panel edit/resend and regenerate after /compact truncate the compacted history', async () => {
  const editor = new Editor(blank('Compact Resend'))
  editors.push(editor)
  const bodies: Array<Record<string, unknown>> = []
  const desktop = makeScriptedDesktop({ steps: [], bodies })
  await mountPanel(editor, desktop)
  await typeAndSend('第一轮')
  await typeAndSend('第二轮')
  await typeAndSend('第三轮')
  expect(bodies.length).toBe(3)
  await typeAndSend('/compact')
  expect(bodies.length).toBe(3)

  const editButtons = [...document.querySelectorAll<HTMLButtonElement>('button[aria-label="编辑重发"]')]
  expect(editButtons.length).toBe(3)
  await act(async () => { editButtons[2].click() })
  await flush()
  const send = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '发送')!
  await act(async () => { send.click() })
  await flush()
  await flush()
  expect(bodies.length).toBe(4)
  const editedMessages = bodies[3].messages as Array<{ role: string; content: string }>
  expect(editedMessages).toHaveLength(2)
  expect(editedMessages[0].role).toBe('user')
  expect(editedMessages[0].content).toContain('上下文已自动压缩')
  expect(editedMessages[1].content).toContain('第三轮')
  expect(editedMessages.some(message => message.role === 'assistant')).toBe(false)

  const regenerateButtons = [...document.querySelectorAll<HTMLButtonElement>('button[aria-label="重新生成"]')]
  expect(regenerateButtons.length).toBeGreaterThanOrEqual(1)
  await act(async () => { regenerateButtons[regenerateButtons.length - 1].click() })
  await flush()
  await flush()
  expect(bodies.length).toBe(5)
  const regeneratedMessages = bodies[4].messages as Array<{ role: string; content: string }>
  expect(regeneratedMessages).toHaveLength(2)
  expect(regeneratedMessages[0].content).toContain('上下文已自动压缩')
  expect(regeneratedMessages[1].content).toContain('第三轮')
})

test('issue #4488: Stop button cancels an in-flight image generation without mutating the canvas', async () => {
  const editor = new Editor(blank('Stop Image'))
  editors.push(editor)
  const bodies: Array<Record<string, unknown>> = []
  const desktop = makeScriptedDesktop({
    steps: [
      [{ id: 'img-1', name: 'design_image_generate', arguments: { prompt: '海报' } }],
      [],
    ],
    bodies,
  })
  let requestId = ''
  const cancelled: string[] = []
  ;(desktop as unknown as { designAi: unknown }).designAi = {
    async status() { return { status: 'ok' as const, configured: true, busy: false } },
    async configure() { return { status: 'ok' as const, configured: true, busy: false } },
    run(request: { requestId: string }) {
      requestId = request.requestId
      return new Promise(() => {})
    },
    async cancel(request: { requestId: string }) {
      cancelled.push(request.requestId)
      return { status: 'ok' as const }
    },
  }
  await mountPanel(editor, desktop)
  const area = document.querySelector<HTMLTextAreaElement>('.design-agent-composer textarea')!
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
  await act(async () => {
    setter?.call(area, '海报')
    area.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const send = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '发送')!
  await act(async () => { send.click() })
  await flush()
  await flush()
  expect(requestId).toBeTruthy()
  const stop = document.querySelector<HTMLButtonElement>('button.nomi-send-btn.is-stop')
  expect(stop).not.toBeNull()
  await act(async () => { stop!.click() })
  await flush()
  await flush()
  expect(cancelled).toEqual([requestId])
  expect(editor.state.doc.pages[0].children).toHaveLength(0)
  expect(Object.keys(editor.state.doc.nodes)).toHaveLength(0)
  expect(document.body.textContent).toContain('已停止生成。')
})
