// @vitest-environment jsdom
// #3070: the Figma canvas selection menu had the full AI section while the
// Sketch selection menu had none, even though ⌘K registered the same AI rows in
// both layouts. The Sketch menu must expose the mode-neutral AI actions and
// dispatch them through the same assistant gateway.
import { afterEach, beforeEach, expect, test } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import CanvasContextMenu from './CanvasContextMenu'
import { Editor } from './engine'
import { blank, node } from './model'
import { interfacePreference } from './interface-preference'
import { commandSearchEntries } from './command-search'
import { AGENT_TARGET_EVENT } from './design-ai/target-event'
import { getAgentDock, resetAgentDockForTests } from './design-ai/design-agent-dock'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

function fixture(mode: 'figma' | 'sketch') {
  interfacePreference.set({ locale: 'zh-CN', uiMode: mode })
  const doc = blank('Context AI')
  const frame = node('frame', 0, 0, 320, 200)
  frame.name = '画板'
  const title = node('text', 12, 12, 160, 24)
  title.name = '标题'
  title.text = 'Hello'
  frame.children = [title.id]
  doc.nodes = { [frame.id]: frame, [title.id]: title }
  doc.pages[0].children = [frame.id]
  editor = new Editor(doc)
  editor.select([frame.id, title.id])
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  return editor
}

async function openMenu() {
  await act(async () => {
    root!.render(<CanvasContextMenu editor={editor!} x={40} y={40} worldPoint={{ x: 0, y: 0 }} origin="canvas" onClose={() => {}} />)
  })
  return document.querySelector<HTMLElement>('[role="menu"].canvas-context-menu:not(.canvas-context-submenu)')!
}

const aiRows = (menu: HTMLElement) => [...menu.querySelectorAll<HTMLButtonElement>('[data-menu-command^="ai-"]')]

beforeEach(() => {
  Element.prototype.scrollTo = () => {}
  resetAgentDockForTests()
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  host?.remove()
  host = undefined
  editor?.dispose()
  editor = undefined
  resetAgentDockForTests()
  interfacePreference.reset()
})

async function openSketchMore(menu: HTMLElement) {
  const moreTrigger = menu.querySelector<HTMLButtonElement>('[data-menu-group="more"]')!
  expect(moreTrigger).not.toBeNull()
  await act(async () => { moreTrigger.click() })
  return document.querySelector<HTMLElement>('.canvas-context-submenu')!
}

test('3070 / #8136 the Sketch selection menu folds the AI rows into More rather than hijacking the top hot zone', async () => {
  fixture('sketch')
  const menu = await openMenu()
  // #8136: AI actions must not hijack the top of the Sketch context menu.
  expect(aiRows(menu)).toHaveLength(0)
  const more = await openSketchMore(menu)
  const ids = aiRows(more).map(row => row.dataset.menuCommand)
  for (const id of ['ai-open-assistant', 'ai-rename-layers', 'ai-rewrite-text',
    'ai-shorten-text', 'ai-translate-text', 'ai-make-prototype'])
    expect(ids).toContain(id)
  // Every right-click row is also reachable from Sketch ⌘K.
  const searchable = new Set(commandSearchEntries(editor!, { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' }, 'zh-CN').map(entry => entry.id))
  for (const id of ids) expect(searchable.has(id!)).toBe(true)

  // All four text/frame actions admit this selection.
  for (const row of aiRows(more)) expect([row.disabled, row.title]).toEqual([false, ''])
})

test('3070 Sketch AI rows inside More dispatch the existing assistant commands', async () => {
  fixture('sketch')
  const menu = await openMenu()
  const more = await openSketchMore(menu)
  const received: Array<Record<string, unknown>> = []
  const listener = (event: Event) => received.push((event as CustomEvent).detail)
  window.addEventListener(AGENT_TARGET_EVENT, listener)
  try {
    await act(async () => {
      aiRows(more).find(row => row.dataset.menuCommand === 'ai-rename-layers')!.click()
      await Promise.resolve()
    })
    expect(received).toHaveLength(1)
    expect(received[0].send).toBe(true)
    expect(received[0].pageId).toBe(editor!.state.page)
    expect(String(received[0].prompt)).toContain('重命名')
  } finally {
    window.removeEventListener(AGENT_TARGET_EVENT, listener)
  }

  const reopened = await openMenu()
  const reopenedMore = await openSketchMore(reopened)
  await act(async () => {
    aiRows(reopenedMore).find(row => row.dataset.menuCommand === 'ai-open-assistant')!.click()
    await Promise.resolve()
  })
  expect(getAgentDock().open).toBe(true)
})

test('3070 Figma keeps its AI section and Sketch empty-canvas menus stay unchanged', async () => {
  fixture('figma')
  const figmaMenu = await openMenu()
  expect(aiRows(figmaMenu).map(row => row.dataset.menuCommand)).toContain('ai-rename-layers')
  await act(async () => { figmaMenu.querySelector<HTMLButtonElement>('[data-menu-group="more"]')!.click() })
  const moreMenu = document.querySelector<HTMLElement>('.canvas-context-submenu')!
  expect(aiRows(moreMenu).map(row => row.dataset.menuCommand)).toContain('ai-open-assistant')

  // An empty-canvas Sketch right-click has no selection, so no AI rows.
  interfacePreference.set({ uiMode: 'sketch' })
  editor!.clearSelection()
  await act(async () => {
    root!.render(<CanvasContextMenu editor={editor!} x={40} y={40} worldPoint={{ x: 0, y: 0 }} origin="empty-canvas" onClose={() => {}} />)
  })
  const emptyMenu = document.querySelector<HTMLElement>('[role="menu"].canvas-context-menu:not(.canvas-context-submenu)')!
  expect(aiRows(emptyMenu)).toHaveLength(0)
})
