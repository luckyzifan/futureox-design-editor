// #3089: a mounted Pencil stroke that returns to its first sample closes its
// geometry but keeps stroke-only paint in both layouts. jsdom input + the debug
// kernel only; this is not a macOS or native Figma/Sketch pixel comparison.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { dispatchEditorCommand } from './editor-commands'
import { freehandNode, type FreehandSample } from './freehand'
import { interfacePreference, type UiMode } from './interface-preference'
import { blank, paint, uid, type DesignNode } from './model'
import { shortcutPreference } from './shortcut-preference'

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
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => {
      props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
    }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

let dom: JSDOM, root: Root, mount: HTMLDivElement, editor: Editor, errors: unknown[][]
beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'FocusEvent', 'localStorage'])
    vi.stubGlobal(name, name === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[name])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {} })
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  errors = []
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args) })
  localStorage.clear()
  interfacePreference.reset()
  editor = new Editor(blank('Pencil closures'))
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false, selection: [] })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  expect(errors).toEqual([])
})

const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
function pointer(type: string, x: number, y: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
  Object.defineProperties(event, { pointerId: { value: 7 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  host().dispatchEvent(event)
}
async function renderLayout(uiMode: UiMode) {
  interfacePreference.set({ uiMode })
  shortcutPreference.set(uiMode === 'figma' ? 'figma-like' : 'sketch-like')
  await act(async () => {
    root.render(<Canvas editor={editor} />)
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  host().focus()
  await act(async () => { await dispatchEditorCommand(editor, 'set-tool-pencil') })
  expect(editor.state.tool).toBe('pencil')
}
/** Draw the given client-space polyline and return the committed selection. */
async function draw(points: ReadonlyArray<readonly [number, number]>, expectedChildren = 1) {
  const [start, ...rest] = points
  await act(async () => pointer('pointerdown', start[0], start[1]))
  for (const [x, y] of rest) await act(async () => pointer('pointermove', x, y))
  await act(async () => pointer('pointerup', rest.at(-1)![0], rest.at(-1)![1]))
  expect(editor.state.doc.pages[0].children).toHaveLength(expectedChildren)
  const id = editor.state.selection[0]
  expect(id, 'the committed stroke must stay selected').toBeDefined()
  return editor.state.doc.nodes[id]
}
const RING: ReadonlyArray<readonly [number, number]> = [
  [200, 120], [250, 135], [270, 175], [265, 220], [235, 260],
  [185, 270], [140, 245], [120, 200], [135, 155], [170, 128], [200, 120],
]
const OPEN: ReadonlyArray<readonly [number, number]> = [
  [120, 360], [170, 340], [220, 365], [270, 345], [320, 370],
]

function closingEdge(node: DesignNode) {
  const network = node.network!
  return network.edges.find(edge => edge.from === network.vertices.at(-1)!.id && edge.to === network.vertices[0].id)
}

for (const uiMode of ['figma', 'sketch'] as const) test(`${uiMode}: a closed Pencil stroke keeps only its stroke and no fill`, async () => {
  await renderLayout(uiMode)
  const closed = await draw(RING)
  expect(closed.kind).toBe('vector')
  // The ring really did enter the closure branch: the chain's last vertex is
  // joined back to the first, so edges and vertices are one-to-one.
  expect(closed.network!.edges).toHaveLength(closed.network!.vertices.length)
  expect(closingEdge(closed)).toBeDefined()
  expect(closed.fills.filter(fill => fill.visible)).toEqual([])
  expect(closed.strokes.filter(stroke => stroke.visible && stroke.width > 0)).toHaveLength(1)

  // An open stroke keeps its existing stroke-only paint and stays open.
  await act(async () => editor.set({ selection: [] }))
  const open = await draw(OPEN, 2)
  expect(open.network!.edges).toHaveLength(open.network!.vertices.length - 1)
  expect(closingEdge(open)).toBeUndefined()
  expect(open.fills.filter(fill => fill.visible)).toEqual([])
  expect(open.strokes.filter(stroke => stroke.visible && stroke.width > 0)).toHaveLength(1)

  // The user can still add a fill afterwards; nothing blocks explicit paint.
  await act(async () => editor.update([open.id], node => { node.fills = [paint('#ff3300')] }, '添加填充'))
  expect(editor.state.doc.nodes[open.id].fills.filter(fill => fill.visible).map(fill => fill.color)).toEqual(['#ff3300'])
  expect(editor.state.doc.nodes[closed.id].fills.filter(fill => fill.visible)).toEqual([])
})

test('freehandNode closes the ring geometry without inventing a fill', () => {
  const samples: FreehandSample[] = RING.map(([x, y]) => ({ x, y, pressure: 0.5 }))
  const node = freehandNode(uid(), samples, { width: 3, color: '#000000', smoothing: 0.8, pressure: false }, 1, 'pencil', 'figma')
  expect(node.network!.edges).toHaveLength(node.network!.vertices.length)
  expect(closingEdge(node)).toBeDefined()
  expect(node.fills).toEqual([])
  const sketch = freehandNode(uid(), samples, { width: 1, color: '#979797', smoothing: 0.8, pressure: false }, 1, 'pencil', 'sketch')
  expect(closingEdge(sketch)).toBeDefined()
  expect(sketch.fills).toEqual([])
})

test('closed Marker, Washi Tape and Brush strokes keep their existing paint', () => {
  const samples: FreehandSample[] = RING.map(([x, y]) => ({ x, y, pressure: 0.5 }))
  const cases = [
    { tool: 'marker' as const, color: '#f6c944', width: 24, uiMode: 'figma' as const },
    { tool: 'washi-tape' as const, color: '#9d8bd9', width: 32, uiMode: 'sketch' as const },
    { tool: 'brush' as const, color: '#7451ca', width: 12, uiMode: 'sketch' as const },
  ]
  for (const { tool, color, width, uiMode } of cases) {
    const node = freehandNode(uid(), samples, { width, color, smoothing: 0.8, pressure: false }, 1, tool, uiMode)
    expect(closingEdge(node), tool).toBeDefined()
    if (tool === 'brush') {
      expect(node.fills).toEqual([])
      expect(node.strokes.map(stroke => stroke.paint.color)).toEqual([color])
      expect(node.strokes[0].width).toBe(width)
    } else expect(node.fills.filter(fill => fill.visible).map(fill => fill.color), tool).toEqual([color])
  }
})
