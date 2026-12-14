// @vitest-environment jsdom
// Issue #3062 (AI assistant → bottom model picker): switching from the active
// Alpha connection to Beta painted the picker label with Beta's model even when
// the host rejected the activation, and the next turn then mixed Alpha's
// provider id with Beta's model id. These are mounted component contracts in
// jsdom with a stubbed desktop bridge; no Electron window and no live provider.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Editor } from '../engine'
import { blank } from '../model'
import type { DesktopBridge } from '../desktop'
import DesignAgentPanel from './DesignAgentPanel'

type Provider = {
  id: string
  name: string
  kind: string
  model: string
  base_url: string
  active: boolean
  has_secret: boolean
  models: string[]
}

type StreamMessage = { streamId: string; event: Record<string, unknown> }

let root: Root | undefined
let editor: Editor | undefined

beforeEach(() => {
  Element.prototype.scrollTo = () => {}
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as typeof ResizeObserver
  }
})
afterEach(() => {
  act(() => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  document.body.innerHTML = ''
  Reflect.deleteProperty(window, 'coreDesktop')
})

const providers = (activeId: string): Provider[] => [
  { id: 'alpha', name: 'Alpha', kind: 'openai', model: 'alpha-1', base_url: 'http://127.0.0.1:2101', active: activeId === 'alpha', has_secret: false, models: ['alpha-1'] },
  { id: 'beta', name: 'Beta', kind: 'openai', model: 'beta-1', base_url: 'http://127.0.0.1:2102', active: activeId === 'beta', has_secret: false, models: ['beta-1'] },
]

async function flush() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

function trigger(): HTMLButtonElement {
  const found = document.querySelector<HTMLButtonElement>('.nomi-model-trigger')
  if (!found) throw new Error('missing model picker trigger')
  return found
}

const triggerLabel = () => trigger().querySelector('.nomi-model-trigger-text')?.textContent

function alerts() {
  return [...document.querySelectorAll('[role="alert"]')].map(node => node.textContent || '')
}

async function openPickerAndChoose(modelId: string) {
  await act(async () => { trigger().click() })
  const option = [...document.querySelectorAll<HTMLButtonElement>('.nomi-model-option')]
    .find(item => (item.textContent || '').includes(modelId))
  if (!option) throw new Error(`missing model option ${modelId}`)
  await act(async () => { option.click() })
}

async function typeAndSend(text: string) {
  const field = document.querySelector('textarea') as HTMLTextAreaElement
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
  await act(async () => {
    setter?.call(field, text)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const send = [...document.querySelectorAll('button')].find(item => item.textContent === '发送')
  if (!(send instanceof HTMLButtonElement)) throw new Error('missing send button')
  await act(async () => { send.click() })
  await flush()
  await flush()
}

type BridgeOptions = {
  providers: () => Provider[]
  activate?: (body: { id: string }) => Promise<unknown> | unknown
}

function bridge(options: BridgeOptions) {
  const sent: Array<Record<string, unknown>> = []
  let listener: ((message: StreamMessage) => void) | null = null
  const desktop = {
    version: 1,
    renderPolicy: { cpuOnly: true },
    designAgent: {
      async status() {
        const list = options.providers()
        const active = list.find(item => item.active)
        return { status: 'ok' as const, mode: 'remote', label: active?.name, providers: list }
      },
      async turn() { throw new Error('the local turn path must not run for a configured connection') },
      async upsert() { return { status: 'ok' as const } },
      async activate(body: { id: string }) {
        if (options.activate) return options.activate(body)
        return { status: 'ok' as const }
      },
      async remove() { return { status: 'ok' as const } },
      async cancel() { return { status: 'ok' as const } },
      onStreamEvent(callback: (message: StreamMessage) => void) {
        listener = callback
        return () => { listener = null }
      },
      async stream(body: Record<string, unknown>) {
        sent.push(body)
        const active = options.providers().find(item => item.active)
        listener?.({
          streamId: String(body.streamId),
          event: { type: 'meta', provider: active?.name || '', model: String(body.model || '') },
        })
        listener?.({
          streamId: String(body.streamId),
          event: { type: 'done', text: '收到', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } },
        })
        return { status: 'ok' as const }
      },
    },
  } as unknown as DesktopBridge
  return { desktop, sent }
}

async function mount(desktop: DesktopBridge, doc = blank('模型切换')) {
  editor = new Editor(doc)
  const host = window.document.createElement('div')
  window.document.body.append(host)
  root = createRoot(host)
  await act(async () => { root!.render(<DesignAgentPanel editor={editor!} desktop={desktop} onClose={() => {}} />) })
  await flush()
}

test('a rejected connection switch keeps the Alpha label, reports the failure, and sends on Alpha', async () => {
  let activeId = 'alpha'
  const { desktop, sent } = bridge({
    providers: () => providers(activeId),
    activate: async () => ({ status: 'error' as const, code: 'DENIED', message: '连接切换被拒绝' }),
  })
  await mount(desktop)

  expect(triggerLabel()).toBe('alpha-1')
  expect(document.querySelector('.design-agent-mode')?.textContent).toContain('当前连接：Alpha')

  await openPickerAndChoose('beta-1')
  await flush()

  // The target connection never activated, so it must not own the label.
  expect(triggerLabel()).toBe('alpha-1')
  expect(document.querySelector('.design-agent-mode')?.textContent).toContain('当前连接：Alpha')
  const failure = alerts()
  expect(failure.some(text => text.includes('连接切换被拒绝') && text.includes('Alpha'))).toBe(true)

  await typeAndSend('细节调整：把标题改成 QA_NEW_TITLE')

  // The next request must stay on the last successfully active connection.
  expect(sent).toHaveLength(1)
  expect(sent[0].providerId).toBe('alpha')
  expect(sent[0].model).toBe('alpha-1')
  expect(sent[0].model).not.toBe('beta-1')
})

test('a switch in flight disables the picker and keeps the active model until the host answers', async () => {
  let activeId = 'alpha'
  let resolveActivate: ((value: unknown) => void) | undefined
  const { desktop } = bridge({
    providers: () => providers(activeId),
    activate: () => new Promise(resolve => { resolveActivate = resolve }),
  })
  await mount(desktop)

  await openPickerAndChoose('beta-1')
  expect(trigger().disabled).toBe(true)
  expect(triggerLabel()).toBe('alpha-1')

  await act(async () => {
    resolveActivate?.({ status: 'error', code: 'DENIED', message: '连接切换被拒绝' })
  })
  await flush()

  expect(trigger().disabled).toBe(false)
  expect(triggerLabel()).toBe('alpha-1')
  expect(alerts().some(text => text.includes('连接切换被拒绝'))).toBe(true)
})

test('a confirmed switch hands ownership to Beta for both the label and the next request', async () => {
  let activeId = 'alpha'
  const { desktop, sent } = bridge({
    providers: () => providers(activeId),
    activate: async body => {
      activeId = body.id
      return { status: 'ok' as const }
    },
  })
  await mount(desktop)

  await openPickerAndChoose('beta-1')
  await flush()
  await flush()

  expect(triggerLabel()).toBe('beta-1')
  expect(document.querySelector('.design-agent-mode')?.textContent).toContain('当前连接：Beta')

  await typeAndSend('细节调整：把标题改成 QA_NEW_TITLE')
  expect(sent).toHaveLength(1)
  expect(sent[0].providerId).toBe('beta')
  expect(sent[0].model).toBe('beta-1')
})
