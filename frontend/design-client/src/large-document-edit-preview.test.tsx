// @vitest-environment jsdom
// Mounted Linux CPU reference-path regressions for #5486, #5488 and #5492 on a
// large (>5000 visible nodes) document: drag release keeps selection chrome,
// rotation previews immediately, and paste/undo never leave the old canvas
// revision visible while the exact CPU frame is pending.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { installCanvasGestureDom } from './canvas-gesture-test-dom'

vi.mock('./kernel/client', async original => {
  const actual = await original<typeof import('./kernel/client')>()
  return {
    ...actual,
    backendPreference: () => 'cpu',
    renderExecutionPolicy: {
      ...actual.renderExecutionPolicy,
      desktopDisplay: false, desktopFullMath: true, cpuOnly: true, hdrCompositing: false,
    },
  }
})

const surface = vi.hoisted(() => ({
  props: null as import('./kernel/Surface').SurfaceProps | null,
  presented: false,
}))

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      surface.props = props
      useLayoutEffect(() => {
        if (surface.presented) return
        surface.presented = true
        props.onPresentation?.({
          ...props,
          epoch: props.presentationEpoch ?? 0,
          pixelRatio: 1,
          managed: false,
          preview: false,
          computeBackend: 'cpu',
        })
      }, [props])
      return <div className="kernel-presentation" data-presentation-ready="true" data-testid="surface-boundary" />
    },
  }
})

import { Canvas } from './Canvas'
import { Editor } from './engine'
import { blank, node, paint, type DesignDocument } from './model'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'

let dom: any
let root: Root
let mount: HTMLDivElement
let editor: Editor
let frames: Map<number, FrameRequestCallback>
let errors: unknown[][]

beforeEach(() => {
  surface.props = null
  surface.presented = false
  ;({ dom, frames } = installCanvasGestureDom())
  errors = []
  const error = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); error(...args) })
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'figma', sketchCanvas: 'light' })
  shortcutPreference.reset()
  editor = new Editor(blank())
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  interfacePreference.reset()
  document.body.replaceChildren()
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  expect(errors).toEqual([])
})

const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
const outline = () => mount.querySelector<SVGElement>('[data-testid="canvas-selection-outline"]')!
const preview = () => mount.querySelector<HTMLElement>('[data-testid="canvas-edit-preview"]')!

function pointer(type: string, x: number, y: number, target: Element = host()) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
  Object.defineProperties(event, { pointerId: { value: 9 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event)
  return event
}

async function flushFrames() {
  await act(async () => {
    for (const [id, fn] of [...frames]) {
      frames.delete(id)
      fn(performance.now())
    }
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
}

async function presentExact() {
  // Canvas coalesces the exact request behind its 80 ms edit-preview paint window.
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 120)) })
  const props = surface.props
  if (!props) throw new Error('surface not mounted')
  await act(async () => {
    props.onPresentation?.({
      ...props,
      epoch: props.presentationEpoch ?? 0,
      pixelRatio: 1,
      managed: false,
      preview: false,
      computeBackend: 'cpu',
    })
  })
}

function largeDocument(): { doc: DesignDocument; iconId: string } {
  const doc = blank('Large CPU document')
  doc.pages[0].background = '#ffffff'
  const icon = node('group', 100, 100, 16, 16)
  icon.name = 'Print icon'
  const path = node('vector', 0, 0, 16, 16)
  const rect = node('rectangle', 2, 2, 12, 12)
  rect.fills = [paint('#111111')]
  icon.children = [path.id, rect.id]
  doc.nodes = { [icon.id]: icon, [path.id]: path, [rect.id]: rect }
  doc.pages[0].children = [icon.id]
  for (let index = 0; index < 5001; index++) {
    const bulk = node('rectangle', 2000 + index, 0, 1, 1)
    doc.nodes[bulk.id] = bulk
    doc.pages[0].children.push(bulk.id)
  }
  return { doc, iconId: icon.id }
}

async function mountDocument(doc: DesignDocument) {
  editor.load(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 4 }, pixelGrid: false, snap: false, snapPixels: false })
  editor.select([doc.pages[0].children[0]])
  await act(async () => {
    root.render(<Canvas editor={editor} />)
    for (let i = 0; i < 12; i++) await Promise.resolve()
  })
  await flushFrames()
  expect(surface.props).not.toBeNull()
}

test('large Figma drag keeps selection chrome, paste previews immediately, and undo removes the copy', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en', sketchCanvas: 'light' })
  const { doc, iconId } = largeDocument()
  await mountDocument(doc)
  expect(outline().style.visibility).toBe('')

  await act(async () => pointer('pointerdown', 108 * 4, 108 * 4))
  await act(async () => pointer('pointermove', 116 * 4, 113 * 4))
  await flushFrames()
  const moved = editor.state.doc.nodes[iconId].transform
  expect(moved.slice(4)).toEqual([108, 105])
  expect(outline().style.visibility).toBe('')
  expect(preview().dataset.active).toBe('true')
  const live = preview().querySelector<SVGGElement>(`[data-edit-node="${iconId}"]`)
  expect(live?.getAttribute('transform')).toBe(`matrix(${moved.join(' ')})`)

  await act(async () => pointer('pointerup', 116 * 4, 113 * 4))
  expect(editor.interactionActive).toBe(false)
  expect(editor.state.selection).toEqual([iconId])
  // Release must not conceal the active selection while the slow exact CPU
  // frame is still pending.
  expect(outline().style.visibility).toBe('')
  expect(preview().dataset.active).toBe('true')
  await presentExact()
  expect(preview().dataset.active).toBe('false')
  expect(outline().style.visibility).toBe('')

  const beforePaste = editor.state.doc
  await act(async () => { editor.copy() })
  await act(async () => { editor.paste() })
  const pastedId = editor.state.selection[0]
  expect(pastedId).not.toBe(iconId)
  expect(editor.state.doc.nodes[pastedId]).toBeTruthy()
  await flushFrames()
  expect(preview().dataset.active).toBe('true')
  expect(preview().querySelector(`[data-edit-node="${pastedId}"]`)).not.toBeNull()

  await act(async () => { editor.undo() })
  await flushFrames()
  expect(editor.state.doc.nodes[pastedId]).toBeUndefined()
  expect(editor.state.doc).toBe(beforePaste)
  expect(preview().querySelector(`[data-edit-node="${pastedId}"]`)).toBeNull()
  expect(outline().style.visibility).toBe('')
})

test('large Sketch rotation previews tilt immediately and undo restores the upright selection', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en', sketchCanvas: 'light' })
  const { doc, iconId } = largeDocument()
  await mountDocument(doc)
  const view = { x: 0, y: 0, zoom: 4 }
  const toScreen = (point: { x: number; y: number }) => ({
    x: point.x * view.zoom + view.x, y: point.y * view.zoom + view.y,
  })
  const initialPoints = outline().getAttribute('points')
  const handle = mount.querySelector<SVGElement>('[data-testid^="rotate-corner-"]')!
  expect(handle).not.toBeNull()
  const start = { x: Number(handle.dataset.anchorX), y: Number(handle.dataset.anchorY) }
  const center = { x: 108, y: 108 }
  const turn = (point: { x: number; y: number }, degrees: number) => {
    const rad = degrees * Math.PI / 180, c = Math.cos(rad), s = Math.sin(rad)
    return {
      x: center.x + (point.x - center.x) * c - (point.y - center.y) * s,
      y: center.y + (point.x - center.x) * s + (point.y - center.y) * c,
    }
  }
  const down = toScreen(start), end = toScreen(turn(start, 20))
  await act(async () => pointer('pointerdown', down.x, down.y, handle))
  await act(async () => pointer('pointermove', end.x, end.y))
  await flushFrames()
  const rotated = editor.state.doc.nodes[iconId].transform
  expect(rotated[1]).not.toBe(0)
  expect(outline().style.visibility).toBe('')
  expect(outline().getAttribute('points')).not.toBe(initialPoints)
  expect(preview().dataset.active).toBe('true')
  expect(preview().querySelector<SVGGElement>(`[data-edit-node="${iconId}"]`)?.getAttribute('transform'))
    .toBe(`matrix(${rotated.join(' ')})`)

  await act(async () => pointer('pointerup', end.x, end.y))
  expect(editor.interactionActive).toBe(false)
  expect(outline().style.visibility).toBe('')
  expect(preview().dataset.active).toBe('true')
  await presentExact()
  expect(preview().dataset.active).toBe('false')

  await act(async () => { editor.undo() })
  await flushFrames()
  expect(editor.state.doc.nodes[iconId].transform.slice(0, 4)).toEqual([1, 0, 0, 1])
  expect(outline().style.visibility).toBe('')
  expect(outline().getAttribute('points')).toBe(initialPoints)
  expect(preview().dataset.active).toBe('true')
  expect(preview().querySelector<SVGGElement>(`[data-edit-node="${iconId}"]`)?.getAttribute('transform'))
    .toBe('matrix(1 0 0 1 100 100)')
})
