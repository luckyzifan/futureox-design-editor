// @vitest-environment jsdom
// Issue #3096 ([AI assistant / composer], reported in the docked sidebar):
// pressing Escape while the `/` completion palette was open emptied the whole
// draft (`setInput('')` in the textarea keydown handler), while the `@` palette
// only closed itself and kept the text.
//
// Contract pinned here: the first Escape closes the open palette and leaves the
// draft byte-for-byte intact; typing re-opens the palette; a second Escape keeps
// the existing "close the assistant / clear editing entry" behavior. Keyboard
// behavior only -- jsdom dispatches synthetic KeyboardEvents, no pixels.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node } from './model'
import type { DesktopBridge } from './desktop'
import DesignAgentPanel from './design-ai/DesignAgentPanel'
import { DesignAgentDock } from './design-ai/DesignAgentDock'
import { getAgentDock, openAgentDock, resetAgentDockForTests } from './design-ai/design-agent-dock'

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

function stubHost(): DesktopBridge {
  return {
    designAgent: {
      async status() {
        return {
          status: 'ok' as const,
          providers: [{ id: 'local', name: '本机模式', kind: 'local', model: '本机规则', base_url: '', active: true, has_secret: false }],
        }
      },
      async turn() { return { status: 'ok' as const, turn: {} } },
      async upsert() { return { status: 'ok' as const } },
      async activate() { return { status: 'ok' as const } },
      async remove() { return { status: 'ok' as const } },
      async cancel() { return { status: 'ok' as const } },
    },
  } as unknown as DesktopBridge
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  window.localStorage.clear()
  Element.prototype.scrollTo = () => {}
  const doc = blank('Escape')
  const hero = node('frame', 0, 0, 160, 100)
  hero.name = 'Hero Frame'
  doc.nodes[hero.id] = hero
  doc.pages[0].children = [hero.id]
  editor = new Editor(doc)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  host?.remove()
  host = undefined
  document.body.innerHTML = ''
  resetAgentDockForTests()
  editor?.dispose()
  editor = undefined
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function mount(children: React.ReactNode) {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root!.render(children) })
  await act(async () => { await Promise.resolve() })
}

async function typeInto(value: string) {
  const field = document.querySelector('textarea[aria-label="设计对话"]') as HTMLTextAreaElement
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  return field
}

async function pressEscape(field: HTMLTextAreaElement) {
  await act(async () => {
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await Promise.resolve()
  })
}

test('#3096 Escape closes the slash palette and preserves the typed draft', async () => {
  await mount(<DesignAgentPanel editor={editor!} desktop={stubHost()} onClose={() => {}} />)

  const field = await typeInto('/m')
  expect(document.querySelector('.nomi-slash-palette')).not.toBeNull()
  expect(document.querySelectorAll('.nomi-slash-item').length).toBeGreaterThan(0)

  await pressEscape(field)

  // Palette gone, draft intact (the old handler called setInput('')).
  expect(document.querySelector('.nomi-slash-palette')).toBeNull()
  expect(field.value).toBe('/m')
  expect(editor!.canUndo).toBe(false)

  // Typing again re-opens the dismissed palette.
  const reopened = await typeInto('/mc')
  expect(document.querySelector('.nomi-slash-palette')).not.toBeNull()
  expect(reopened.value).toBe('/mc')

  // Dismiss once more and check the draft survives a repeated dismissal too.
  await pressEscape(reopened)
  expect(document.querySelector('.nomi-slash-palette')).toBeNull()
  expect(reopened.value).toBe('/mc')
})

test('#3096 a second Escape still closes the assistant and keeps the draft', async () => {
  await mount(<DesignAgentDock editor={editor!} desktop={stubHost()} />)
  await act(async () => { openAgentDock({ pageId: editor!.state.page, send: false }) })
  const field = await typeInto('/m')
  expect(document.querySelector('.nomi-slash-palette')).not.toBeNull()

  await pressEscape(field)
  expect(document.querySelector('.nomi-slash-palette')).toBeNull()
  expect(field.value).toBe('/m')
  expect(getAgentDock().open).toBe(true)

  // Second Escape keeps the documented close behavior, still without touching
  // the text in the composer.
  await pressEscape(field)
  expect(getAgentDock().open).toBe(false)
  expect((document.querySelector('textarea[aria-label="设计对话"]') as HTMLTextAreaElement).value).toBe('/m')
  expect(editor!.canUndo).toBe(false)
})

test('#3096 the @ layer palette keeps its close-only Escape contract', async () => {
  await mount(<DesignAgentDock editor={editor!} desktop={stubHost()} />)
  await act(async () => { openAgentDock({ pageId: editor!.state.page, send: false }) })
  const field = await typeInto('@Hero')
  expect(document.querySelector('.nomi-layer-mention-palette')).not.toBeNull()

  await pressEscape(field)
  expect(document.querySelector('.nomi-layer-mention-palette')).toBeNull()
  expect(field.value).toBe('@Hero')
  expect(getAgentDock().open).toBe(true)

  await pressEscape(field)
  expect(getAgentDock().open).toBe(false)
  expect((document.querySelector('textarea[aria-label="设计对话"]') as HTMLTextAreaElement).value).toBe('@Hero')
})
