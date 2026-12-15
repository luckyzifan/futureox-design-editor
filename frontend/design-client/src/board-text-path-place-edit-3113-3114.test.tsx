// #3113 / #3114 — composite board tools and text on path hand off to inline
// text editing. Mounted Canvas + real Editor/WASM under jsdom; the render
// device boundary only is replaced. Native pointer, GPU and pixel fidelity are
// not claimed here.
import { readFileSync } from 'node:fs'
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { blank, node, stroke } from './model'
import { dispatchEditorCommand } from './editor-commands'
import { interfacePreference } from './interface-preference'
import { replaceCodeToolFontCache } from './tool-activation'

const bootstrapDom = await vi.hoisted(async () => {
  // @ts-expect-error jsdom is a test-only runtime dependency.
  const { JSDOM } = await import('jsdom')
  const initial = new JSDOM('<!doctype html><html><body></body></html>')
  for (const name of ['window', 'document', 'navigator'])
    vi.stubGlobal(name, name === 'window' ? initial.window : initial.window[name])
  return initial
})
bootstrapDom.window.close()

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({
          ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false,
        })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <canvas data-frame-visible="true" width={1000} height={800} style={{ opacity: 1 }} />
    },
  }
})

let dom: any, root: Root, mount: HTMLDivElement, editor: Editor, errors: unknown[][]
let frames: Map<number, FrameRequestCallback>, frameId: number

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement',
    'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'WheelEvent', 'KeyboardEvent',
    'FocusEvent', 'localStorage',
  ]) vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  frames = new Map()
  frameId = 0
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frames.set(++frameId, fn); return frameId })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {},
  })
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    return this.dataset.frameVisible === 'true'
      ? { getImageData: () => ({ data: new Uint8ClampedArray([18, 52, 86, 255]) }) }
      : null
  })
  vi.stubGlobal('getComputedStyle', () => ({ display: 'block', visibility: 'visible', opacity: '1', backgroundColor: 'rgb(255, 255, 255)' }))
  errors = []
  const error = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); error(...args) })
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma' })
  editor = new Editor(blank())
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  editor.dispose()
  interfacePreference.reset()
  replaceCodeToolFontCache()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  expect(errors).toEqual([])
})

const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
const editorArea = () => mount.querySelector<HTMLTextAreaElement>('textarea[data-canvas-text-editor]')
const boardCount = (kind: string) => Object.values(editor.state.doc.nodes).filter(n => n.board?.kind === kind).length

async function renderCanvas() {
  await act(async () => {
    root.render(<Canvas editor={editor} />)
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  host().focus()
}

function pointer(type: string, x: number, y: number, options: MouseEventInit = {}, target: Element = host(), pointerId = 7) {
  const event = new MouseEvent(type, {
    bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options,
  })
  Object.defineProperties(event, {
    pointerId: { value: pointerId },
    isPrimary: { value: true },
    pointerType: { value: 'mouse' },
  })
  target.dispatchEvent(event)
  return event
}

async function click(x: number, y: number) {
  await act(async () => {
    pointer('pointerdown', x, y)
    pointer('pointerup', x, y)
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
}

function typeInto(area: HTMLTextAreaElement, text: string) {
  Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(area, text)
  area.dispatchEvent(new Event('input', { bubbles: true }))
}

async function key(area: HTMLTextAreaElement, key: string, code: string) {
  let event!: KeyboardEvent
  await act(async () => {
    event = new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true })
    area.dispatchEvent(event)
    for (let i = 0; i < 4; i++) await Promise.resolve()
  })
  return event
}

test('#3114 placing a table commits one board, returns to select, and edits the first cell without stacking', async () => {
  await renderCanvas()
  const before = editor.state.doc
  await act(async () => { await dispatchEditorCommand(editor, 'set-tool-table') })
  expect(editor.state.tool).toBe('table')

  await click(200, 200)

  // Exactly one 3×3 table (19 nodes), never a second board.
  expect(boardCount('table')).toBe(1)
  expect(Object.keys(editor.state.doc.nodes)).toHaveLength(Object.keys(before.nodes).length + 19)
  const root = Object.values(editor.state.doc.nodes).find(n => n.board?.kind === 'table')!
  expect([root.width, root.height]).toEqual([480, 192])
  expect(root.children).toHaveLength(9)

  // The table tool is a one-shot composite: hand the pointer back to select.
  expect(editor.state.tool).toBe('select')
  const area = editorArea()
  expect(area).not.toBeNull()
  await vi.waitFor(() => expect(document.activeElement).toBe(area))
  const firstCell = editor.state.doc.nodes[root.children[0]]
  const firstText = editor.state.doc.nodes[firstCell.children[0]]
  expect(area!.value).toBe('')
  expect([area!.selectionStart, area!.selectionEnd]).toEqual([0, firstText.text.length])

  // "b" is a canvas tool shortcut. The cell field owns the keyboard.
  const versionBeforeTyping = editor.state.version
  const shortcut = await key(area!, 'b', 'KeyB')
  expect(shortcut.defaultPrevented).toBe(false)
  expect(editor.state.tool).toBe('select')
  expect(editor.state.version).toBe(versionBeforeTyping)

  // Draft text stays local until the field closes.
  await act(async () => {
    typeInto(area!, 'Header')
    for (let i = 0; i < 4; i++) await Promise.resolve()
  })
  expect(editor.state.doc.nodes[firstText.id].text).toBe('')
  await act(async () => {
    area!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  expect(editorArea()).toBeNull()
  expect(editor.state.doc.nodes[firstText.id].text).toBe('Header')

  // A later click on another cell only selects/edits it. Before #3114 the
  // table tool was still armed here and this click stacked a second table.
  const nodesAfterTable = Object.keys(editor.state.doc.nodes).length
  await click(440, 232)
  expect(boardCount('table')).toBe(1)
  expect(Object.keys(editor.state.doc.nodes)).toHaveLength(nodesAfterTable)
  expect(editor.state.doc.nodes[root.id].children).toEqual(root.children)

  // Creation and the first cell edit remain one undo step.
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
  expect(editor.canUndo).toBe(false)
})

test('#3114 placing a code block returns to select and focuses its code field', async () => {
  const mono = readFileSync(new URL('../public/fonts/jetbrainsmono/JetBrainsMono-Variable.ttf', import.meta.url)).toString('base64')
  replaceCodeToolFontCache({ id: 'code-tool-test', family: 'JetBrains Mono', data: mono })
  await renderCanvas()
  const before = editor.state.doc
  await act(async () => { await dispatchEditorCommand(editor, 'set-tool-code-block') })
  expect(editor.state.tool).toBe('code-block')

  await click(100, 100)

  expect(boardCount('code-block')).toBe(1)
  expect(Object.keys(editor.state.doc.nodes)).toHaveLength(Object.keys(before.nodes).length + 2)
  expect(editor.state.tool).toBe('select')
  const root = Object.values(editor.state.doc.nodes).find(n => n.board?.kind === 'code-block')!
  const body = editor.state.doc.nodes[root.children[0]]
  const area = editorArea()
  expect(area).not.toBeNull()
  await vi.waitFor(() => expect(document.activeElement).toBe(area))
  expect([area!.value, area!.selectionStart, area!.selectionEnd]).toEqual(['// 在这里编写代码', 0, body.text.length])

  // "r" is the rectangle shortcut; it must type instead of rearming a tool.
  const shortcut = await key(area!, 'r', 'KeyR')
  expect(shortcut.defaultPrevented).toBe(false)
  expect(editor.state.tool).toBe('select')

  await act(async () => {
    typeInto(area!, 'const answer = 42')
    for (let i = 0; i < 4; i++) await Promise.resolve()
  })
  await act(async () => {
    area!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  expect(editorArea()).toBeNull()
  expect(editor.state.doc.nodes[body.id].text).toBe('const answer = 42')
  expect(editor.state.doc.nodes[root.id].board).toEqual({ kind: 'code-block', language: 'javascript' })
})

test('#3114 negative control: repeatable whiteboard shapes stay armed and never open a board text field', async () => {
  await renderCanvas()
  await act(async () => { await dispatchEditorCommand(editor, 'set-tool-shape-whiteboard-square') })
  expect(editor.state.tool).toBe('shape-whiteboard-square')

  await click(100, 100)
  expect(editor.state.tool).toBe('shape-whiteboard-square')
  expect(editorArea()).toBeNull()
  expect(boardCount('shape-whiteboard-square')).toBe(1)

  // Repeatable stamp behavior is intentionally preserved outside the
  // composite table/code-block handoff.
  await click(300, 300)
  expect(boardCount('shape-whiteboard-square')).toBe(2)
})

test('#3113 text on path selects its new text child and opens inline editing; shortcuts stay inert', async () => {
  const curve = node('vector', 20, 60, 200, 60)
  curve.fills = []
  curve.strokes = [stroke('#111827', 4)]
  curve.network = {
    vertices: [{ id: 'v0', x: 0, y: 30 }, { id: 'v1', x: 200, y: 30 }],
    edges: [{ id: 'e0', from: 'v0', to: 'v1' }],
    fillRule: 'nonzero',
  }
  editor.change('seed path', doc => {
    doc.nodes[curve.id] = curve
    doc.pages[0].children = [curve.id]
  })
  editor.select([curve.id])
  await renderCanvas()

  await act(async () => { await dispatchEditorCommand(editor, 'set-tool-text-path') })
  await click(150, 130)

  expect(editor.state.tool).toBe('select')
  const created = editor.state.doc.nodes[editor.state.selection[0]]
  expect(created.kind).toBe('text')
  expect(created.text).toBe('沿路径输入文字')
  expect(created.textPath).toBeDefined()

  const area = editorArea()
  expect(area).not.toBeNull()
  await vi.waitFor(() => expect(document.activeElement).toBe(area))
  // The placeholder is selected, so the first typed character replaces it.
  expect([area!.value, area!.selectionStart, area!.selectionEnd]).toEqual(['沿路径输入文字', 0, created.text.length])

  // "r" (rectangle) and "b" (code block/brush) are single-key canvas tools.
  // With the inline field focused they must type, not rearm a tool.
  const versionBeforeTyping = editor.state.version
  for (const [keyName, code] of [['r', 'KeyR'], ['b', 'KeyB']] as const) {
    const shortcut = await key(area!, keyName, code)
    expect(shortcut.defaultPrevented).toBe(false)
    expect(editor.state.tool).toBe('select')
  }
  expect(editor.state.version).toBe(versionBeforeTyping)

  await act(async () => {
    typeInto(area!, 'BRAND')
    for (let i = 0; i < 4; i++) await Promise.resolve()
  })
  await act(async () => {
    area!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  expect(editorArea()).toBeNull()
  expect(editor.state.doc.nodes[created.id].text).toBe('BRAND')
  // The source curve is untouched by the text edit.
  expect(editor.state.doc.nodes[curve.id]).toEqual(curve)
})

test('#3113 negative control: a blocked text-path placement opens no editor and keeps its own tool', async () => {
  await renderCanvas()
  const before = editor.state.doc
  await act(async () => { await dispatchEditorCommand(editor, 'set-tool-text-path') })
  expect(editor.state.tool).toBe('text-path')

  await click(500, 500) // empty page: no continuous path target

  expect(editorArea()).toBeNull()
  expect(editor.state.doc).toEqual(before)
  expect(editor.state.tool).toBe('text-path')
})
