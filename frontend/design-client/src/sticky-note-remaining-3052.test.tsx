// #3052 — the remaining FigJam sticky-note behavior in Figma layout: default
// placement size/palette, the contextual S shortcut, auto-height, and
// Cmd/Ctrl+Enter creating the next note. Actual mounted Canvas + real
// Editor/WASM under jsdom. Screen-reader labels and native Electron input are
// covered by the toolbar test and its sibling, not claimed here.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { figjamStickyDefaultFill, figjamStickyPalette, stickyNoteNextGap } from './board-tools'
import { Canvas } from './Canvas'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { kernelTextLayout } from './kernel/picking'
import { blank } from './model'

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
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  expect(errors).toEqual([])
})

const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
const editorArea = () => mount.querySelector<HTMLTextAreaElement>('textarea[data-canvas-text-editor]')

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

function typeInto(area: HTMLTextAreaElement, text: string) {
  Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(area, text)
  area.dispatchEvent(new Event('input', { bubbles: true }))
}

async function typeText(area: HTMLTextAreaElement, text: string) {
  await act(async () => {
    typeInto(area, text)
    for (let i = 0; i < 4; i++) await Promise.resolve()
  })
}

async function pressKey(target: Element, key: string, options: KeyboardEventInit = {}) {
  let event!: KeyboardEvent
  await act(async () => {
    event = new KeyboardEvent('keydown', { key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, bubbles: true, cancelable: true, ...options })
    target.dispatchEvent(event)
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  return event
}

async function placeSticky(x: number, y: number) {
  await act(async () => { await dispatchEditorCommand(editor, 'set-tool-sticky') })
  expect(editor.state.tool).toBe('sticky')
  await act(async () => pointer('pointerdown', x, y))
  await act(async () => {
    pointer('pointerup', x, y)
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  const rootId = editor.state.selection[0]
  const note = editor.state.doc.nodes[rootId]
  expect(note.board?.kind).toBe('sticky')
  const area = editorArea()
  expect(area).not.toBeNull()
  await vi.waitFor(() => expect(document.activeElement).toBe(area))
  return { rootId, textId: note.children[0], area: area!, note }
}

test('#3052 click placement defaults to 240×240 and the FigJam sticky palette', async () => {
  await renderCanvas()
  const { note, textId } = await placeSticky(120, 120)
  expect(note.width).toBe(240)
  expect(note.height).toBe(240)
  expect(note.fills[0].color).toBe(figjamStickyDefaultFill)
  expect(note.fills[0].color).toBe('#FFE299')
  expect(figjamStickyPalette).toContain(note.fills[0].color)
  const text = editor.state.doc.nodes[textId]
  expect(text.kind).toBe('text')
  expect([text.width, text.height]).toEqual([208, 208])
  expect(text.text).toBe('写下想法')
})

test('#3052 S stays sticky in a board/sticky context and remains Slice outside it', async () => {
  await renderCanvas()
  const { rootId, area } = await placeSticky(120, 120)
  await pressKey(area, 'Escape')
  expect(editorArea()).toBeNull()
  expect(editor.state.tool).toBe('sticky')

  // The armed sticky tool is a clear FigJam context: S must not become Slice.
  await act(async () => host().focus())
  let event = await pressKey(host(), 's')
  expect(event.defaultPrevented).toBe(true)
  expect(editor.state.tool).toBe('sticky')

  // Selecting a sticky layer keeps the same context even with the Select tool.
  await act(async () => { await dispatchEditorCommand(editor, 'set-tool-default') })
  await act(async () => editor.select([rootId]))
  expect(editor.state.tool).toBe('select')
  await act(async () => host().focus())
  event = await pressKey(host(), 's')
  expect(event.defaultPrevented).toBe(true)
  expect(editor.state.tool).toBe('sticky')

  // With no board tool and no board selection, official Figma Design keeps
  // S = Sticky note and moves Slice to Ctrl+Shift+S on macOS (Ctrl+Alt+Shift+S on Win/Linux).
  await act(async () => { editor.select([]); await dispatchEditorCommand(editor, 'set-tool-default') })
  expect(editor.state.tool).toBe('select')
  await act(async () => host().focus())
  event = await pressKey(host(), 's')
  expect(event.defaultPrevented).toBe(true)
  expect(editor.state.tool).toBe('sticky')
})

test('#3052 sticky auto-grows its frame and text box when the text overflows', async () => {
  await renderCanvas()
  const before = editor.state.doc
  const { rootId, textId, area, note } = await placeSticky(100, 100)
  const longText = Array.from({ length: 24 }, (_, index) => `Line ${index + 1}: sticky text that wraps and grows`).join('\n')
  await typeText(area, longText)
  await pressKey(area, 'Escape')
  expect(editorArea()).toBeNull()

  const grown = editor.state.doc.nodes[rootId]
  const text = editor.state.doc.nodes[textId]
  const layout = kernelTextLayout(text)
  expect(layout.height).toBeGreaterThan(208)
  expect(text.text).toBe(longText)
  expect(text.height).toBeGreaterThan(208)
  expect(text.height).toBeGreaterThanOrEqual(layout.height)
  expect(grown.height).toBe(text.height + 32)
  expect(grown.height).toBeGreaterThan(note.height)
  expect(grown.width).toBe(240)
  expect(text.width).toBe(208)
  expect(text.transform[5]).toBe(16)
  expect(text.constraints?.referenceHeight).toBe(grown.height)

  // The placement and its first text still undo as one creation step.
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
  expect(editor.canUndo).toBe(false)
})

test('#3052 Cmd+Enter commits the note and creates the next sticky to its right in editing mode', async () => {
  await renderCanvas()
  const before = editor.state.doc
  const first = await placeSticky(100, 100)
  await typeText(first.area, 'first note')
  const enter = await pressKey(first.area, 'Enter', { metaKey: true })
  expect(enter.defaultPrevented).toBe(true)

  const page = editor.state.doc.pages.find(item => item.id === editor.state.page)!
  expect(page.children).toHaveLength(2)
  expect(page.children).toContain(first.rootId)
  const nextRootId = page.children.find(id => id !== first.rootId)!
  const nextRoot = editor.state.doc.nodes[nextRootId]
  const nextText = editor.state.doc.nodes[nextRoot.children[0]]
  const oldRoot = editor.state.doc.nodes[first.rootId]
  expect(nextRoot.board?.kind).toBe('sticky')
  expect([nextRoot.width, nextRoot.height]).toEqual([240, 240])
  expect(nextRoot.fills[0].color).toBe('#FFE299')
  expect(nextText.kind).toBe('text')
  expect(nextText.text).toBe('写下想法')
  expect(nextRoot.transform[4]).toBe(oldRoot.transform[4] + oldRoot.width + stickyNoteNextGap)
  expect(nextRoot.transform[5]).toBe(oldRoot.transform[5])
  expect(editor.state.selection).toEqual([nextRootId])
  expect(editor.state.doc.nodes[first.textId].text).toBe('first note')

  const nextArea = editorArea()
  expect(nextArea).not.toBeNull()
  expect(nextArea).not.toBe(first.area)
  await vi.waitFor(() => expect(document.activeElement).toBe(nextArea))
  expect([nextArea!.selectionStart, nextArea!.selectionEnd]).toEqual([0, nextText.text.length])

  await typeText(nextArea!, 'second note')
  await pressKey(nextArea!, 'Escape')
  expect(editor.state.doc.nodes[nextText.id].text).toBe('second note')

  // Typing in the next note amends its creation; one undo removes the new
  // note and its text while keeping the first note intact.
  await act(async () => editor.undo())
  expect(editor.state.doc.nodes[nextRootId]).toBeUndefined()
  expect(editor.state.doc.nodes[first.rootId]).toBeDefined()
  expect(editor.state.doc.nodes[first.textId].text).toBe('first note')
  expect(editor.canUndo).toBe(true)
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
  expect(editor.canUndo).toBe(false)
})

test('#5125 Ctrl+Enter while editing a customized sticky inherits its custom color and width on Canvas', async () => {
  await renderCanvas()
  const first = await placeSticky(100, 100)
  await pressKey(first.area, 'Escape')
  expect(editorArea()).toBeNull()

  await act(async () => {
    await dispatchEditorCommand(editor, 'set-tool-default')
    editor.updateProperties([first.rootId], draft => {
      draft.fills[0] = { ...draft.fills[0], color: '#FFA8DB' }
      draft.width = 320
    }, '自定义便签配色与宽度')
  })

  // Double-click sticky to re-enter text edit, then press Ctrl+Enter.
  await act(async () => {
    pointer('pointerdown', 180, 180, { detail: 2 })
    pointer('pointerup', 180, 180, { detail: 2 })
    host().dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: 180, clientY: 180 }))
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  const editArea = editorArea()
  expect(editArea).not.toBeNull()
  const ctrlEnter = await pressKey(editArea!, 'Enter', { ctrlKey: true })
  expect(ctrlEnter.defaultPrevented).toBe(true)

  const page = editor.state.doc.pages.find(item => item.id === editor.state.page)!
  expect(page.children).toHaveLength(2)
  const nextRootId = page.children.find(id => id !== first.rootId)!
  const nextRoot = editor.state.doc.nodes[nextRootId]
  const nextText = editor.state.doc.nodes[nextRoot.children[0]]
  expect(nextRoot.board?.kind).toBe('sticky')
  expect(nextRoot.fills[0].color).toBe('#FFA8DB')
  expect(nextRoot.width).toBe(320)
  expect(nextRoot.height).toBe(240)
  expect(nextRoot.transform[4]).toBe(editor.state.doc.nodes[first.rootId].transform[4] + 320 + stickyNoteNextGap)
  expect(nextText.width).toBe(288)
})
