// @vitest-environment jsdom
// #6010 detached assistant window regressions: undo token validation happened
// in the preload (covered in design-desktop), while this file covers the
// renderer's missing stop/permission/error controls, drag CSS and bounded
// affectedNodeIds projection.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { AssistantWindowEvent, AssistantWindowSnapshot } from './assistant-window-contract'
import { AssistantWindow } from './AssistantWindow'
import {
  assistantWindowMessages,
  assistantWindowTransient,
} from './design-ai/assistant-window-projection'
import type { AgentToolRecord } from './design-ai/agent-loop'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined

const snapshot = (extra: Partial<AssistantWindowSnapshot> = {}): AssistantWindowSnapshot => ({
  locale: 'zh-CN', title: '设计助手', context: 'doc · Page', draft: '', busy: false, messages: [], ...extra,
})

async function mount(next: AssistantWindowSnapshot) {
  const events: AssistantWindowEvent[] = []
  let pushSnapshot: ((value: AssistantWindowSnapshot) => void) | undefined
  ;(window as unknown as { coreAssistant?: unknown }).coreAssistant = {
    read: async () => next,
    event: async (value: AssistantWindowEvent) => { events.push(value); return { status: 'ok' } },
    subscribe: (callback: (value: AssistantWindowSnapshot) => void) => {
      pushSnapshot = callback
      return () => { pushSnapshot = undefined }
    },
  }
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<AssistantWindow />)
    await Promise.resolve()
  })
  return { element: host, events, push: (value: AssistantWindowSnapshot) => pushSnapshot?.(value) }
}

beforeEach(() => { document.body.innerHTML = '' })
afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  host = undefined
  delete (window as unknown as { coreAssistant?: unknown }).coreAssistant
  document.body.innerHTML = ''
})

test('#6010 detached window exposes stop, permission confirmation, write confirmation and parent errors', async () => {
  const permission = {
    id: 'p1', toolName: 'design_batch_apply', server: 'futureox-design', reason: '助手请求修改当前设计画布',
    expiresAt: Date.now() + 60_000, allowSession: true, summary: '{\n  "page": "Page 1"\n}',
  }
  const baseSnap = snapshot({
    busy: true,
    error: '供应商余额不足',
    permission,
    writeConfirmation: { pageName: '画布一', summary: ['修改标题', '调整圆角'] },
  })
  const { element, events, push } = await mount(baseSnap)

  const alert = element.querySelector<HTMLElement>('.assistant-composer [role="alert"]')
  expect(alert?.textContent).toContain('供应商余额不足')

  const stop = element.querySelector<HTMLButtonElement>('.assistant-composer .assistant-stop')!
  expect(stop.getAttribute('aria-label')).toBe('停止生成')
  await act(async () => { stop.click() })
  expect(events).toContainEqual({ kind: 'stop' })

  const permissionCard = element.querySelector<HTMLElement>('.assistant-permission .nomi-perm')!
  expect(permissionCard.textContent).toContain('design_batch_apply')
  expect(permissionCard.textContent).toContain('助手请求修改当前设计画布')
  expect(permissionCard.textContent).toContain('"page": "Page 1"')
  const getPermButtons = () => [...element.querySelectorAll<HTMLButtonElement>('.assistant-permission .nomi-perm-actions button')]
  expect(getPermButtons()).toHaveLength(3)
  await act(async () => { getPermButtons()[0].click() })
  expect(events).toContainEqual({ kind: 'permission-decision', decision: 'allow' })
  await act(async () => { push({ ...baseSnap, permission: { ...permission, id: 'p2' } }) })
  await act(async () => { getPermButtons()[1].click() })
  expect(events).toContainEqual({ kind: 'permission-decision', decision: 'allow-session' })
  await act(async () => { push({ ...baseSnap, permission: { ...permission, id: 'p3' } }) })
  await act(async () => { getPermButtons()[2].click() })
  expect(events).toContainEqual({ kind: 'permission-decision', decision: 'deny' })

  const writeConfirm = element.querySelector<HTMLElement>('.assistant-write-confirm[role="alertdialog"]')!
  expect(writeConfirm.textContent).toContain('画布一')
  expect(writeConfirm.textContent).toContain('修改标题')
  expect(writeConfirm.textContent).toContain('调整圆角')
  const writeButtons = [...writeConfirm.querySelectorAll<HTMLButtonElement>('.nomi-write-confirm-actions button')]
  expect(writeButtons).toHaveLength(2)
  await act(async () => { writeButtons[0].click() })
  expect(events).toContainEqual({ kind: 'write-decision', allow: false })
  await act(async () => { writeButtons[1].click() })
  expect(events).toContainEqual({ kind: 'write-decision', allow: true })
})

test('#6010 Escape docks back by syncing the draft and closing the child window', async () => {
  const { element, events } = await mount(snapshot({ draft: '未发送草稿' }))
  const textarea = element.querySelector<HTMLTextAreaElement>('.assistant-composer textarea')!
  await act(async () => {
    textarea.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  expect(events).toEqual([{ kind: 'draft', text: '未发送草稿' }, { kind: 'close' }])
})

test('#6010 detached header is draggable and its buttons opt out of the drag region', () => {
  const css = readFileSync(new FileURL('./assistant-window.css', import.meta.url), 'utf8')
  expect(css).toMatch(/\.assistant-window > header\s*\{[^}]*-webkit-app-region:\s*drag/)
  expect(css).toMatch(/\.assistant-window > header button\s*\{[^}]*-webkit-app-region:\s*no-drag/)
  expect(css).toMatch(/\.assistant-window button\s*\{[^}]*-webkit-app-region:\s*no-drag/)
})

test('#6010 affectedNodeIds are sanitized before reaching the strict host validator', () => {
  const tool: AgentToolRecord = {
    id: 't1', name: 'design_batch_apply', server: 'futureox-design',
    readOnly: false, arguments: {}, status: 'completed', startedAt: 0,
    mutated: true, affectedNodeIds: ['node.1', 'page/2 with space', '', ...Array.from({ length: 40 }, (_, i) => `n.${i}`)],
  }
  const [message] = assistantWindowMessages([{ id: 'a1', role: 'agent', text: 'done', tools: [tool] }])
  const ids = message.tools![0].affectedNodeIds!
  expect(ids).toHaveLength(32)
  expect(ids.slice(0, 3)).toEqual(['node-1', 'page-2-with-space', 'node'])
  for (const id of ids) expect(id).toMatch(/^[\w:-]{1,128}$/)
  expect(ids).toContain('n-0')
})

test('#6010 transient snapshot projection bounds errors, permission prompts and write confirmations', () => {
  const empty = assistantWindowTransient({})
  expect(empty).toEqual({})
  const projected = assistantWindowTransient({
    error: '错'.repeat(1_000),
    permission: {
      id: 'bad id', toolName: '', server: 'futureox-design', reason: 'r'.repeat(400),
      expiresAt: Number.NaN, allowSession: true, arguments: { secret: 'x'.repeat(2_000) },
    },
    write: { pageName: 'p'.repeat(250), summary: Array.from({ length: 25 }, () => 'x'.repeat(600)) },
  })
  const bytes = (value: string) => new TextEncoder().encode(value).length
  expect(bytes(projected.error!)).toBeLessThanOrEqual(2_000)
  expect(projected.permission).toMatchObject({ id: 'bad-id', toolName: 'tool', expiresAt: 0, allowSession: true })
  expect(projected.permission!.reason).toHaveLength(300)
  expect(bytes(projected.permission!.summary!)).toBeLessThanOrEqual(600)
  expect(projected.writeConfirmation!.pageName).toHaveLength(200)
  expect(projected.writeConfirmation!.summary).toHaveLength(20)
  for (const line of projected.writeConfirmation!.summary) expect(bytes(line)).toBeLessThanOrEqual(500)
})
