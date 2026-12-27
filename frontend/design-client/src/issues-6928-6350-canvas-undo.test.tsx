// Regression suite for #6928 and #6350 on mounted Canvas:
// - #6928: in Figma vector edit mode over a background frame, dragging off a
//   handle runs vector marquee instead of moving/reparenting the vector into
//   the background frame, and inserting a vertex + immediate undo removes it
//   atomically while keeping parent and transform untouched.
// - #6350: Sketch vector 2 in the exact -1.18deg flipped transform resizes
//   height 10 -> 12.8125 and restores exact height/vertices/transform in one undo.
import { readFileSync } from 'node:fs'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { parseDocumentJson } from './document-compact-json'
import { Editor, type EditorEditEvent } from './engine'
import { allParents, apply, scene, worldMatrix } from './geometry'
import { cpuLeafTranslationPlan } from './gesture-follow'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, stroke, validateDocument, type DesignDocument, type Network } from './model'
import { shortcutPreference } from './shortcut-preference'
import { import_sketch_json } from './generated/design-kernel/design_kernel'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({ ...props, epoch: props.presentationEpoch ?? 0, pixelRatio: 1, managed: false })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="software-reference-boundary" />
    },
  }
})

function triangleNetwork(): Network {
  return {
    fillRule: 'evenodd',
    curveModes: { v0: 'straight', v1: 'straight', v2: 'straight' },
    vertices: [
      { id: 'v0', x: 100, y: 0 },
      { id: 'v1', x: 200, y: 180 },
      { id: 'v2', x: 0, y: 180 },
    ],
    edges: [
      { id: 'e0', from: 'v0', to: 'v1' },
      { id: 'e1', from: 'v1', to: 'v2' },
      { id: 'e2', from: 'v2', to: 'v0' },
    ],
  }
}

test('#6928 Figma vector edit over background frame never reparents on canvas drag and undoes vertex insert cleanly in one step', async () => {
  const { dom, frames } = installCanvasGestureDom()
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux x86_64' })
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN', reducedMotion: true })
  shortcutPreference.reset()
  shortcutPreference.set('figma-like')

  const doc = blank('6928-vector-over-frame')
  const bgFrame = node('frame', -416, 356.68, 1920, 1080)
  bgFrame.name = '117'
  bgFrame.fills = [paint('#0b1633', 'solid')]
  const bgRect = node('rectangle', 0, 0, 1920, 1080)
  bgRect.name = '矩形 23'
  bgRect.fills = [paint('#102044', 'solid')]
  bgFrame.children = [bgRect.id]

  const tri = node('vector', 573, 522.125, 200, 180)
  tri.name = '多边形 2'
  tri.fills = [paint('#3b82f6', 'solid')]
  tri.strokes = [stroke('#ffffff', 2)]
  tri.network = triangleNetwork()

  doc.nodes = { [bgFrame.id]: bgFrame, [bgRect.id]: bgRect, [tri.id]: tri }
  doc.pages[0].children = [bgFrame.id, tri.id]

  const editor = new Editor(doc)
  const mount = document.createElement('div')
  document.body.append(mount)
  const root = createRoot(mount)
  const events: EditorEditEvent[] = []
  const dispose = editor.subscribeEdits(ev => events.push(ev))

  try {
    const startTransform = [...editor.authoredDocument.nodes[tri.id].transform]
    editor.set({ view: { zoom: 1, x: -300, y: -300 }, snap: false, snapPixels: false, pixelGrid: false })
    editor.select([tri.id])
    editor.set({ tool: 'vector' })

    await act(async () => {
      root.render(<Canvas editor={editor} />)
      for (let i = 0; i < 6; i++) await Promise.resolve()
    })

    const host = mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
    const flush = async () => {
      await act(async () => {
        const batch = [...frames.values()]
        frames.clear()
        for (const fn of batch) fn(performance.now())
        for (let i = 0; i < 4; i++) await Promise.resolve()
      })
    }
    const pointer = (type: string, x: number, y: number, target: Element = host) => {
      const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === 'pointerup' ? 0 : 1 })
      Object.defineProperties(ev, { pointerId: { value: 11 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
      target.dispatchEvent(ev)
    }

    // 1. Drag across the triangle interior / over Frame 117's opaque fill in vector edit mode.
    // Must start vectorMarquee instead of moving or reparenting tri into bgFrame.
    const view = editor.state.view
    const interior = { x: (573 + 100) * view.zoom + view.x, y: (522.125 + 110) * view.zoom + view.y }
    await act(async () => pointer('pointerdown', interior.x, interior.y))
    await act(async () => pointer('pointermove', interior.x + 80, interior.y + 40))
    await flush()
    await act(async () => pointer('pointerup', interior.x + 80, interior.y + 40))
    await flush()

    expect(editor.state.tool).toBe('vector')
    expect(allParents(editor.authoredDocument).get(tri.id)).toBe(doc.pages[0].id)
    expect(editor.authoredDocument.nodes[tri.id].transform).toEqual(startTransform)
    expect(editor.canUndo).toBe(false)

    // 2. Insert a vertex on an edge in vector edit mode, then undo immediately.
    const edgeHit = mount.querySelector<SVGPathElement>(`[data-testid="vector-edge-hit"][data-node-id="${tri.id}"]`)
    expect(edgeHit).not.toBeNull()
    const edgeMid = { x: (573 + 150) * view.zoom + view.x, y: (522.125 + 90) * view.zoom + view.y }
    await act(async () => pointer('pointerdown', edgeMid.x, edgeMid.y, edgeHit!))
    await act(async () => pointer('pointerup', edgeMid.x, edgeMid.y))
    await flush()

    expect(editor.interactionActive).toBe(false)
    expect(editor.canUndo).toBe(true)
    expect(editor.authoredDocument.nodes[tri.id].network?.vertices).toHaveLength(4)
    expect(allParents(editor.authoredDocument).get(tri.id)).toBe(doc.pages[0].id)
    expect(editor.authoredDocument.nodes[tri.id].transform).toEqual(startTransform)

    await act(async () => { editor.undo() })
    await flush()

    expect(editor.authoredDocument.nodes[tri.id].network?.vertices).toHaveLength(3)
    expect(allParents(editor.authoredDocument).get(tri.id)).toBe(doc.pages[0].id)
    expect(editor.authoredDocument.nodes[tri.id].transform).toEqual(startTransform)
    expect(events.map(ev => ev.kind)).toEqual(['edit', 'undo'])
    expect(editor.canUndo).toBe(false)
  } finally {
    dispose()
    await act(async () => root.unmount())
    editor.dispose()
    interfacePreference.reset()
    shortcutPreference.reset()
    dom.window.close()
    vi.restoreAllMocks()
  }
})

test('#6350 Sketch vector 2 in -1.18deg flipped transform resizes 10 -> 12.8125 and restores atomically on single undo', async () => {
  const { dom, frames } = installCanvasGestureDom()
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux x86_64' })
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN', reducedMotion: true })
  shortcutPreference.reset()

  const doc: DesignDocument = blank('6350-flipped-vector')
  const vec = node('vector', 0, 0, 10, 10)
  vec.name = '矢量 2'
  // Exact -1.18deg flipped transform recorded in #6350.
  vec.transform = [
    0.9997886482932072,
    -0.020558665911036684,
    -0.020558665911036684,
    -0.9997886482932072,
    13.799336659110395,
    127.99794751808821,
  ]
  vec.fills = []
  vec.strokes = [stroke('#38bdf8', 2)]
  vec.network = {
    fillRule: 'evenodd',
    curveModes: { v0: 'straight', v1: 'straight', v2: 'straight' },
    vertices: [
      { id: 'v0', x: 10, y: 0 },
      { id: 'v1', x: 0, y: 0 },
      { id: 'v2', x: 0, y: 10 },
    ],
    edges: [
      { id: 'e0', from: 'v0', to: 'v1' },
      { id: 'e1', from: 'v1', to: 'v2' },
    ],
  }
  doc.nodes = { [vec.id]: vec }
  doc.pages[0].children = [vec.id]

  const editor = new Editor(doc)
  const mount = document.createElement('div')
  document.body.append(mount)
  const root = createRoot(mount)
  const events: EditorEditEvent[] = []
  const dispose = editor.subscribeEdits(ev => events.push(ev))

  try {
    const beforeTransform = [...editor.authoredDocument.nodes[vec.id].transform]
    const beforeVertices = structuredClone(editor.authoredDocument.nodes[vec.id].network!.vertices)
    const zoom = 17.58
    const mid = apply(worldMatrix(editor.authoredDocument, vec.id), { x: 5, y: 5 })
    editor.set({
      view: { zoom, x: 500 - mid.x * zoom, y: 400 - mid.y * zoom },
      pixelGrid: false,
      snap: false,
      snapPixels: false,
    })
    editor.select([vec.id])

    await act(async () => {
      root.render(<Canvas editor={editor} />)
      for (let i = 0; i < 6; i++) await Promise.resolve()
    })

    const host = mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
    const flush = async () => {
      await act(async () => {
        const batch = [...frames.values()]
        frames.clear()
        for (const fn of batch) fn(performance.now())
        for (let i = 0; i < 4; i++) await Promise.resolve()
      })
    }
    const pointer = (type: string, x: number, y: number, target: Element = host) => {
      const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === 'pointerup' ? 0 : 1 })
      Object.defineProperties(ev, { pointerId: { value: 12 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
      target.dispatchEvent(ev)
    }

    const edge = mount.querySelector<SVGLineElement>('[data-testid="resize-edge-2"]')
    expect(edge).not.toBeNull()
    const edgeCenter = {
      x: (Number(edge!.getAttribute('x1')) + Number(edge!.getAttribute('x2'))) / 2,
      y: (Number(edge!.getAttribute('y1')) + Number(edge!.getAttribute('y2'))) / 2,
    }
    const view = editor.state.view
    const center = { x: mid.x * view.zoom + view.x, y: mid.y * view.zoom + view.y }
    const end = {
      x: edgeCenter.x + (edgeCenter.x - center.x) * (2.8125 / 5),
      y: edgeCenter.y + (edgeCenter.y - center.y) * (2.8125 / 5),
    }

    await act(async () => pointer('pointerdown', edgeCenter.x, edgeCenter.y, edge!))
    await act(async () => pointer('pointermove', end.x, end.y))
    await flush()
    await act(async () => pointer('pointerup', end.x, end.y))
    await flush()

    const resized = editor.authoredDocument.nodes[vec.id]
    expect(resized.height).toBeCloseTo(12.8125, 4)
    expect(resized.width).toBeCloseTo(10, 4)
    expect(events.filter(ev => ev.kind === 'edit')).toHaveLength(1)

    await act(async () => { editor.undo() })
    await flush()

    const undone = editor.authoredDocument.nodes[vec.id]
    expect(undone.height).toBeCloseTo(10, 6)
    expect(undone.transform).toEqual(beforeTransform)
    expect(undone.network?.vertices).toEqual(beforeVertices)
    expect(events.map(ev => ev.kind)).toEqual(['edit', 'undo'])
    expect(editor.canUndo).toBe(false)
  } finally {
    dispose()
    await act(async () => root.unmount())
    editor.dispose()
    interfacePreference.reset()
    shortcutPreference.reset()
    dom.window.close()
    vi.restoreAllMocks()
  }
})

test('#7091 real 117.sketch open L-stroke 矩形 4 behind-sibling check disables CPU rectangular bitmap lift', () => {
  const raw = readFileSync(new URL('../../../testing/fixtures/user-regression-20261109/117.sketch', import.meta.url))
  if (raw.subarray(0, 40).toString().startsWith('version https://git-lfs')) return
  const doc = validateDocument(parseDocumentJson(import_sketch_json(raw)).document as DesignDocument)
  const rect4Id = 'DF2123FA-F0A2-42F7-9870-9A0B36ADB664'
  expect(doc.nodes[rect4Id]).toBeDefined()
  const entries = scene(doc, doc.pages[0].id)
  expect(cpuLeafTranslationPlan(doc, doc.pages[0].id, rect4Id, entries)).toBeNull()
})
