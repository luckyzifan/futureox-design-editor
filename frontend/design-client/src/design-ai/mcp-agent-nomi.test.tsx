// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from '../engine'
import { snapshotContext } from './agent-client'
import { emptySystem } from '../design-system'
import { blank, node, uid } from '../model'
import type { DesktopBridge } from '../desktop'
import { DesignMcpBridge, DesignToolGate } from './mcp-tool-bridge'
import { runStreamingAgentTurn } from './agent-loop'
import { PROVIDER_PRESETS, searchProviderPresets } from './provider-presets'
import { filterSlashCommands, parseSlashInput } from './slash-commands'
import DesignAgentPanel from './DesignAgentPanel'
import { AgentSettings } from './AgentSettings'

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
  editors.splice(0).forEach(ed => ed.dispose())
  vi.unstubAllGlobals()
})

function sampleEditor() {
  const doc = blank('MCP Demo')
  doc.pages[0].name = 'Landing'
  const frame = node('frame', 0, 0, 1280, 720)
  frame.name = 'Hero Frame'
  const title = node('text', 40, 40, 400, 60)
  title.name = 'Hero Title'
  title.text = 'Original Headline'
  frame.children = [title.id]
  doc.nodes[frame.id] = frame
  doc.nodes[title.id] = title
  doc.pages[0].children = [frame.id]
  const editor = new Editor(doc)
  editor.select([title.id])
  editors.push(editor)
  return { editor, frameId: frame.id, titleId: title.id }
}

test('provider presets mirror nomi-ai vendors, platforms, and all Coding Plans', () => {
  expect(PROVIDER_PRESETS.length).toBeGreaterThanOrEqual(21)
  const codingPlans = searchProviderPresets('', 'coding_plan')
  expect(codingPlans.map(p => p.id)).toEqual(
    expect.arrayContaining(['zhipu-coding', 'qwen-coding', 'kimi-coding', 'minimax-coding', 'volcengine-coding']),
  )
  expect(searchProviderPresets('深度求索')[0]?.id).toBe('deepseek')
  expect(searchProviderPresets('本地').map(p => p.id)).toEqual(expect.arrayContaining(['ollama', 'lmstudio']))
})

test('DesignMcpBridge exposes 147+ real tools with monotonic on-demand gating and live Editor execution', async () => {
  const { editor, titleId } = sampleEditor()
  const bridge = new DesignMcpBridge(editor)
  const gate = new DesignToolGate()

  // Full Design API catalog is wired live
  expect(bridge.getDesignApiCount()).toBeGreaterThanOrEqual(100)
  // Core gate starts small (~12 tools) to save prompt tokens & preserve KV prefix cache
  const initialActive = bridge.activeTools(gate)
  expect(initialActive.length).toBeLessThan(25)
  expect(initialActive.some(t => t.name === 'get_selection')).toBe(true)
  expect(initialActive.some(t => t.name === 'get_metadata')).toBe(true)
  expect(initialActive.some(t => t.name === 'design_batch_apply')).toBe(true)

  // Read live selection through Figma Facade
  const sel = await bridge.executeTool('get_selection', {}, gate)
  expect(sel.ok).toBe(true)
  expect(sel.output).toContain('Hero Title')
  expect(sel.output).toContain('Original Headline')

  // Read lightweight XML outline
  const meta = await bridge.executeTool('get_metadata', {}, gate)
  expect(meta.ok).toBe(true)
  expect(meta.output).toContain('<text ')
  expect(meta.output).toContain('Hero Title')

  // Search unlocks specialized tools monotonically
  const beforeCount = bridge.activeTools(gate).length
  const search = await bridge.executeTool('design_tool_search', { query: 'variable' }, gate)
  expect(search.ok).toBe(true)
  expect(bridge.activeTools(gate).length).toBeGreaterThan(beforeCount)

  // Mutate real canvas via design_batch_apply with automatic fence & single-step undo
  const edit = await bridge.executeTool('design_batch_apply', {
    params: {
      label: 'AI Update Title',
      operations: [{ method: 'text.replaceRange', params: { nodeId: titleId, start: 0, end: 'Original Headline'.length, text: 'Updated By MCP', expectedText: 'Original Headline' } }],
    },
  }, gate)
  expect(edit.ok).toBe(true)
  expect(edit.mutated).toBe(true)
  expect(editor.state.doc.nodes[titleId].kind === 'text' ? editor.state.doc.nodes[titleId].text : '').toBe('Updated By MCP')

  editor.undo()
  expect(editor.state.doc.nodes[titleId].kind === 'text' ? editor.state.doc.nodes[titleId].text : '').toBe('Original Headline')
})

test('runStreamingAgentTurn executes multi-step read -> permission-gated write -> final response', async () => {
  const { editor, titleId } = sampleEditor()
  const bridge = new DesignMcpBridge(editor)
  const gate = new DesignToolGate()
  const listeners = new Set<(payload: { streamId: string; event: Record<string, unknown> }) => void>()
  let step = 0

  const desktop = {
    version: 1,
    renderPolicy: { cpuOnly: true },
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
        emit({ type: 'meta', provider: 'GLM Coding Plan', model: 'glm-5.3', wire: 'anthropic', key_index: 0 })
        if (step === 1) {
          emit({ type: 'reasoning', text: '先读取选区拿到真实节点 ID。' })
          emit({ type: 'tool_call', id: 'call_read_1', name: 'get_selection', arguments: {} })
          emit({ type: 'done', finish_reason: 'tool_calls', text: '', tool_calls: [{ id: 'call_read_1', name: 'get_selection', arguments: {} }], usage: { inputTokens: 80, outputTokens: 20, totalTokens: 100 } })
        } else if (step === 2) {
          emit({
            type: 'tool_call',
            id: 'call_write_1',
            name: 'design_batch_apply',
            arguments: {
              params: {
                label: '修改标题',
                operations: [{ method: 'text.replaceRange', params: { nodeId: titleId, start: 0, end: 'Original Headline'.length, text: 'Streamed Title', expectedText: 'Original Headline' } }],
              },
            },
          })
          emit({ type: 'done', finish_reason: 'tool_calls', text: '', tool_calls: [{ id: 'call_write_1', name: 'design_batch_apply', arguments: { params: { label: '修改标题', operations: [{ method: 'text.replaceRange', params: { nodeId: titleId, start: 0, end: 'Original Headline'.length, text: 'Streamed Title', expectedText: 'Original Headline' } }] } } }], usage: { inputTokens: 120, outputTokens: 30, totalTokens: 150 } })
        } else {
          emit({ type: 'delta', text: `已将标题 \`${titleId}\` 更新为 **Streamed Title**。` })
          emit({ type: 'done', finish_reason: 'stop', text: `已将标题 \`${titleId}\` 更新为 **Streamed Title**。`, tool_calls: [], usage: { inputTokens: 140, outputTokens: 25, totalTokens: 165 } })
        }
        return { status: 'ok' as const }
      },
    },
  } as unknown as DesktopBridge

  // 1. In `plan` mode, write tool must be denied and canvas stays untouched
  const planResult = await runStreamingAgentTurn({
    desktop,
    sessionId: 'sess-plan',
    targetPageId: editor.state.page,
    priorMessages: [],
    userMessage: '改标题',
    bridge,
    gate,
    permissionMode: 'plan',
    signal: new AbortController().signal,
    callbacks: {},
  })
  expect(planResult.ok).toBe(true)
  expect(planResult.tools.find(t => t.name === 'design_batch_apply')?.status).toBe('denied')
  expect(editor.state.doc.nodes[titleId].kind === 'text' ? editor.state.doc.nodes[titleId].text : '').toBe('Original Headline')

  // 2. In `ask` mode, PermissionCard callback approves the write and canvas updates
  step = 0
  const prompts: string[] = []
  const askResult = await runStreamingAgentTurn({
    desktop,
    sessionId: 'sess-ask',
    targetPageId: editor.state.page,
    priorMessages: [],
    userMessage: '把标题改成 Streamed Title',
    bridge,
    gate,
    permissionMode: 'ask',
    signal: new AbortController().signal,
    callbacks: {
      async requestPermission(p) {
        prompts.push(p.toolName)
        return 'allow'
      },
    },
  })
  expect(askResult.ok).toBe(true)
  expect(prompts).toEqual(['design_batch_apply'])
  expect(askResult.usage.totalTokens).toBe(415)
  expect(askResult.reasoning).toContain('先读取选区')
  expect(editor.state.doc.nodes[titleId].kind === 'text' ? editor.state.doc.nodes[titleId].text : '').toBe('Streamed Title')
})

test('DesignAgentPanel executes slash commands locally without invoking the model', async () => {
  expect(parseSlashInput('/mode ask')).toEqual({ command: 'mode', args: 'ask', raw: '/mode ask' })
  expect(filterSlashCommands('/m').map(c => c.name)).toEqual(expect.arrayContaining(['mcp', 'model', 'mode']))

  const { editor } = sampleEditor()
  let turnCalls = 0
  const desktop = {
    version: 1,
    renderPolicy: { cpuOnly: true },
    designAgent: {
      async status() {
        return {
          status: 'ok' as const,
          mode: 'local' as const,
          label: '本机模式',
          providers: [{ id: 'local', name: '本机模式', kind: 'local', model: '本机规则', base_url: '', active: true, has_secret: false }],
        }
      },
      async turn() { turnCalls += 1; return { status: 'ok' as const, turn: {} } },
      async upsert() { return { status: 'ok' as const } },
      async activate() { return { status: 'ok' as const } },
      async remove() { return { status: 'ok' as const } },
      async cancel() { return { status: 'ok' as const } },
    },
  } as unknown as DesktopBridge

  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root!.render(<DesignAgentPanel editor={editor} desktop={desktop} onClose={() => {}} />) })

  const textarea = document.querySelector('textarea[aria-label="设计对话"]') as HTMLTextAreaElement
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, '/mcp')
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(document.querySelector('.nomi-slash-palette')).not.toBeNull()

  const sendBtn = [...document.querySelectorAll('button')].find(b => b.textContent === '发送') as HTMLButtonElement
  await act(async () => { sendBtn.click() })

  expect(turnCalls).toBe(0)
  expect(document.body.textContent).toContain('MCP 工具与服务器状态')
  expect(document.body.textContent).toContain('futureox-figma-mcp')
})

test('AgentSettings Coding Plan preset prefills Anthropic wire and saves without exposing key', async () => {
  const upserted: Array<Record<string, unknown>> = []
  const bridge = {
    version: 1,
    renderPolicy: { cpuOnly: true },
    designAgent: {
      async status() {
        return {
          status: 'ok' as const,
          mode: 'local' as const,
          label: '本机模式',
          providers: [{ id: 'local', name: '本机模式', kind: 'local', model: '本机规则', base_url: '', active: true, has_secret: false }],
          ccswitch: { present: false, providers: [] },
        }
      },
      async upsert(body: Record<string, unknown>) { upserted.push(body); return { status: 'ok' as const } },
      async activate() { return { status: 'ok' as const } },
      async remove() { return { status: 'ok' as const } },
      async turn() { return { status: 'ok' as const, turn: {} } },
      async cancel() { return { status: 'ok' as const } },
    },
  }
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: bridge })
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root!.render(<AgentSettings />) })

  const glmCodingBtn = document.querySelector('button[data-preset-id="zhipu-coding"]') as HTMLButtonElement
  expect(glmCodingBtn).not.toBeNull()
  await act(async () => { glmCodingBtn.click() })

  expect((document.querySelector('input[aria-label="接口地址"]') as HTMLInputElement).value).toBe('https://open.bigmodel.cn/api/anthropic')
  expect((document.querySelector('input[aria-label="模型名"]') as HTMLInputElement).value).toBe('glm-5.3')
  expect((document.querySelector('select[aria-label="上游协议"]') as HTMLSelectElement).value).toBe('anthropic')

  const keyInput = document.querySelector('input[aria-label="密钥"]') as HTMLInputElement
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(keyInput, 'glm-coding-secret-demo')
    keyInput.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const saveBtn = [...document.querySelectorAll('button')].find(b => b.textContent === '保存并使用') as HTMLButtonElement
  await act(async () => { saveBtn.click() })

  expect(upserted).toHaveLength(1)
  expect(upserted[0].wire).toBe('anthropic')
  expect(upserted[0].coding_plan).toBe(true)
  expect(upserted[0].preset_id).toBe('zhipu-coding')
  expect(document.body.textContent).not.toContain('glm-coding-secret-demo')
})

test('agent page discovery follows the visible Figma page list in both turn paths', async () => {
  const doc = blank('Imported design')
  doc.schemaVersion = 4
  const master = node('frame')
  const internal = { ...doc.pages[0], id: uid(), name: 'Internal Only Canvas', children: [master.id] }
  doc.pages.push(internal)
  doc.nodes[master.id] = master
  doc.designSystem = emptySystem()
  doc.designSystem.sketchContainers = { figDocument: { source: 'figma', internalPages: [internal.id] } }
  const editor = new Editor(doc)
  editors.push(editor)
  const visible = editor.state.doc.pages[0]
  const context = snapshotContext(editor, visible.id)
  expect(context.pages.map(page => page.id)).toEqual([visible.id])
  expect(context.nodes).toEqual([])
  const bridge = new DesignMcpBridge(editor)
  const gate = new DesignToolGate()
  const metadata = await bridge.executeTool('get_metadata', {}, gate)
  expect(metadata.ok).toBe(true)
  for (const text of [metadata.output, bridge.buildSystemPrompt(visible.id, gate)]) {
    expect(text).toContain(visible.name)
    expect(text).not.toContain(internal.name)
  }
})
