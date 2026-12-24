// Mounted Canvas/Layers/Inspector coverage for #6096. The render-device
// boundary is doubled with a WebGPU presentation and move control; no
// real-GPU, Electron-window or pixel-quality claim is made here.
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Inspector } from './Inspector'
import { Layers } from './Layers'
import { PendingEditContext } from './pending-edit-context'
import { Editor } from './engine'
import type { GpuMoveControl } from './kernel/interaction-layers'
import type { SurfaceProps } from './kernel/Surface'
import { allParents, boxPoints, worldMatrix } from './geometry'
import { blank, defaultLayout, node, type DesignDocument } from './model'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'

const surface = vi.hoisted(() => ({
  props: null as SurfaceProps | null,
  presented: false,
}))
vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: SurfaceProps) {
      surface.props = props
      if (props.interaction) {
        const control: GpuMoveControl = {
          apply: (document, patches) => {
            const id = Object.keys(patches)[0]
            const before = document.nodes[id]?.transform, after = patches[id]?.transform
            if (!before || !after) return null
            return { x: after[4] - before[4], y: after[5] - before[5] }
          },
          end: () => {},
          isActive: () => true,
          covers: () => true,
          feedbackPending: () => false,
          inputSequence: () => 1,
        }
        props.interaction.control.current = control
      }
      useLayoutEffect(() => {
        if (surface.presented) return
        surface.presented = true
        props.onPresentation?.({
          ...props,
          epoch: props.presentationEpoch ?? 0,
          pixelRatio: 1,
          managed: false,
          computeBackend: 'webgpu',
          preview: false,
          gpuOverlay: false,
        })
      }, [props])
      return <div data-testid="surface-boundary" />
    },
  }
})

let dom: any, root: Root, mount: HTMLDivElement, editor: Editor, errors: unknown[][]
let frames: Map<number, FrameRequestCallback>

beforeEach(() => {
  surface.props = null
  surface.presented = false
  ;({ dom, frames } = installCanvasGestureDom())
  errors = []
  const error = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); error(...args) })
  localStorage.clear()
  shortcutPreference.set('figma-like')
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  editor = new Editor(blank())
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
function pointer(type: string, x: number, y: number, options: MouseEventInit = {}, target: Element = host(), pointerId = 7) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options })
  Object.defineProperties(event, { pointerId: { value: pointerId }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event)
  return event
}
async function flushFrames() {
  await act(async () => {
    const batch = [...frames.values()]
    frames.clear()
    for (const fn of batch) fn(performance.now())
    for (let i = 0; i < 4; i++) await Promise.resolve()
  })
}
async function renderCanvas(doc: DesignDocument, select: string[] = []) {
  editor.load(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  if (select.length) editor.select(select)
  await act(async () => {
    root.render(<Canvas editor={editor} />)
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  host().focus()
  return editor.state.doc
}
function outlineBounds() {
  const points = (mount.querySelector('[data-testid="canvas-selection-outline"]')?.getAttribute('points') ?? '')
    .trim().split(/\s+/).filter(Boolean).map(pair => pair.split(',').map(Number))
  const xs = points.map(point => point[0]), ys = points.map(point => point[1])
  return { x: Math.min(...xs), y: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) }
}
function indicator() {
  return mount.querySelector<SVGLineElement>('[data-testid*="insert"][data-testid*="drop"]')
}

function dropFixture(frameX = 400, frameY = 100) {
  const doc = blank('Figma auto layout drop 6096')
  doc.schemaVersion = 4
  const frame = node('frame', frameX, frameY, 240, 100)
  frame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 10, padding: [10, 10, 10, 10] }
  const a = node('rectangle', 0, 0, 50, 40), b = node('rectangle', 0, 0, 50, 40)
  const free = node('rectangle', 100, 100, 60, 40)
  frame.children = [a.id, b.id]
  doc.nodes = Object.fromEntries([frame, a, b, free].map(item => [item.id, item]))
  doc.pages[0].children = [frame.id, free.id]
  return { doc, frame, a, b, free }
}

test('external drag into horizontal auto layout shows a vertical blue insertion line and release lands on it', async () => {
  const { doc, frame, a, b, free } = dropFixture()
  await renderCanvas(doc, [free.id])
  await act(async () => pointer('pointerdown', 130, 120))
  await act(async () => { pointer('pointermove', 140, 120); await flushFrames() })
  await act(async () => { pointer('pointermove', 465, 140); await flushFrames() })
  expect(allParents(editor.state.doc).get(free.id)).toBe(frame.id)
  const line = indicator()
  expect(line).not.toBeNull()
  expect(line?.tagName.toLowerCase()).toBe('line')
  expect(line?.getAttribute('stroke')).toBe('#0c8ce9')
  expect(line?.getAttribute('data-flow-mode')).toBe('horizontal')
  expect(line?.getAttribute('data-orientation')).toBe('vertical')
  expect(line?.getAttribute('data-insertion-index')).toBe('1')
  const x1 = Number(line?.getAttribute('x1')), x2 = Number(line?.getAttribute('x2'))
  expect(x1).toBeCloseTo(465, 6)
  expect(x2).toBeCloseTo(465, 6)
  expect(Number(line?.getAttribute('y2'))).toBeGreaterThan(Number(line?.getAttribute('y1')))
  await act(async () => { pointer('pointerup', 465, 140); await flushFrames() })
  const committed = editor.state.doc
  expect(committed.nodes[frame.id].children).toEqual([a.id, free.id, b.id])
  expect(committed.nodes[free.id].sizing?.absolute).not.toBe(true)
  expect(committed.nodes[frame.id].transform[4] + committed.nodes[free.id].transform[4] - 5).toBeCloseTo(x1, 6)
})

test('WebGPU cross-container drag keeps outline and size pill on the live reparented layer', async () => {
  const { doc, frame, free } = dropFixture()
  await renderCanvas(doc, [free.id])
  const presentedAtStart = editor.state.doc
  expect(surface.props?.presentationEpoch).toBe(editor.sessionGeneration)
  expect(surface.props?.overlay?.document).toBe(presentedAtStart)
  await act(async () => pointer('pointerdown', 130, 120))
  await act(async () => { pointer('pointermove', 140, 120); await flushFrames() })
  await act(async () => { pointer('pointermove', 465, 140); await flushFrames() })
  expect(allParents(editor.state.doc).get(free.id)).toBe(frame.id)
  const matrix = worldMatrix(editor.state.doc, free.id)
  const node = editor.state.doc.nodes[free.id]
  const bounds = boxPoints({ x: 0, y: 0, width: node.width, height: node.height })
    .map(point => ({ x: matrix[0] * point.x + matrix[2] * point.y + matrix[4], y: matrix[1] * point.x + matrix[3] * point.y + matrix[5] }))
  const live = {
    minX: Math.min(...bounds.map(point => point.x)), maxX: Math.max(...bounds.map(point => point.x)),
    minY: Math.min(...bounds.map(point => point.y)), maxY: Math.max(...bounds.map(point => point.y)),
  }
  expect(live.minX).toBeGreaterThan(400)
  const outline = outlineBounds()
  expect(outline.x).toBeCloseTo(live.minX, 4)
  expect(outline.maxX).toBeCloseTo(live.maxX, 4)
  expect(outline.y).toBeCloseTo(live.minY, 4)
  expect(outline.maxY).toBeCloseTo(live.maxY, 4)
  const pill = mount.querySelector('[data-testid="canvas-selection-size"]')
  expect(pill?.textContent).toBe('60 × 40')
  const pillRect = pill?.querySelector('rect')
  const pillCenter = Number(pillRect?.getAttribute('x')) + Number(pillRect?.getAttribute('width')) / 2
  expect(Math.abs(pillCenter - (live.minX + live.maxX) / 2)).toBeLessThan(40)
  expect(mount.querySelector<SVGElement>('[data-testid="canvas-selection-outline"]')?.style.transform).toBe('')
  await act(async () => { pointer('pointerup', 465, 140); await flushFrames() })
  expect(allParents(editor.state.doc).get(free.id)).toBe(frame.id)
})

test('internal auto-layout reorder shows the insertion line and commits the indicated slot', async () => {
  const doc = blank('Internal reorder 6096')
  doc.schemaVersion = 4
  const frame = node('frame', 0, 0, 260, 80)
  frame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 10, padding: [16, 16, 16, 16] }
  const a = node('rectangle', 0, 0, 60, 40), b = node('rectangle', 0, 0, 60, 40), c = node('rectangle', 0, 0, 60, 40)
  frame.children = [a.id, b.id, c.id]
  doc.nodes = Object.fromEntries([frame, a, b, c].map(item => [item.id, item]))
  doc.pages[0].children = [frame.id]
  const initial = await renderCanvas(doc, [b.id])
  expect(initial.nodes[frame.id].children).toEqual([a.id, b.id, c.id])
  const bBox = initial.nodes[b.id]
  await act(async () => pointer('pointerdown', bBox.transform[4] + 30, bBox.transform[5] + 20))
  await act(async () => { pointer('pointermove', 20, 36); await flushFrames() })
  expect(editor.state.doc.nodes[frame.id].children).toEqual([b.id, a.id, c.id])
  const line = indicator()
  expect(line).not.toBeNull()
  expect(line?.getAttribute('data-orientation')).toBe('vertical')
  expect(line?.getAttribute('data-insertion-index')).toBe('0')
  const x1 = Number(line?.getAttribute('x1'))
  const moved = editor.state.doc.nodes[b.id]
  expect(x1).toBeCloseTo(moved.transform[4] - 5, 6)
  await act(async () => { pointer('pointerup', 20, 36); await flushFrames() })
  expect(editor.state.doc.nodes[frame.id].children).toEqual([b.id, a.id, c.id])
})

test('mounted Layers and Inspector stay on the live layout preview slot and position', async () => {
  const doc = blank('Live layout panels 6096')
  doc.schemaVersion = 4
  const frame = node('frame', 0, 0, 260, 80)
  frame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 10, padding: [16, 16, 16, 16] }
  const a = node('rectangle', 0, 0, 60, 40), b = node('rectangle', 0, 0, 60, 40), c = node('rectangle', 0, 0, 60, 40)
  a.name = 'A'; b.name = 'B'; c.name = 'C'; frame.name = 'AL'
  frame.children = [a.id, b.id, c.id]
  doc.nodes = Object.fromEntries([frame, a, b, c].map(item => [item.id, item]))
  doc.pages[0].children = [frame.id]
  editor.load(doc)
  editor.setLayerExpanded(frame.id, true, 'figma')
  editor.select([b.id])
  await act(async () => {
    root.render(<PendingEditContext.Provider value={editor}>
      <Layers editor={editor} showPages={false} />
      <Inspector editor={editor} />
    </PendingEditContext.Provider>)
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  const rowTop = (id: string) => {
    const row = mount.querySelector<HTMLElement>(`[data-testid="layer-${id}"]`)
    const transform = row?.style.transform ?? ''
    const match = transform.match(/translate3d\(0,\s*([-\d.]+)px/)
    return match ? Number(match[1]) : NaN
  }
  const xInput = () => mount.querySelector<HTMLInputElement>('input[aria-label="X"]')
  const beforeB = rowTop(b.id), beforeA = rowTop(a.id)
  expect(Number.isFinite(beforeB) && Number.isFinite(beforeA)).toBe(true)
  expect(beforeB).toBeGreaterThan(beforeA)
  expect(parseFloat(xInput()?.value ?? '')).toBeCloseTo(editor.state.doc.nodes[b.id].transform[4], 4)
  await act(async () => {
    editor.begin('Move')
    expect(editor.previewLayoutOrder(b.id, { x: 20, y: 24 })).toBe(true)
  })
  expect(editor.state.doc.nodes[frame.id].children).toEqual([b.id, a.id, c.id])
  expect(editor.panelSnapshot().doc).toBe(editor.state.doc)
  expect(rowTop(b.id)).toBeLessThan(rowTop(a.id))
  expect(mount.querySelector(`[data-testid="layer-${b.id}"]`)?.classList.contains('selected')).toBe(true)
  expect(parseFloat(xInput()?.value ?? '')).toBeCloseTo(editor.state.doc.nodes[b.id].transform[4], 4)
  expect(parseFloat(xInput()?.value ?? '')).not.toBeCloseTo(beforeB, 4)
  await act(async () => editor.cancel())
  expect(editor.state.doc.nodes[frame.id].children).toEqual([a.id, b.id, c.id])
})
