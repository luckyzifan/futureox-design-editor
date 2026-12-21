// @vitest-environment jsdom
// #3069: the detached assistant window rendered every message as a plain <p>,
// dropping Markdown, the tool timeline, reasoning, the task plan and undo.
// It now renders the same AssistantMessageView primitives as the docked panel;
// these are jsdom DOM contracts, not an Electron window run.
import { afterEach, beforeEach, expect, test } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { AssistantWindowEvent, AssistantWindowSnapshot } from './assistant-window-contract'
import { AssistantWindow } from './AssistantWindow'
import { assistantWindowMessages, assistantWindowPlan } from './design-ai/assistant-window-projection'
import type { AgentToolRecord } from './design-ai/agent-loop'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined

const richSnapshot = (locale: 'zh-CN' | 'en' = 'zh-CN'): AssistantWindowSnapshot => ({
  locale,
  title: locale === 'en' ? 'Design assistant' : '设计助手',
  context: 'doc · Page',
  draft: '',
  busy: false,
  messages: [
    { id: 'u1', role: 'user', text: '**加粗** 提示' },
    {
      id: 'a1',
      role: 'assistant',
      text: '## 结果\n\n- 第一项\n- 第二项\n\n```ts\nconst a = 1\n```',
      reasoning: '先分析选区再修改',
      tools: [
        { id: 't1', name: 'get_selection', server: 'futureox-design', readOnly: true, status: 'completed', durationMs: 12 },
        { id: 't2', name: 'design_batch_apply', server: 'futureox-design', readOnly: false, status: 'completed', durationMs: 34, mutated: true },
      ],
    },
  ],
  plan: {
    title: '执行计划',
    steps: [
      { id: 's1', title: '分析选区', status: 'completed' },
      { id: 's2', title: '修改画布', status: 'in_progress', note: '正在写入' },
    ],
  },
  changeCount: 2,
  canUndo: true, undoToken: 'ab57ce6e-7293-4633-80d6-65303edc452e',
})

async function mount(snapshot: AssistantWindowSnapshot, events: AssistantWindowEvent[]) {
  ;(window as unknown as { coreAssistant?: unknown }).coreAssistant = {
    read: async () => snapshot,
    event: async (value: AssistantWindowEvent) => { events.push(value); return { status: 'ok' } },
    subscribe: () => () => {},
  }
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<AssistantWindow />)
    await Promise.resolve()
  })
  return host
}

beforeEach(() => {
  document.body.innerHTML = ''
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  host = undefined
  delete (window as unknown as { coreAssistant?: unknown }).coreAssistant
  document.body.innerHTML = ''
})

test('3069 detached replies use Markdown, reasoning, the tool timeline and the task plan', async () => {
  const events: AssistantWindowEvent[] = []
  const element = await mount(richSnapshot(), events)

  // Markdown headings, lists, code fences and inline emphasis, not raw text.
  expect(element.querySelector('.nomi-md-h2')?.textContent).toBe('结果')
  expect(element.querySelectorAll('.nomi-md-list li')).toHaveLength(2)
  expect(element.querySelector('.nomi-md-codeblock')?.textContent).toContain('const a = 1')
  expect(element.querySelector('.assistant-row.is-user strong')?.textContent).toBe('加粗')
  expect(element.textContent).not.toContain('## 结果')
  expect(element.textContent).not.toContain('```ts')

  // Reasoning disclosure and the same tool timeline rows as the docked panel.
  const think = element.querySelector<HTMLElement>('.nomi-think-block')!
  expect(think.textContent).toContain('思考过程')
  await act(async () => { think.querySelector('button')!.click() })
  expect(think.textContent).toContain('先分析选区再修改')
  expect(element.querySelectorAll('.nomi-tool-item').length).toBeGreaterThanOrEqual(2)
  expect(element.querySelector('.nomi-tool-timeline')?.textContent).toContain('读取选区')
  expect(element.querySelector('.nomi-tool-timeline')?.textContent).toContain('批量修改画布')

  // Task plan and the canvas undo action survive the pop-out.
  expect(element.querySelector('.nomi-task-plan')?.textContent).toContain('执行计划')
  expect(element.querySelector('.nomi-task-plan')?.textContent).toContain('分析选区')
  const undo = [...element.querySelectorAll<HTMLButtonElement>('.assistant-canvas-actions button')][0]
  expect(undo.textContent).toContain('撤销上一步画布修改')
  expect(undo.textContent).toContain('2 处变更')
  await act(async () => { undo.click() })
  expect(events).toContainEqual({ kind: 'undo', undoToken: 'ab57ce6e-7293-4633-80d6-65303edc452e' })

  const dismiss = element.querySelector<HTMLButtonElement>('.nomi-task-plan button[aria-label="隐藏任务清单"]')
  await act(async () => { dismiss!.click() })
  expect(events).toContainEqual({ kind: 'plan-dismiss' })
})

test('3069 the detached renderer follows the snapshot locale', async () => {
  const events: AssistantWindowEvent[] = []
  const element = await mount(richSnapshot('en'), events)
  expect(element.querySelector('.nomi-tool-timeline')?.textContent).toContain('Read selection')
  expect(element.querySelector('.nomi-md-codeblock')?.textContent).toContain('Copy')
  expect(element.querySelector('.assistant-canvas-actions button')?.textContent).toContain('Undo the last canvas edit')
})

test('#4860 busy detached composer queues a prompt and blur syncs an emptied draft', async () => {
  const events: AssistantWindowEvent[] = []
  const element = await mount({ ...richSnapshot(), draft: 'queued follow-up', busy: true }, events)
  const send = element.querySelector<HTMLButtonElement>('.assistant-composer button.primary')!
  const textarea = element.querySelector<HTMLTextAreaElement>('.assistant-composer textarea')!
  expect(send.disabled).toBe(false)
  await act(async () => { send.click() })
  expect(events).toContainEqual({ kind: 'prompt', text: 'queued follow-up' })
  expect(textarea.value).toBe('')
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!
    setter.call(textarea, '')
    textarea.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  await act(async () => { textarea.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true })) })
  expect(events.at(-1)).toEqual({ kind: 'draft', text: '' })
})

test('#4860 detached window follows the app light/dark preference over system media', async () => {
  const events: AssistantWindowEvent[] = []
  const descriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }) })
  try {
    const element = await mount({ ...richSnapshot(), appearance: 'light' }, events)
    expect(element.querySelector<HTMLElement>('.assistant-window')?.dataset.theme).toBe('light')
    expect(document.documentElement.dataset.theme).toBe('light')
    await act(async () => root?.unmount())
    root = undefined
    host?.remove()
    host = undefined
    await mount({ ...richSnapshot(), appearance: 'dark' }, events)
    expect(document.querySelector<HTMLElement>('.assistant-window')?.dataset.theme).toBe('dark')
    expect(document.documentElement.dataset.theme).toBe('dark')
  } finally {
    if (descriptor) Object.defineProperty(window, 'matchMedia', descriptor)
    else Reflect.deleteProperty(window, 'matchMedia')
  }
})

test('3069 the snapshot projection keeps tools and plans but drops unbounded payloads', () => {
  const tool: AgentToolRecord = {
    id: 'tool with spaces', name: 'design_batch_apply', server: 'futureox-design',
    readOnly: false, arguments: { secret: 'full args' }, status: 'completed', startedAt: 5,
    durationMs: 21, output: 'x'.repeat(5000), error: 'e'.repeat(1200),
    images: [{ mimeType: 'image/png', data: 'data:image/png;base64,AAAA' }],
    mutated: true, affectedNodeIds: Array.from({ length: 40 }, (_, i) => `n${i}`),
  }
  const messages = assistantWindowMessages([
    { id: 'row-1', role: 'tool', text: 'ignored' },
    { id: 'row-2', role: 'user', text: '提示', tools: [tool] },
    { id: 'row-3', role: 'agent', text: '## 回复', reasoning: 'r'.repeat(30_000), tools: [tool] },
  ])
  expect(messages).toHaveLength(2)
  expect(messages[0]).toEqual({ id: 'row-2', role: 'user', text: '提示' })
  const agent = messages[1]
  expect(agent.role).toBe('assistant')
  expect(agent.text).toBe('## 回复')
  expect(agent.reasoning).toHaveLength(20_000)
  const projected = agent.tools![0]
  expect(projected.id).toBe('tool-with-spaces')
  expect(projected.output).toHaveLength(4000)
  expect(projected.error).toHaveLength(1000)
  expect(projected.affectedNodeIds).toHaveLength(32)
  expect('arguments' in projected).toBe(false)
  expect('images' in projected).toBe(false)
  expect(assistantWindowPlan({
    title: 'Plan', updatedAt: 1,
    steps: [{ id: 's1', title: 'Step', status: 'in_progress', note: 'note' }],
  })).toEqual({ title: 'Plan', steps: [{ id: 's1', title: 'Step', status: 'in_progress', note: 'note' }] })
  expect(assistantWindowPlan(null)).toBeNull()
})

test('3069 the snapshot projection stays within the host byte bounds for CJK and emoji payloads', () => {
  const tool: AgentToolRecord = {
    id: 't1', name: 'design_batch_apply', server: 'futureox-design',
    readOnly: false, arguments: {}, status: 'completed', startedAt: 0,
    output: '中'.repeat(3_000), error: '错'.repeat(2_000),
  }
  const [message] = assistantWindowMessages([{
    id: 'row-1', role: 'agent', text: '回复'.repeat(10_000),
    reasoning: '😀'.repeat(9_000), tools: [tool],
  }])
  const bytes = (value: string) => new TextEncoder().encode(value).length
  // The desktop snapshot validator bounds these fields in UTF-8 bytes. A
  // character-count slice would reject long Chinese tool output or reasoning
  // and the detached window would silently stop updating.
  expect(bytes(message.reasoning!)).toBeLessThanOrEqual(20_000)
  expect(bytes(message.tools![0].output!)).toBeLessThanOrEqual(4_000)
  expect(bytes(message.tools![0].error!)).toBeLessThanOrEqual(1_000)
  // Clipping by code point must not leave half of a surrogate pair behind.
  expect(message.reasoning).toBe('😀'.repeat(5_000))
})
