// @vitest-environment jsdom
// #3634: the Figma layer context menu opened with an empty separator above its
// first row (AI Design Assistant). The AI block always emitted a leading
// `role="separator"` even though nothing is rendered before it except the
// text-edit row, which already ends with its own separator. The leading line is
// gone; the trailing separator that groups the AI block from the rows below it
// stays, and a text layer keeps exactly one separator before the AI block.
// jsdom only: no Linux Electron window or pixels were verified here.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import CanvasContextMenu from './CanvasContextMenu'
import { multiply } from './geometry'
import { Editor } from './engine'
import { installTestGlobals } from './test-dom'
import { blank, node } from './model'
import { interfacePreference } from './interface-preference'
import { resetAgentDockForTests } from './design-ai/design-agent-dock'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

function fixture(mode: 'figma' | 'sketch', textLayer = false) {
  interfacePreference.set({ locale: 'zh-CN', uiMode: mode })
  const doc = blank('Leading separator')
  const frame = node('frame', 0, 0, 320, 200)
  frame.name = '背景'
  const child = textLayer ? node('text', 12, 12, 160, 24) : node('rectangle', 12, 12, 160, 120)
  child.name = textLayer ? '标题' : 'Image'
  if (textLayer) child.text = 'Hello'
  frame.children = [child.id]
  doc.nodes = { [frame.id]: frame, [child.id]: child }
  doc.pages[0].children = [frame.id]
  editor = new Editor(doc)
  editor.select([child.id])
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  return editor
}

async function openMenu(props: Record<string, unknown> = {}) {
  await act(async () => {
    root!.render(<CanvasContextMenu
      editor={editor!} x={40} y={40} worldPoint={{ x: 0, y: 0 }} origin="layers" onClose={() => {}} {...props} />)
  })
  return document.querySelector<HTMLElement>('[role="menu"].canvas-context-menu:not(.canvas-context-submenu)')!
}

const rowElements = (menu: HTMLElement) => [...menu.children] as HTMLElement[]
const isSeparator = (row: HTMLElement) => row.getAttribute('role') === 'separator'
/** A row is the AI opener itself or wraps it, depending on the branch. */
const isAiRow = (row: HTMLElement) =>
  row.dataset.menuCommand === 'ai-open-assistant' ||
  !!row.querySelector('[data-menu-command="ai-open-assistant"]')
const aiIndex = (rows: HTMLElement[]) => rows.findIndex(isAiRow)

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
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('#3634 the Figma layer menu starts on Copy, not on an empty separator, and moves assistant AI into More', async () => {
  fixture('figma')
  const menu = await openMenu()
  const rows = rowElements(menu)
  expect(rows.length).toBeGreaterThan(0)
  expect(isSeparator(rows[0])).toBe(false)
  expect(rows[0].dataset.menuCommand).toBe('copy')
  expect(rows.some((row, i) => isSeparator(row) && isSeparator(rows[i + 1]))).toBe(false)
  expect(aiIndex(rows)).toBe(-1)
  expect(menu.querySelector('[data-menu-command="ai-rename-layers"]')).not.toBeNull()
  await act(async () => menu.querySelector<HTMLButtonElement>('[data-menu-group="more"]')!.click())
  const more = document.querySelector<HTMLElement>('.canvas-context-submenu')!
  expect(isSeparator(rowElements(more)[0])).toBe(false)
  expect(aiIndex(rowElements(more))).toBeGreaterThan(0)
})

test('#3634 a text layer keeps Copy first and emits no leading or stacked separators', async () => {
  fixture('figma', true)
  const menu = await openMenu({ onEditText: () => {} })
  const rows = rowElements(menu)
  expect(rows[0].getAttribute('role')).toBe('menuitem')
  expect(rows[0].dataset.menuCommand).toBe('copy')
  expect(rows.some(row => row.textContent?.includes('编辑文字'))).toBe(true)
  expect(rows.some((row, i) => isSeparator(row) && isSeparator(rows[i + 1]))).toBe(false)
})

test('#3634 the Sketch layer menu still opens on its first row', async () => {
  fixture('sketch')
  const menu = await openMenu()
  expect(isSeparator(rowElements(menu)[0])).toBe(false)
})

function windowsDesktop() {
  installTestGlobals({ coreDesktop: { version: 1, platform: 'win32' } })
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32')
  return fixture('figma')
}

test('Windows canvas and layers share the Figma 126 menu and move secondary commands into flyouts', async () => {
  windowsDesktop()
  const layerMenu = await openMenu()
  expect(layerMenu.dataset.windowsCanvas).toBeUndefined()
  expect(layerMenu.dataset.figmaDesktopMenu).toBe('true')
  expect(rowElements(layerMenu)[0]?.dataset.menuCommand).toBe('copy')
  expect(layerMenu.querySelector('[data-menu-group="layout-options"]')).not.toBeNull()
  const menu = await openMenu({ origin: 'canvas' })
  expect(menu.dataset.windowsCanvas).toBe('true')
  const rows = rowElements(menu)
  expect(rows.slice(0, 3).map(row => row.dataset.menuCommand)).toEqual(['copy', 'paste-here', 'paste-to-replace'])
  expect(rows.at(-1)?.dataset.menuCommand).toBe('flip-vertical')
  expect(rows.some((row, i) => isSeparator(row) && isSeparator(rows[i + 1]))).toBe(false)
  expect(aiIndex(rows)).toBe(-1)
  const open = async (group: string) => {
    await act(async () => menu.querySelector<HTMLButtonElement>(`[data-menu-group="${group}"]`)!.click())
    return document.querySelector<HTMLElement>('.canvas-context-submenu')!
  }
  const copy = await open('copy-as')
  expect(copy.firstElementChild?.getAttribute('data-menu-command')).toBe('copy-link')
  expect(copy.querySelector('kbd')?.textContent).toBe('Ctrl+L')
  expect(copy.querySelector('[data-menu-command="paste-properties"]')).not.toBeNull()
  const layout = await open('layout-options')
  expect(rowElements(layout).flatMap(row => row.dataset.menuCommand ?? [])).toEqual([
    'suggest-auto-layout', 'remove-all-auto-layout', 'fit-frame-content',
  ])
  expect(layout.querySelector<HTMLButtonElement>('[data-menu-command="fit-frame-content"]')?.disabled).toBe(true)
  const more = await open('more')
  expect(more.querySelector('[data-menu-command="cut"]')).not.toBeNull()
  expect(aiIndex(rowElements(more))).toBeGreaterThan(0)
})

test('Windows Resize to fit keeps children in place in a rotated free frame and undoes in one step', async () => {
  const e = windowsDesktop()
  const id = e.state.doc.pages[0].children[0]
  const child = e.state.doc.nodes[id].children[0]
  e.change('rotate frame', d => { d.nodes[id].transform = [0, 1, -1, 0, 260, 80] })
  e.select([id])
  const world = () => multiply(e.state.doc.nodes[id].transform, e.state.doc.nodes[child].transform)
  const initial = world()
  // The real editor restores canvas focus before dispatching from a menu.
  const canvas = document.createElement('div')
  canvas.dataset.testid = 'canvas'
  canvas.tabIndex = 0
  document.body.append(canvas)
  const menu = await openMenu({ origin: 'canvas' })
  await act(async () => menu.querySelector<HTMLButtonElement>('[data-menu-group="layout-options"]')!.click())
  const fit = document.querySelector<HTMLButtonElement>('.canvas-context-submenu [data-menu-command="fit-frame-content"]')!
  expect(fit.disabled).toBe(false)
  try { await act(async () => fit.click()) } finally { canvas.remove() }
  expect(e.state.doc.nodes[id]).toMatchObject({ width: 160, height: 120 })
  expect(world()).toEqual(initial)
  await act(async () => { e.undo() })
  expect(e.state.doc.nodes[id]).toMatchObject({ width: 320, height: 200, transform: [0, 1, -1, 0, 260, 80] })
  expect(world()).toEqual(initial)
})

test('Windows empty canvas puts view actions first and keeps secondary view commands accessible', async () => {
  windowsDesktop().select([])
  const menu = await openMenu({ origin: 'empty-canvas', onToggleUi: () => {} })
  expect(rowElements(menu).flatMap(row => row.dataset.menuCommand ?? [])).toEqual([
    'paste-here', 'toggle-ui', 'figma-show-comments', 'open-command-search',
  ])
  await act(async () => menu.querySelector<HTMLButtonElement>('[data-menu-group="more"]')!.click())
  expect(document.querySelector('.canvas-context-submenu [data-menu-command="toggle-rulers"]')).not.toBeNull()
})
