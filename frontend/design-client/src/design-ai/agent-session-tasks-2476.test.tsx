// @vitest-environment jsdom
// #2476: new-session task entry points and per-prompt selection context.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from '../engine'
import { blank, node } from '../model'
import type { DesktopBridge } from '../desktop'
import DesignAgentPanel from './DesignAgentPanel'

let root: Root | undefined
beforeEach(() => {
  Element.prototype.scrollTo = () => {}
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as typeof ResizeObserver
  }
})
afterEach(() => {
  act(() => root?.unmount())
  root = undefined
  document.body.innerHTML = ''
  Reflect.deleteProperty(window, 'coreDesktop')
  vi.restoreAllMocks()
})

function desktopStub(onTurn: (body: any) => void) {
  return {
    version: 1,
    renderPolicy: { cpuOnly: true },
    designAgent: {
      async status() {
        return {
          status: 'ok', mode: 'local', label: '本机模式',
          providers: [{ id: 'local', name: '本机模式', kind: 'local', model: '本机规则', base_url: '', active: true, has_secret: false }],
        }
      },
      async turn(body: any) {
        onTurn(body)
        return {
          status: 'ok',
          turn: {
            sessionId: 's', skills: [], items: [{ type: 'AgentMessage', id: 'm', text: '已记录。' }],
            operations: [], mutationId: 'mut', assistant: '本机模式', targetPageId: body.context.target_page_id, summary: '已记录。',
          },
        }
      },
      async upsert() { return { status: 'ok' } },
      async activate() { return { status: 'ok' } },
      async remove() { return { status: 'ok' } },
      async cancel() { return { status: 'ok' } },
    },
  } as unknown as DesktopBridge
}

async function mountPanel(editor: Editor, desktop: DesktopBridge) {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root!.render(<DesignAgentPanel editor={editor} desktop={desktop} onClose={() => {}} />) })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

function buttonByData(name: string) {
  const found = document.querySelector<HTMLButtonElement>(`[data-task="${name}"]`)
  if (!found) throw new Error(`missing task ${name}`)
  return found
}

test('the empty Figma session lists runnable task categories and Summarize page runs locally', async () => {
  const doc = blank('页面')
  const frame = node('frame', 0, 0, 320, 200)
  const text = node('text', 12, 16, 180, 30)
  text.name = 'Hero title'
  text.text = 'Hero title'
  frame.children = [text.id]
  text.transform[4] = 12
  text.transform[5] = 16
  doc.nodes[frame.id] = frame
  doc.nodes[text.id] = text
  doc.pages[0].children = [frame.id]
  const editor = new Editor(doc)
  editor.select([text.id])
  let turns = 0
  await mountPanel(editor, desktopStub(() => { turns += 1 }))
  const groups = document.querySelector('[data-testid="agent-task-groups"]')
  expect(groups?.textContent).toContain('整理与打磨')
  expect(groups?.textContent).toContain('生成设计')
  // The first group is expanded, matching Figma's discoverable entry.
  expect(groups?.querySelector('[data-task-group="tidy"]')?.getAttribute('aria-expanded')).toBe('true')
  // A layer-dependent task is enabled because a layer is selected.
  await act(async () => document.querySelector<HTMLButtonElement>('[data-task-group="generate"]')!.click())
  expect(buttonByData('iterate-selection').disabled).toBe(false)
  // Groups are an accordion: reopen Tidy and polish before running its task.
  await act(async () => document.querySelector<HTMLButtonElement>('[data-task-group="tidy"]')!.click())
  await act(async () => buttonByData('summarize-page').click())
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(turns).toBe(0)
  const card = document.querySelector('.design-agent-log')?.textContent || ''
  expect(card).toContain('页面摘要 · 页面')
  expect(card).toContain('图层总数')
  expect(card).toContain('Hero title')
  editor.dispose()
})

test('a selection chip can be removed from one prompt while the canvas selection stays', async () => {
  const doc = blank('页面')
  const text = node('text', 10, 10, 120, 30)
  text.name = 'Chip layer'
  text.text = 'Chip layer'
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  const editor = new Editor(doc)
  editor.select([text.id])
  const bodies: any[] = []
  await mountPanel(editor, desktopStub(body => bodies.push(body)))
  const chips = document.querySelector('[data-testid="agent-selection-context"]')!
  expect(chips.textContent).toContain('Chip layer')
  expect(chips.querySelector(`[data-context-node="${text.id}"]`)).toBeTruthy()
  await act(async () => chips.querySelector<HTMLButtonElement>(`[data-context-toggle="${text.id}"]`)!.click())
  expect(chips.querySelector(`[data-context-node="${text.id}"]`)?.getAttribute('data-excluded')).toBe('true')
  expect(editor.state.selection).toEqual([text.id])

  const area = document.querySelector<HTMLTextAreaElement>('.design-agent-composer textarea')!
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
  await act(async () => {
    setter?.call(area, '请检查这段文案')
    area.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => {
    area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(bodies).toHaveLength(1)
  expect(bodies[0].message).not.toContain('[Embedded Layers]')
  expect(bodies[0].context.selection).toEqual([])
  // The canvas selection is untouched; only this prompt's context changed.
  expect(editor.state.selection).toEqual([text.id])
  editor.dispose()
})
