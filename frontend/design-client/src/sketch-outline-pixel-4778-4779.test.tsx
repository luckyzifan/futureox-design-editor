// @vitest-environment jsdom
// Regression contracts for #4778 (#Sketch outline dark canvas, available
// outline command, dynamic banner shortcut) and #4779 (Sketch pixel-preview
// badge contrast/backing, native menu checkbox sync). jsdom DOM/CSS checks
// only: no Electron window, native menu bar, or GPU pixels are exercised here.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import postcss from 'postcss'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { CanvasOutlines, outlinePalette, type OutlineScene } from './CanvasOutlines'
import { commandSearchEntries } from './command-search'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import { useNativeEditorMenu } from './native-editor-menu'
import { resolveShortcut, shortcutLabel, type ShortcutContext, type ShortcutKey } from './shortcut-profiles'
import { ViewControls } from './ViewControls'
import type { DesktopBridge } from './desktop'
import type { SceneEntry } from './geometry'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const globals = globalThis as unknown as Record<string, unknown>
const originalPath2D = globals.Path2D
const originalDOMMatrix = globals.DOMMatrix
class TestPath2D {
  addPath() {}
  rect() {}
}
class TestDOMMatrix {
  constructor(_values?: number[]) {}
}

let root: Root | undefined
let host: HTMLDivElement | undefined
const editors: Editor[] = []

function render(element: React.ReactNode) {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  act(() => { root?.render(element) })
  return host
}

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  globals.Path2D = TestPath2D
  globals.DOMMatrix = TestDOMMatrix
})

afterEach(async () => {
  if (root) await act(async () => { root?.unmount() })
  root = undefined
  editorCleanup()
  host?.remove()
  host = undefined
  interfacePreference.reset()
  localStorage.clear()
  globals.Path2D = originalPath2D
  globals.DOMMatrix = originalDOMMatrix
  vi.restoreAllMocks()
})

function editorCleanup() {
  while (editors.length) editors.pop()?.dispose()
}

function key(value: string, overrides: Partial<ShortcutKey> = {}): ShortcutKey {
  return {
    key: value,
    code: value.length === 1 && /[a-z]/i.test(value) ? `Key${value.toUpperCase()}` : value,
    ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
    repeat: false, isComposing: false, defaultPrevented: false, ...overrides,
  }
}

test('#4778 light and dark outline palettes keep high contrast without changing light output', () => {
  expect(outlinePalette(false)).toEqual({
    background: '#ffffff', layer: '#252525', hidden: '#b7b7b7', selected: '#0d99ff', component: '#9747ff',
  })
  const dark = outlinePalette(true)
  expect(dark.background).not.toBe('#ffffff')
  expect(dark.layer).not.toBe('#252525')
  expect(dark.selected).not.toBe(dark.layer)
  expect(dark.component).not.toBe(dark.layer)
})

test('#4778 CanvasOutlines paints dark paper and light strokes, then follows light appearance', async () => {
  interfacePreference.set({ uiMode: 'sketch', sketchAppearance: 'dark' })
  const normal = node('group', 0, 0, 40, 30)
  const hidden = node('group', 10, 0, 40, 30)
  const selected = node('group', 20, 0, 40, 30)
  const component = node('group', 30, 0, 40, 30)
  component.componentSet = true
  const doc = blank('Outline palette')
  for (const item of [normal, hidden, selected, component]) {
    doc.nodes[item.id] = item
    doc.pages[0].children.push(item.id)
  }
  const entry = (id: string, overrides: Partial<SceneEntry> = {}): SceneEntry => ({
    id, parent: doc.pages[0].id, matrix: [1, 0, 0, 1, 0, 0], bounds: { x: 0, y: 0, width: 40, height: 30 },
    depth: 1, ancestors: [], locked: false, ...overrides,
  })
  const source: OutlineScene = {
    document: doc,
    index: { query: () => [
      entry(normal.id), entry(hidden.id, { hidden: true }), entry(selected.id), entry(component.id),
    ] } as unknown as OutlineScene['index'],
    objectBounds: false,
  }
  const fills: string[] = []
  const strokes: string[] = []
  const context = {
    fillStyle: '', strokeStyle: '', lineWidth: 0,
    setTransform() {},
    fillRect() { fills.push(String(this.fillStyle)) },
    stroke() { strokes.push(String(this.strokeStyle)) },
  }
  vi.spyOn(HTMLCanvasElement.prototype as { getContext(kind: '2d'): CanvasRenderingContext2D | null }, 'getContext')
    .mockReturnValue(context as unknown as CanvasRenderingContext2D)
  await act(async () => {
    render(<CanvasOutlines source={source} view={{ x: 0, y: 0, zoom: 1 }} size={{ width: 200, height: 100 }} selected={new Set([selected.id])} />)
  })
  expect(fills.at(-1)).toBe(outlinePalette(true).background)
  expect(strokes).toEqual([
    outlinePalette(true).layer,
    outlinePalette(true).hidden,
    outlinePalette(true).selected,
    outlinePalette(true).component,
  ])
  await act(async () => { interfacePreference.set({ sketchAppearance: 'light' }) })
  expect(fills.at(-1)).toBe('#ffffff')
  expect(strokes.slice(-4)).toEqual(['#252525', '#b7b7b7', '#0d99ff', '#9747ff'])
})

test('#4778 Sketch mode binds Shift+O and exposes outline view in command search and labels', () => {
  const context: ShortcutContext = { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' }
  expect(resolveShortcut(key('O', { code: 'KeyO', shiftKey: true }), context)?.command).toBe('toggle-outlines')
  expect(shortcutLabel('toggle-outlines', context)).toBe('⇧O')
  const editor = new Editor(blank('Outline command'))
  editors.push(editor)
  const entry = commandSearchEntries(editor, context, 'en').find(row => row.id === 'toggle-outlines')
  expect(entry).toBeDefined()
  expect(entry?.disabled).toBe(false)
  expect(entry?.shortcut).toBe('⇧O')
})

test('#4779 Sketch pixel preview badge renders with the active multiplier and opaque capsule CSS', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  const editor = new Editor(blank('Pixel preview badge'))
  editors.push(editor)
  await act(async () => { editor.set({ pixelPreview: 2 }) })
  await act(async () => {
    render(<div className="sketch-window-zoom"><ViewControls editor={editor} size={{ width: 900, height: 600 }} fit={() => {}} /></div>)
  })
  const badge = host?.querySelector('.pixel-preview-badge')
  expect(badge?.textContent).toBe('像素 2×')
  await act(async () => { editor.set({ pixelPreview: 0 }) })
  expect(host?.querySelector('.pixel-preview-badge')).toBeNull()

  const sketchCss = postcss.parse(readFileSync(new FileURL('./sketch-workspace.css', import.meta.url), 'utf8'))
  const badgeRules: Array<{ selector: string; declarations: Record<string, string> }> = []
  sketchCss.walkRules(rule => {
    if (!rule.selector.includes('.pixel-preview-badge')) return
    const declarations = Object.fromEntries(rule.nodes.filter(item => item.type === 'decl').map(item => [(item as postcss.Declaration).prop, (item as postcss.Declaration).value]))
    expect(declarations['backdrop-filter'] ?? 'none', rule.selector).not.toMatch(/blur/i)
    badgeRules.push({ selector: rule.selector, declarations })
  })
  expect(badgeRules.some(rule => rule.selector.includes('.editor-header .sketch-window-zoom .pixel-preview-badge') && rule.declarations.background)).toBe(true)
  const darkBlock = readFileSync(new FileURL('./sketch-workspace.css', import.meta.url), 'utf8')
  expect(darkBlock).toMatch(/:root\[data-sketch-appearance="dark"\][\s\S]*?\.editor-header \.sketch-window-zoom \.pixel-preview-badge/)
})

test('#4779 useNativeEditorMenu publishes pixel preview on/off to the native menu', async () => {
  const editor = new Editor(blank('Native pixel preview'))
  editors.push(editor)
  const setEditorMenuState = vi.fn(async () => ({ status: 'ok' as const }))
  const setPixelPreview = vi.fn(async (_active: boolean) => ({ status: 'ok' as const }))
  const desktop = { version: 1, setEditorMenuState, setPixelPreview } as unknown as DesktopBridge
  function Probe() {
    useNativeEditorMenu(editor, desktop, 'sketch', true, true, true)
    return <div />
  }
  await act(async () => { render(<Probe />) })
  expect(setPixelPreview).toHaveBeenLastCalledWith(false)
  await act(async () => { editor.set({ pixelPreview: 1 }) })
  expect(setPixelPreview).toHaveBeenLastCalledWith(true)
  await act(async () => { editor.set({ pixelPreview: 0 }) })
  expect(setPixelPreview).toHaveBeenLastCalledWith(false)
})
