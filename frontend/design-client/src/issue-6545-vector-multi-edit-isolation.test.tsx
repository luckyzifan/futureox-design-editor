// Mounted Canvas + real Editor/WASM regressions for #6545.
// Only the render-device boundary is doubled; no Electron, GPU or pixel claim.
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { alignmentAvailability, alignSelection } from './alignment-availability'
import { Editor } from './engine'
import { apply, worldMatrix } from './geometry'
import { interfacePreference } from './interface-preference'
import { blank, node, stroke, type DesignDocument, type Network } from './model'
import { shortcutPreference } from './shortcut-preference'
import {
  applySketchAnchorMode,
  enterVectorEditForSelection,
  selectAllVectorAnchorIds,
  vectorMarqueeSelection,
  vectorVertexKey,
} from './vector-multi-edit'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({ ...props, epoch: props.presentationEpoch ?? 0, pixelRatio: 1, managed: false, computeBackend: 'cpu', preview: false })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="surface-boundary" />
    },
  }
})

let dom: ReturnType<typeof installCanvasGestureDom>['dom']
let frames: Map<number, FrameRequestCallback>
let root: Root
let mount: HTMLDivElement
let editor: Editor

beforeEach(() => {
  const installed = installCanvasGestureDom()
  dom = installed.dom
  frames = installed.frames
  localStorage.clear()
  interfacePreference.reset()
  shortcutPreference.reset()
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor?.dispose()
  interfacePreference.reset()
  shortcutPreference.reset()
  document.body.replaceChildren()
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const host = () => {
  const element = mount.querySelector<HTMLElement>('[data-testid="canvas"]')
  if (!element) throw new Error('canvas missing')
  return element
}

function pointer(type: string, x: number, y: number, options: MouseEventInit = {}, target: Element = host()) {
  const event = new dom.window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options })
  Object.defineProperties(event, { pointerId: { value: 7 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event)
  return event
}

function key(value: string, options: KeyboardEventInit = {}, target: EventTarget = host()) {
  const event = new dom.window.KeyboardEvent('keydown', {
    key: value,
    code: value.length === 1 ? `Key${value.toUpperCase()}` : value,
    bubbles: true,
    cancelable: true,
    ...options,
  })
  target.dispatchEvent(event)
  return event
}

async function flushFrames() {
  await act(async () => {
    for (let pass = 0; pass < 4 && frames.size > 0; pass++) {
      const batch = [...frames.values()]
      frames.clear()
      for (const callback of batch) callback(performance.now())
      for (let i = 0; i < 6; i++) await Promise.resolve()
    }
  })
}

function triangleNetwork(closed = false): Network {
  return {
    fillRule: 'nonzero',
    vertices: [
      { id: 'v0', x: 0, y: 0 },
      { id: 'v1', x: 80, y: 0 },
      { id: 'v2', x: 80, y: 80 },
    ],
    edges: [
      { id: 'e0', from: 'v0', to: 'v1', c1: { x: 25, y: -15 } },
      { id: 'e1', from: 'v1', to: 'v2' },
      ...(closed ? [{ id: 'e2', from: 'v2', to: 'v0' }] : []),
    ],
  }
}

function createDuplicatedVectorEditor(uiMode: 'figma' | 'sketch', closed = false) {
  interfacePreference.set({ uiMode, locale: 'zh-CN' })
  shortcutPreference.set(uiMode === 'figma' ? 'figma-like' : 'sketch-like')
  const doc: DesignDocument = blank('dup vectors 6545')
  doc.schemaVersion = 28
  const v1 = node('vector', 0, 0, 80, 80)
  v1.fills = []
  v1.strokes = [stroke('#111827', 2)]
  v1.network = triangleNetwork(closed)
  doc.nodes[v1.id] = v1
  doc.pages[0].children = [v1.id]

  editor = new Editor(blank('dup vectors 6545'))
  editor.load(doc)
  editor.set({ view: { x: 100, y: 100, zoom: 1 }, snap: false, snapPixels: false })
  editor.select([v1.id])
  editor.duplicate()
  const v2Id = editor.state.selection[0]
  expect(v2Id).toBeDefined()
  expect(v2Id).not.toBe(v1.id)
  editor.update([v2Id], draft => { draft.transform = [1, 0, 0, 1, 300, 0] })
  // Duplicated vectors share identical vertex IDs (`v0`, `v1`, `v2`).
  expect(editor.state.doc.nodes[v1.id].network?.vertices.map(v => v.id)).toEqual(['v0', 'v1', 'v2'])
  expect(editor.state.doc.nodes[v2Id].network?.vertices.map(v => v.id)).toEqual(['v0', 'v1', 'v2'])
  return { v1Id: v1.id, v2Id }
}

async function mountCanvas() {
  await act(async () => {
    root.render(<Canvas editor={editor} />)
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  await flushFrames()
  host().focus()
}

test('#6545 Shift marquee, select-all, highlight, and Sketch curve mode stay strictly isolated per (nodeId, vertexId)', async () => {
  const { v1Id, v2Id } = createDuplicatedVectorEditor('sketch', false)
  editor.select([v1Id, v2Id])
  expect(enterVectorEditForSelection(editor)).toBe(true)

  const doc = editor.state.doc
  const hit1 = vectorMarqueeSelection(doc, [v1Id, v2Id], { x: -10, y: -10, width: 20, height: 20 }, {
    sketch: true, toggle: false, origin: [],
  })
  expect(hit1).toEqual([vectorVertexKey(v1Id, 'v0')])

  // Shift-marqueeing v2's identical vertex ID `v0` must ADD (v2, v0), never invert-cancel (v1, v0).
  const hit2 = vectorMarqueeSelection(doc, [v1Id, v2Id], { x: 290, y: -10, width: 20, height: 20 }, {
    sketch: true, toggle: true, origin: hit1,
  })
  expect(hit2).toEqual([vectorVertexKey(v1Id, 'v0'), vectorVertexKey(v2Id, 'v0')])

  // Shift-marqueeing v1's `v0` again removes only (v1, v0) and keeps (v2, v0).
  const hit3 = vectorMarqueeSelection(doc, [v1Id, v2Id], { x: -10, y: -10, width: 20, height: 20 }, {
    sketch: true, toggle: true, origin: hit2,
  })
  expect(hit3).toEqual([vectorVertexKey(v2Id, 'v0')])

  // Select-all returns all 6 distinct layer-scoped anchors across both copies.
  expect(selectAllVectorAnchorIds(doc, [v1Id, v2Id], true)).toEqual([
    vectorVertexKey(v1Id, 'v0'), vectorVertexKey(v1Id, 'v1'), vectorVertexKey(v1Id, 'v2'),
    vectorVertexKey(v2Id, 'v0'), vectorVertexKey(v2Id, 'v1'), vectorVertexKey(v2Id, 'v2'),
  ])

  // Mount Canvas and verify selection highlight + Bézier handles stay isolated to v1:v0.
  await mountCanvas()
  await act(async () => editor.set({ editingVertex: hit1[0], editingVertices: hit1 }))

  const anchor = (nodeId: string, vertexId: string) =>
    mount.querySelector<SVGRectElement>(`[data-testid="vector-anchor"][data-node-id="${nodeId}"][data-vertex-id="${vertexId}"]`)
  expect(anchor(v1Id, 'v0')?.getAttribute('fill')).not.toBe('white')
  expect(anchor(v2Id, 'v0')?.getAttribute('fill')).toBe('white')
  const controls = [...mount.querySelectorAll<SVGCircleElement>('[data-testid="vector-control"]')]
  expect(controls.map(el => el.getAttribute('data-node-id'))).toEqual([v1Id])

  // Hovering v1:v0 must not highlight v2:v0.
  await act(async () => {
    const v1Anchor = anchor(v1Id, 'v0')
    if (v1Anchor) pointer('pointerover', 100, 100, {}, v1Anchor)
  })
  expect(anchor(v2Id, 'v0')?.getAttribute('data-hovered')).toBeNull()

  // Changing curve mode for hit1 must mutate ONLY v1, leaving sibling v2 untouched.
  const v2Before = structuredClone(editor.state.doc.nodes[v2Id].network)
  applySketchAnchorMode(editor, hit1, 'mirrored', undefined, false)
  expect(editor.state.doc.nodes[v1Id].network?.curveModes).toEqual({ v0: 'mirrored' })
  expect(editor.state.doc.nodes[v2Id].network).toEqual(v2Before)
})

test('#6545 nudging, dragging, and aligning duplicated vectors only touch targeted (nodeId, vertexId) pairs', async () => {
  const { v1Id, v2Id } = createDuplicatedVectorEditor('figma', true)
  editor.select([v1Id, v2Id])
  enterVectorEditForSelection(editor)
  await mountCanvas()

  // Click v1's v0, then nudge right: only v1's v0 moves.
  const v1Anchor0 = mount.querySelector<SVGRectElement>(`[data-testid="vector-anchor"][data-node-id="${v1Id}"][data-vertex-id="v0"]`)
  const v2Anchor1 = mount.querySelector<SVGRectElement>(`[data-testid="vector-anchor"][data-node-id="${v2Id}"][data-vertex-id="v1"]`)
  expect(v1Anchor0).not.toBeNull()
  expect(v2Anchor1).not.toBeNull()
  if (!v1Anchor0 || !v2Anchor1) return

  await act(async () => pointer('pointerdown', 100, 100, {}, v1Anchor0))
  await act(async () => pointer('pointerup', 100, 100))
  expect(editor.state.editingVertices).toEqual([vectorVertexKey(v1Id, 'v0')])

  const worldVertex = (nodeId: string, vertexId: string) => {
    const target = editor.state.doc.nodes[nodeId]
    const vertex = target?.network?.vertices.find(v => v.id === vertexId)
    if (!target || !vertex) return undefined
    return apply(worldMatrix(editor.state.doc, nodeId), vertex)
  }

  await act(async () => key('ArrowRight'))
  expect(worldVertex(v1Id, 'v0')?.x).toBeCloseTo(1, 6)
  expect(worldVertex(v2Id, 'v0')?.x).toBeCloseTo(300, 6)

  // Shift-click v2's v1 so (v1, v0) and (v2, v1) are selected, then drag v1's v0:
  // v1's v1 must NOT be dragged along just because v2's v1 is selected.
  await act(async () => pointer('pointerdown', 480, 100, { shiftKey: true }, v2Anchor1))
  await act(async () => pointer('pointerup', 480, 100, { shiftKey: true }))
  expect(new Set(editor.state.editingVertices ?? [])).toEqual(new Set([
    vectorVertexKey(v1Id, 'v0'),
    vectorVertexKey(v2Id, 'v1'),
  ]))

  await act(async () => key('ArrowDown'))
  expect(worldVertex(v1Id, 'v0')?.y).toBeCloseTo(1, 6)
  expect(worldVertex(v1Id, 'v1')?.y).toBeCloseTo(0, 6)
  expect(worldVertex(v2Id, 'v0')?.y).toBeCloseTo(0, 6)
  expect(worldVertex(v2Id, 'v1')?.y).toBeCloseTo(1, 6)

  const v1v1BeforeDrag = worldVertex(v1Id, 'v1')
  await act(async () => pointer('pointerdown', 101, 101, {}, v1Anchor0))
  await act(async () => pointer('pointermove', 121, 111))
  await flushFrames()
  await act(async () => pointer('pointerup', 121, 111))
  expect(worldVertex(v1Id, 'v1')?.x).toBeCloseTo(v1v1BeforeDrag!.x, 6)
  expect(worldVertex(v1Id, 'v1')?.y).toBeCloseTo(v1v1BeforeDrag!.y, 6)

  // Alignment on v1's (v0, v2) leaves v2 untouched and keeps editingVertices scoped.
  await act(async () => editor.set({
    editingVertex: vectorVertexKey(v1Id, 'v0'),
    editingVertices: [vectorVertexKey(v1Id, 'v0'), vectorVertexKey(v1Id, 'v2')],
  }))
  expect(alignmentAvailability(editor)).toEqual({ align: true, distribute: false })
  const v2BeforeAlign = structuredClone(editor.state.doc.nodes[v2Id].network)
  alignSelection(editor, 'y', 'start')
  expect(editor.state.doc.nodes[v2Id].network).toEqual(v2BeforeAlign)
  expect(editor.state.editingVertices).toEqual([vectorVertexKey(v1Id, 'v0'), vectorVertexKey(v1Id, 'v2')])
})

test('#6545 multi-layer delete isolates vertices and removes emptied layers instead of leaving 0-vertex ghosts', async () => {
  // Figma mode: partial delete, single-layer full delete, mixed remove+update, and delete-all.
  const { v1Id, v2Id } = createDuplicatedVectorEditor('figma', true)
  editor.select([v1Id, v2Id])
  enterVectorEditForSelection(editor)
  await mountCanvas()

  // 1) Delete only (v1, v0): sibling v2 must retain all 3 vertices.
  await act(async () => editor.set({
    editingVertex: vectorVertexKey(v1Id, 'v0'),
    editingVertices: [vectorVertexKey(v1Id, 'v0')],
  }))
  await act(async () => key('Backspace'))
  expect(editor.state.doc.nodes[v1Id].network?.vertices.map(v => v.id)).toEqual(['v1', 'v2'])
  expect(editor.state.doc.nodes[v2Id].network?.vertices.map(v => v.id)).toEqual(['v0', 'v1', 'v2'])
  await act(async () => editor.undo())
  expect(editor.state.doc.nodes[v1Id].network?.vertices).toHaveLength(3)

  // 2) Delete all vertices of v1 and one vertex of v2: v1 is removed (no ghost), v2 updated atomically.
  await act(async () => editor.set({
    selection: [v1Id, v2Id],
    tool: 'vector',
    editingVertex: vectorVertexKey(v1Id, 'v0'),
    editingVertices: [
      vectorVertexKey(v1Id, 'v0'),
      vectorVertexKey(v1Id, 'v1'),
      vectorVertexKey(v1Id, 'v2'),
      vectorVertexKey(v2Id, 'v0'),
    ],
  }))
  await act(async () => key('Delete'))
  expect(editor.state.doc.nodes[v1Id]).toBeUndefined()
  expect(editor.state.doc.pages[0].children).toEqual([v2Id])
  expect(editor.state.doc.nodes[v2Id].network?.vertices.map(v => v.id)).toEqual(['v1', 'v2'])
  await act(async () => editor.undo())
  expect(editor.state.doc.nodes[v1Id]?.network?.vertices).toHaveLength(3)
  expect(editor.state.doc.nodes[v2Id]?.network?.vertices).toHaveLength(3)

  // 3) Select all vertices across both layers and delete: both layers deleted, zero 0-vertex ghosts.
  await act(async () => {
    editor.select([v1Id, v2Id])
    enterVectorEditForSelection(editor)
    const all = selectAllVectorAnchorIds(editor.state.doc, [v1Id, v2Id], false)
    editor.set({ editingVertex: all[0], editingVertices: all })
  })
  await act(async () => key('Backspace'))
  expect(editor.state.doc.nodes[v1Id]).toBeUndefined()
  expect(editor.state.doc.nodes[v2Id]).toBeUndefined()
  expect(editor.state.doc.pages[0].children).toEqual([])
  expect(editor.state.tool).toBe('select')
  await act(async () => editor.undo())
  expect(editor.state.doc.pages[0].children).toHaveLength(2)

  // 4) Sketch mode: deleting interior anchor of v1 heals ONLY v1; deleting all removes both without ghosts.
  await act(async () => root.unmount())
  editor.dispose()
  root = createRoot(mount)
  const sketchPair = createDuplicatedVectorEditor('sketch', false)
  editor.select([sketchPair.v1Id, sketchPair.v2Id])
  enterVectorEditForSelection(editor)
  await mountCanvas()

  await act(async () => editor.set({
    editingVertex: vectorVertexKey(sketchPair.v1Id, 'v1'),
    editingVertices: [vectorVertexKey(sketchPair.v1Id, 'v1')],
  }))
  await act(async () => key('Backspace'))
  expect(editor.state.doc.nodes[sketchPair.v1Id].network?.vertices.map(v => v.id)).toEqual(['v0', 'v2'])
  expect(editor.state.doc.nodes[sketchPair.v2Id].network?.vertices.map(v => v.id)).toEqual(['v0', 'v1', 'v2'])
  await act(async () => editor.undo())

  await act(async () => {
    editor.select([sketchPair.v1Id, sketchPair.v2Id])
    enterVectorEditForSelection(editor)
    const all = selectAllVectorAnchorIds(editor.state.doc, [sketchPair.v1Id, sketchPair.v2Id], true)
    editor.set({ editingVertex: all[0], editingVertices: all })
  })
  await act(async () => key('Backspace'))
  expect(editor.state.doc.nodes[sketchPair.v1Id]).toBeUndefined()
  expect(editor.state.doc.nodes[sketchPair.v2Id]).toBeUndefined()
  expect(editor.state.doc.pages[0].children).toEqual([])
  expect(editor.state.tool).toBe('select')
})
