// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { CanvasContextMenu } from './CanvasContextMenu'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { Layers } from './Layers'
import { ViewControls } from './ViewControls'
import { blank, defaultLayout, defaultSizing, defaultLayoutGrid, node } from './model'
import { PendingEditContext } from './pending-edit-context'
import { installTestGlobals } from './test-dom'

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined
beforeEach(() => {
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  Element.prototype.scrollTo = () => {}
  if (!Element.prototype.setPointerCapture) Element.prototype.setPointerCapture = () => {}
  if (!Element.prototype.hasPointerCapture) Element.prototype.hasPointerCapture = () => false
  if (!Element.prototype.releasePointerCapture) Element.prototype.releasePointerCapture = () => false
  if (typeof globalThis.ResizeObserver !== 'function') globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as typeof ResizeObserver
  installTestGlobals({ requestAnimationFrame: () => 1, cancelAnimationFrame: () => {}, IS_REACT_ACT_ENVIRONMENT: true })
})
afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  host?.remove()
  editor?.dispose()
  root = undefined; host = undefined; editor = undefined
  document.body.replaceChildren()
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function mount(element: React.ReactNode) {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root!.render(<>{element}</>); for (let i = 0; i < 4; i++) await Promise.resolve() })
  return host
}

test('#6053 Figma auto layout inspector integrates W/H sizing modes and moves Wrap into the flow segmented bar', async () => {
  const doc = blank('UI3 layout')
  const frame = node('frame', 0, 0, 340, 280)
  frame.layout = { ...defaultLayout(), mode: 'horizontal' }
  frame.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  editor = new Editor(doc)
  editor.select([frame.id])
  await mount(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>)
  // W/H numeric inputs keep their full row without inline sizing selects (#6491),
  // and the single 2-column sizing mode row sits directly below `.geometry-dimensions`.
  expect(host!.querySelector('.geometry-dimensions button[aria-label="宽度模式"]')).toBeNull()
  expect(host!.querySelector('.geometry-dimensions button[aria-label="高度模式"]')).toBeNull()
  const sizingRows = host!.querySelectorAll('.layout-panel .figma-sizing-modes')
  expect(sizingRows).toHaveLength(1)
  expect(host!.querySelector('.geometry-dimensions + .figma-sizing-modes button[aria-label="宽度模式"]')).not.toBeNull()
  expect(host!.querySelector('.geometry-dimensions + .figma-sizing-modes button[aria-label="高度模式"]')).not.toBeNull()
  const wrap = host!.querySelector<HTMLButtonElement>('.layout-flow .layout-flow-wrap')!
  expect(wrap).not.toBeNull()
  expect(wrap.getAttribute('aria-label')).toBe('自动换行')
  await act(async () => { wrap.click() })
  expect(editor.state.doc.nodes[frame.id].layout?.wrap).toBe(true)
  // Header controls now carry visual affordances.
  const preset = host!.querySelector<HTMLButtonElement>('button.frame-size-preset')!
  expect(preset.querySelector('svg')).not.toBeNull()
  const css = readFileSync('src/styles.css', 'utf8')
  const figmaCss = readFileSync('src/figma-editor-workspace.css', 'utf8')
  expect(css).toMatch(/\.inspector \.frame-size-preset \{[^}]*border: 1px solid/)
  expect(figmaCss).toMatch(/\.figma-appearance-more > summary,[\s\S]*?border: 1px solid/)
  expect(css).toContain('.editor-shell[data-ui-mode="figma"] .figma-legacy-wrap-check { display: none; }')
})

test('#6053 Layers filter chips wait for search/filter state and single-page Figma page list is compact', async () => {
  const doc = blank('UI3 layers')
  const frame = node('frame', 0, 0, 200, 150); frame.name = 'Hero'
  doc.nodes[frame.id] = frame; doc.pages[0].children = [frame.id]
  editor = new Editor(doc)
  await mount(<Layers editor={editor} />)
  expect(host!.querySelector('[data-testid="figma-layer-type-filters"]')).toBeNull()
  const body = host!.querySelector<HTMLElement>('.page-list-body')!
  expect(Number.parseFloat(body.style.height)).toBeLessThan(64)
  const search = host!.querySelector<HTMLButtonElement>('button[aria-label="搜索图层"]')!
  await act(async () => { search.click(); for (let i = 0; i < 4; i++) await Promise.resolve() })
  // #8120: compact single-row find bar hides redundant chip bar until options are expanded.
  expect(host!.querySelector('[data-testid="figma-layer-type-filters"]')).toBeNull()
  await act(async () => { host!.querySelector<HTMLButtonElement>('.windows-find-bar button[aria-expanded]')!.click(); for (let i = 0; i < 4; i++) await Promise.resolve() })
  expect(host!.querySelector('[data-testid="figma-layer-type-filters"]')).not.toBeNull()
})

test('#6053 zoom menu raises above canvas overlays, emits scroll hints, and dismisses stale tooltips', async () => {
  editor = new Editor(blank('UI3 menu'))
  const dismissed = vi.fn()
  document.addEventListener('shared-tooltip-dismiss', dismissed)
  const zoomHost = document.createElement('div')
  zoomHost.className = 'properties-zoom'
  host = document.createElement('div')
  document.body.append(host)
  host.append(zoomHost)
  root = createRoot(zoomHost)
  await act(async () => { root!.render(<ViewControls editor={editor!} size={{ width: 1000, height: 800 }} fit={() => {}} />) })
  const details = zoomHost.querySelector('details')!
  await act(async () => { details.open = true; details.dispatchEvent(new Event('toggle')); for (let i = 0; i < 4; i++) await Promise.resolve() })
  expect(dismissed).toHaveBeenCalled()
  document.removeEventListener('shared-tooltip-dismiss', dismissed)
  const body = zoomHost.querySelector<HTMLElement>('[data-testid="view-menu-body"]')!
  expect(body.querySelector('[data-testid="view-menu-scroll-top"]')).not.toBeNull()
  expect(body.querySelector('[data-testid="view-menu-scroll-bottom"]')).not.toBeNull()
  Object.defineProperty(body, 'scrollHeight', { configurable: true, value: 1000 })
  Object.defineProperty(body, 'clientHeight', { configurable: true, value: 200 })
  await act(async () => { body.scrollTop = 0; body.dispatchEvent(new Event('scroll')) })
  expect(body.querySelector('[data-testid="view-menu-scroll-bottom"]')?.getAttribute('data-visible')).toBe('true')
  expect(body.querySelector('[data-testid="view-menu-scroll-top"]')?.getAttribute('data-visible')).toBeNull()
  await act(async () => { body.scrollTop = 800; body.dispatchEvent(new Event('scroll')) })
  expect(body.querySelector('[data-testid="view-menu-scroll-top"]')?.getAttribute('data-visible')).toBe('true')
  expect(body.querySelector('[data-testid="view-menu-scroll-bottom"]')?.getAttribute('data-visible')).toBeNull()
  const css = readFileSync('src/styles.css', 'utf8')
  expect(css).toMatch(/\.editor-shell \.view-menu-body \{[^}]*z-index: 940;/)
  expect(css).toMatch(/\.editor-shell:has\(\.view-menu\[open\]\) \.floating-toolbar \{ z-index: 930; \}/)
})

test('#6053 tall context menus expose sticky scroll hints and dark chrome uses semantic tokens', async () => {
  const doc = blank('Context scroll')
  const rect = node('rectangle', 10, 10, 40, 30)
  doc.nodes[rect.id] = rect; doc.pages[0].children = [rect.id]
  editor = new Editor(doc)
  editor.select([rect.id])
  await mount(<CanvasContextMenu editor={editor} x={40} y={40} worldPoint={{ x: 0, y: 0 }} origin="canvas" onClose={() => {}} />)
  const menu = document.querySelector<HTMLElement>('[role="menu"].canvas-context-menu:not(.canvas-context-submenu)')!
  expect(document.querySelector('[data-testid="context-menu-scroll-top"]')).not.toBeNull()
  expect(document.querySelector('[data-testid="context-menu-scroll-bottom"]')).not.toBeNull()
  Object.defineProperty(menu, 'scrollHeight', { configurable: true, value: 1200 })
  Object.defineProperty(menu, 'clientHeight', { configurable: true, value: 300 })
  await act(async () => { menu.scrollTop = 0; menu.dispatchEvent(new Event('scroll')) })
  expect(document.querySelector('[data-testid="context-menu-scroll-bottom"]')?.getAttribute('data-visible')).toBe('true')
  await act(async () => { menu.scrollTop = 500; menu.dispatchEvent(new Event('scroll')) })
  expect(document.querySelector('[data-testid="context-menu-scroll-top"]')?.getAttribute('data-visible')).toBe('true')
  const styles = readFileSync('src/styles.css', 'utf8')
  const figma = readFileSync('src/figma-editor-workspace.css', 'utf8')
  expect(styles).toContain('.avatar {')
  expect(styles).not.toMatch(/\.avatar \{[^}]*background: #ece7f5;/)
  expect(styles).toContain('.menu-scroll-hint')
  expect(figma).toMatch(/:root\[data-figma-appearance="dark"\] \.avatar[\s\S]*?background: var\(--workspace-field/)
  expect(figma).toContain('.editor-shell .geometry-actions button { color: var(--workspace-muted); }')
})
