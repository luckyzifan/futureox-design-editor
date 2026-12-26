// Actual mounted Canvas pointer input with the real Editor/WASM. Only the
// render-device boundary is replaced; no native browser or GPU claim.
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { blank, node, type DesignNode } from './model'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'
import { dispatchEditorCommand } from './editor-commands'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => {
      props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
    }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

let dom: any, root: Root, mount: HTMLDivElement, editor: Editor, errors: unknown[][]
let frames: Map<number, FrameRequestCallback>
beforeEach(() => {
  ;({ dom, frames } = installCanvasGestureDom())
  errors = []; const error = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); error(...args) })
  localStorage.clear()
  shortcutPreference.set('figma-like')
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  editor = new Editor(blank()); editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose(); interfacePreference.reset(); dom.window.close()
  vi.unstubAllGlobals(); vi.restoreAllMocks(); expect(errors).toEqual([])
})
const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
async function render(nodes: DesignNode[], roots = nodes.map(item => item.id)) {
  const doc = blank('Pencil click no-op'); doc.nodes = Object.fromEntries(nodes.map(item => [item.id, item]))
  doc.pages[0].children = roots
  editor.load(doc); editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  await act(async () => { root.render(<Canvas editor={editor} />); for (let index = 0; index < 6; index++) await Promise.resolve() })
  host().focus(); return editor.state.doc
}
function pointer(type: string, x: number, y: number, options: MouseEventInit = {}) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options })
  Object.defineProperties(event, { pointerId: { value: 7 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  host().dispatchEvent(event); return event
}
async function activate(command: Parameters<typeof dispatchEditorCommand>[1]) {
  host().focus(); await act(async () => { await dispatchEditorCommand(editor, command) })
}
async function clickPoint(x: number, y: number) {
  await act(async () => pointer('pointerdown', x, y))
  await act(async () => pointer('pointerup', x, y))
}
async function drag(points: readonly [number, number][]) {
  const [first, ...rest] = points
  await act(async () => pointer('pointerdown', first[0], first[1]))
  for (const [x, y] of rest) await act(async () => pointer('pointermove', x, y))
  const [x, y] = points.at(-1)!
  await act(async () => pointer('pointerup', x, y))
  await act(async () => { for (const [id, frame] of [...frames]) { frames.delete(id); frame(performance.now()) } })
}

test('Windows Figma pencil starts at 2 px and respects manual changes across themes', async () => {
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: { version: 1, platform: 'win32' } })
  await render([])
  await activate('set-tool-pencil')
  expect(editor.state.pencil.width).toBe(2)
  await act(async () => {
    editor.set({ pencil: { ...editor.state.pencil, width: 7 } })
    editor.applyPencilLayout('figma', true, 2)
  })
  expect(editor.state.pencil.width).toBe(7)
})

test('#6072 Figma pencil click without movement leaves document, selection, and undo history unchanged', async () => {
  const existing = node('rectangle', 40, 40, 80, 60)
  await render([existing])
  await act(async () => editor.select([existing.id]))
  await activate('set-tool-pencil')
  expect(editor.state.tool).toBe('pencil')
  expect(editor.state.pencil.width).toBe(3)
  const before = editor.state.doc, version = editor.state.version
  await clickPoint(300, 300)
  expect(editor.state.doc).toBe(before)
  expect(editor.state.selection).toEqual([existing.id])
  expect(editor.state.version).toBe(version)
  expect(editor.canUndo).toBe(false)
  expect(editor.canRedo).toBe(false)
  expect(editor.interactionActive).toBe(false)
  expect(editor.state.tool).toBe('pencil')
  expect(Object.values(editor.state.doc.nodes).map(item => item.kind)).toEqual(['rectangle'])

  // Sub-threshold jitter is still a click, not a stroke.
  await act(async () => pointer('pointerdown', 320, 320))
  await act(async () => pointer('pointermove', 321, 320))
  await act(async () => pointer('pointerup', 322, 320))
  expect(editor.state.doc).toBe(before)
  expect(editor.state.selection).toEqual([existing.id])
  expect(editor.canUndo).toBe(false)
  expect(editor.canRedo).toBe(false)
})

test('#6072 Figma pencil drags commit independent vector strokes with exact undo and redo', async () => {
  const before = await render([])
  await activate('set-tool-pencil')
  await clickPoint(300, 300)
  expect(editor.state.doc).toBe(before)
  expect(editor.state.selection).toEqual([])
  expect(editor.canUndo).toBe(false)

  await drag([[100, 100], [120, 110], [140, 130], [160, 125]])
  const firstIds = editor.state.doc.pages[0].children
  expect(firstIds).toHaveLength(1)
  const first = editor.state.doc.nodes[firstIds[0]]
  expect(first.kind).toBe('vector')
  expect(first.network!.vertices.length).toBeGreaterThan(1)
  expect(first.network!.edges.length).toBeGreaterThan(0)
  expect(editor.state.selection).toEqual([first.id])
  expect(editor.canUndo).toBe(true)
  const afterFirst = editor.state.doc

  // A click after a stroke cannot append an empty history entry.
  await clickPoint(300, 300)
  expect(editor.state.doc).toBe(afterFirst)
  expect(editor.state.selection).toEqual([first.id])

  await drag([[220, 150], [240, 160], [260, 180], [280, 175]])
  const secondIds = editor.state.doc.pages[0].children
  expect(secondIds).toHaveLength(2)
  expect(secondIds[0]).toBe(first.id)
  expect(secondIds[1]).not.toBe(first.id)
  const second = editor.state.doc.nodes[secondIds[1]]
  expect(second.kind).toBe('vector')
  expect(second.network!.edges.length).toBeGreaterThan(0)
  expect(editor.state.selection).toEqual([second.id])
  expect(editor.state.doc.nodes[first.id]).toEqual(afterFirst.nodes[first.id])
  expect(Object.values(editor.state.doc.nodes).some(item => item.name === 'Pencil dot')).toBe(false)

  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(afterFirst)
  expect(editor.state.doc.pages[0].children).toEqual([first.id])
  expect(editor.state.selection).toEqual([first.id])
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
  expect(editor.canUndo).toBe(false)
  await act(async () => editor.redo())
  await act(async () => editor.redo())
  expect(editor.state.doc.pages[0].children).toHaveLength(2)
})
