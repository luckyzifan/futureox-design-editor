// #3052 — Figma layout: placing a sticky note immediately enters text editing.
// Actual mounted Canvas + real Editor/WASM under jsdom. Native pointer, GPU and
// Figma pixel fidelity are not claimed here.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { blank } from './model'
import { dispatchEditorCommand } from './editor-commands'
import { interfacePreference } from './interface-preference'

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

test('#3052 placing a sticky note opens a focused editor; typing stays in the note and undo restores in one step', async () => {
  await renderCanvas()
  const before = editor.state.doc
  await act(async () => { await dispatchEditorCommand(editor, 'set-tool-sticky') })
  expect(editor.state.tool).toBe('sticky')

  await act(async () => pointer('pointerdown', 100, 100))
  await act(async () => pointer('pointermove', 340, 280))
  await act(async () => {
    pointer('pointerup', 340, 280)
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })

  const rootId = editor.state.selection[0]
  const note = editor.state.doc.nodes[rootId]
  expect(note.board?.kind).toBe('sticky')
  const noteText = editor.state.doc.nodes[note.children[0]]
  expect(noteText.kind).toBe('text')

  // The placed note owns a real editor, not the bare canvas.
  const area = editorArea()
  expect(area).not.toBeNull()
  await vi.waitFor(() => expect(document.activeElement).toBe(area))
  // Figma selects the placeholder so the first typed character replaces it.
  expect([area!.selectionStart, area!.selectionEnd]).toEqual([0, noteText.text.length])
  expect(editor.state.tool).toBe('sticky')

  // "y" is the canvas annotation shortcut. While the note field owns the
  // keyboard it must neither switch tools nor be preventDefault'ed.
  const versionBeforeTyping = editor.state.version
  let annotationKey!: KeyboardEvent
  await act(async () => {
    annotationKey = new KeyboardEvent('keydown', {
      key: 'y', code: 'KeyY', bubbles: true, cancelable: true,
    })
    area!.dispatchEvent(annotationKey)
    for (let i = 0; i < 4; i++) await Promise.resolve()
  })
  expect(annotationKey.defaultPrevented).toBe(false)
  expect(editor.state.tool).toBe('sticky')
  expect(editor.state.version).toBe(versionBeforeTyping)

  // Draft input is local to the editor: no per-keystroke document/history write.
  await act(async () => {
    typeInto(area!, 'Sticky #3052')
    for (let i = 0; i < 4; i++) await Promise.resolve()
  })
  expect(editor.state.doc.nodes[noteText.id].text).toBe(noteText.text)
  expect(editor.state.version).toBe(versionBeforeTyping)

  // Escape commits the draft and closes the editor.
  await act(async () => {
    area!.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Escape', code: 'Escape', bubbles: true, cancelable: true,
    }))
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  expect(editorArea()).toBeNull()
  expect(editor.state.doc.nodes[noteText.id].text).toBe('Sticky #3052')
  expect(editor.canUndo).toBe(true)

  // Creation and first text entry share one undo step, exactly like the
  // Figma text tool's newly created layer.
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
  expect(editor.canUndo).toBe(false)
})
