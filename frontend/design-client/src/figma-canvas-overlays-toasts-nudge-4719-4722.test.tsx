// @vitest-environment jsdom
// Regression coverage for #4722 (keyboard nudge undo coalescing, the ⌃⇧/
// shortcut reference chord, English operation toasts) and #4719 (canvas
// overlay collisions, inline prototype dock, present header zoom controls).
// Mounted Canvas/Editor plus real DOM events. jsdom performs no layout, so
// overlay geometry is asserted through the placement code's DOM output, not
// pixels, and never claims real Electron or GPU behaviour.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { blank, defaultLayoutGrid, node } from './model'
import { interfacePreference } from './interface-preference'
import { nudgePreference } from './nudge-preference'
import { LayoutGuidePanel } from './LayoutGuidePanel'
import { PrototypePlayer } from './PrototypePlayer'
import { computeInlinePreviewArea } from './prototype-preview-layout'
import { presentChrome } from './english-chrome'
import { shortcutReferenceChord } from './shortcut-reference-chord'
import { closeShortcutReference, shortcutReferenceOpen } from './shortcut-reference-session'
import type { ShortcutContext } from './shortcut-profiles'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => {
      props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
    }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
if (!globalThis.ResizeObserver) {
  ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class { observe() {} disconnect() {} }
}
if (!window.matchMedia) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
  })
}
const css = (globalThis as { CSS?: { escape?: (value: string) => string } }).CSS
if (!css?.escape) {
  Object.defineProperty(globalThis, 'CSS', { configurable: true, value: { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) } })
}
Object.defineProperties(HTMLElement.prototype, {
  clientWidth: { configurable: true, get: () => 1000 }, clientHeight: { configurable: true, get: () => 800 },
})
HTMLElement.prototype.setPointerCapture = () => {}
HTMLElement.prototype.hasPointerCapture = () => false
HTMLElement.prototype.releasePointerCapture = () => {}
HTMLCanvasElement.prototype.getContext = () => null
vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {} })

let mount: HTMLDivElement, root: Root, editor: Editor, errors: unknown[][]
beforeEach(() => {
  errors = []; const error = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); error(...args) })
  interfacePreference.reset(); nudgePreference.reset()
  interfacePreference.set({ uiMode: 'figma' })
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  editor = new Editor(blank('Canvas overlays')); editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
})
afterEach(async () => {
  vi.useRealTimers()
  await act(async () => root.unmount()); editor.dispose()
  closeShortcutReference(false)
  mount.remove(); document.body.innerHTML = ''
  interfacePreference.reset(); nudgePreference.reset()
  Reflect.deleteProperty(navigator, 'platform')
  vi.restoreAllMocks(); expect(errors).toEqual([])
})
// undoStack is engine-private; tests read only its length through this view.
const undoEntries = (target: Editor): unknown[] => (target as unknown as { undoStack: unknown[] }).undoStack
const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
async function render(nodes: ReturnType<typeof node>[]) {
  const doc = blank('Canvas overlays'); doc.nodes = Object.fromEntries(nodes.map(n => [n.id, n])); doc.pages[0].children = nodes.map(n => n.id)
  doc.id = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'; doc.pages[0].id = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
  await act(async () => { editor.load(doc); editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false }) })
  await act(async () => { root.render(<Canvas editor={editor} />); for (let i = 0; i < 6; i++) await Promise.resolve() })
  host().focus(); return doc
}
function key(value: string, options: KeyboardEventInit = {}, type = 'keydown', target: EventTarget = host()) {
  const event = new KeyboardEvent(type, { key: value, code: value.length === 1 ? `Key${value.toUpperCase()}` : value, bubbles: true, cancelable: true, ...options })
  target.dispatchEvent(event); return event
}
async function tap(value: string, options: KeyboardEventInit = {}) {
  await act(async () => { key(value, options); key(value, options, 'keyup') })
}

test('five quick arrow taps coalesce into one undo entry and undo reverts all of them', async () => {
  const n = node('rectangle', 20, 40, 100, 80), before = await render([n])
  await act(async () => editor.select([n.id]))
  for (let i = 0; i < 5; i++) await tap('ArrowRight')
  expect(editor.state.doc.nodes[n.id].transform[4]).toBe(25)
  expect(undoEntries(editor).length).toBe(1)
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before); expect(editor.canUndo).toBe(false)
})

test('a pause beyond the coalescing window starts a new undo step', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const n = node('rectangle', 20, 40, 100, 80), before = await render([n])
  await act(async () => editor.select([n.id]))
  await tap('ArrowRight'); await tap('ArrowRight')
  expect(undoEntries(editor).length).toBe(1)
  vi.setSystemTime(Date.now() + 500)
  await tap('ArrowRight')
  expect(editor.state.doc.nodes[n.id].transform[4]).toBe(23)
  expect(undoEntries(editor).length).toBe(2)
  await act(async () => editor.undo())
  expect(editor.state.doc.nodes[n.id].transform[4]).toBe(22)
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
})

test('a modifier change and a selection change each start a new undo step inside the window', async () => {
  const a = node('rectangle', 20, 40, 100, 80), b = node('rectangle', 200, 40, 100, 80), before = await render([a, b])
  await act(async () => { editor.select([a.id]); nudgePreference.set({ small: 1, big: 10 }) })
  await tap('ArrowRight')
  await tap('ArrowRight', { shiftKey: true })
  expect(undoEntries(editor).length).toBe(2)
  await act(async () => editor.undo())
  expect(editor.state.doc.nodes[a.id].transform[4]).toBe(21)
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
  await act(async () => { editor.select([a.id]) })
  await tap('ArrowRight')
  await act(async () => editor.select([b.id]))
  await tap('ArrowRight')
  // The selection change splits the burst even inside the window: a keeps its
  // own entry, b's nudge opens another one.
  expect(undoEntries(editor).length).toBe(2)
  expect(editor.state.doc.nodes[a.id].transform[4]).toBe(21)
  expect(editor.state.doc.nodes[b.id].transform[4]).toBe(201)
  await act(async () => editor.undo())
  expect(editor.state.doc.nodes[b.id].transform[4]).toBe(200)
})

const chordContext: ShortcutContext = { profile: 'figma-like', platform: 'mac', uiMode: 'figma' }
const chordEvent = (keyValue: string) => ({
  key: keyValue, code: 'Slash', ctrlKey: true, shiftKey: true, metaKey: false, altKey: false,
  repeat: false, isComposing: false, defaultPrevented: false, keyCode: 0,
  getModifierState: () => false, target: null, preventDefault: () => {},
})

test('the ⌃⇧/ chord matches both key shapes and toggles the shortcut reference dock', () => {
  const chordEditor = new Editor(blank('Shortcut chord'))
  try {
    expect(shortcutReferenceOpen()).toBe(false)
    // US macOS reports Shift+Slash as '?'.
    expect(shortcutReferenceChord(chordEditor, chordEvent('?'), null, chordContext)).toBe(true)
    expect(shortcutReferenceOpen()).toBe(true)
    // Other layouts report '/'.
    expect(shortcutReferenceChord(chordEditor, chordEvent('/'), null, chordContext)).toBe(true)
    expect(shortcutReferenceOpen()).toBe(false)
  } finally { chordEditor.dispose() }
})

test('the physical Control+Shift+Slash press still opens the dock when the glyph resolves to nothing', () => {
  const chordEditor = new Editor(blank('Shortcut chord physical'))
  try {
    // A glyph that matches no binding keeps the physical Slash-chord fallback.
    expect(shortcutReferenceChord(chordEditor, chordEvent('x'), null, chordContext)).toBe(true)
    expect(shortcutReferenceOpen()).toBe(true)
    expect(shortcutReferenceChord(chordEditor, chordEvent('/'), null, chordContext)).toBe(true)
    expect(shortcutReferenceOpen()).toBe(false)
  } finally { chordEditor.dispose() }
})

test('another command resolved for the same key keeps its claim over the physical fallback', () => {
  const chordEditor = new Editor(blank('Shortcut chord claim'))
  try {
    // Ctrl+Shift+Slash reported as a glyph that another command owns must not
    // open the dock or swallow the press.
    expect(shortcutReferenceChord(chordEditor, chordEvent('x'), { command: 'undo', combo: 'Ctrl+Shift+/' }, chordContext)).toBe(false)
    expect(shortcutReferenceOpen()).toBe(false)
  } finally { chordEditor.dispose() }
})

test('English chrome presents the canvas operation labels that leaked Chinese', () => {
  const expected = [
    ['创建并应用共享样式', 'Create and apply shared style'],
    ['拖动调整圆弧扫过角', 'Drag to change the arc sweep'],
    ['添加布局网格', 'Add layout grid'],
    ['添加效果', 'Add effect'],
    ['新建页面分隔线', 'New page divider'],
  ] as const
  for (const [zh, en] of expected) expect(presentChrome(zh, 'en')).toBe(en)
})

test('the inline prototype default dock clears the bottom zoom pill band', () => {
  expect(computeInlinePreviewArea(1440, 900).defaultBottom).toBe(788)
  expect(computeInlinePreviewArea(1440, 900, { left: 240, top: 40, right: 1199, bottom: 900 }).defaultBottom).toBe(788)
})

test('the layout guide settings popover ends above the canvas bottom chrome', async () => {
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 })
  const workspace = document.createElement('div'); workspace.className = 'canvas-workspace'
  const bar = document.createElement('div'); bar.className = 'floating-toolbar figma-workspace-tools'
  workspace.append(bar); document.body.append(workspace)
  const chromeRect = (top: number) => ({ left: 300, top, right: 900, bottom: top + 44, width: 600, height: 44, x: 300, y: top, toJSON() {} })
  bar.getBoundingClientRect = () => chromeRect(844)
  // jsdom performs no layout, so the visibility probe must report the bar too.
  bar.getClientRects = () => [chromeRect(844)] as unknown as DOMRectList
  const frame = node('frame', 40, 30, 360, 240); frame.layoutGrids = [defaultLayoutGrid()]
  const doc = blank('Layout guide popover'); doc.schemaVersion = 12
  doc.nodes = { [frame.id]: frame }; doc.pages[0].children = [frame.id]
  await act(async () => { editor.load(doc) })
  await act(async () => { root.render(<LayoutGuidePanel editor={editor} frame={frame} ids={[frame.id]} compact />); for (let i = 0; i < 4; i++) await Promise.resolve() })
  const trigger = mount.querySelector<HTMLElement>('.layout-guide-trigger')!
  // A trigger row near the window's bottom edge places the popover over the
  // toolbar's band on main; the placement must stop above it instead.
  trigger.getBoundingClientRect = () => ({ left: 1250, top: 880, right: 1290, bottom: 900, width: 40, height: 20, x: 1250, y: 880, toJSON() {} })
  await act(async () => { trigger.click() })
  const popover = mount.querySelector<HTMLElement>('.layout-guide-popover')!
  expect(popover).not.toBeNull()
  // CSSOM returns the specified values with units.
  const bottom = Number.parseFloat(popover.style.top)
  expect(bottom).toBeGreaterThan(0)
  expect(bottom).toBeLessThanOrEqual(836)
  expect(Number.parseFloat(popover.style.maxHeight)).toBeLessThanOrEqual(828)
})

test('the present header keeps one zoom control and the fit summary', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const frame = node('frame', 0, 0, 320, 480); frame.name = 'Onboarding'
  const doc = blank('Present header'); doc.nodes = { [frame.id]: frame }; doc.pages[0].children = [frame.id]
  await act(async () => { root.render(<PrototypePlayer document={doc} presentation pageId={doc.pages[0].id} onClose={() => {}} />); for (let i = 0; i < 6; i++) await Promise.resolve() })
  expect(document.querySelector('[data-testid="prototype-zoom-fit"]')).toBeNull()
  expect(document.querySelector('[data-testid="prototype-zoom-actual"]')).toBeNull()
  expect(document.querySelector('[data-testid="prototype-scale-trigger"]')?.textContent).toContain('Fit')
})
