// @vitest-environment jsdom
// Regression for #5698: a retained CPU presentation at high zoom must not pin
// selection chrome, handles, rotation or inspector readouts to an old frame
// while the live document moves, rotates, and undoes.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import type { DesignDocument } from './model'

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
          ...props, epoch: props.presentationEpoch ?? 0, pixelRatio: 1,
          managed: false, preview: false, computeBackend: 'cpu',
        })
      }, [props])
      return <div className="kernel-presentation" data-presentation-ready="false" data-testid="surface-boundary" />
    },
  }
})

import { Canvas } from './Canvas'
import { Inspector } from './Inspector'
import { PendingEditContext } from './pending-edit-context'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, effect, node, type DesignNode } from './model'
import { shortcutPreference } from './shortcut-preference'

let dom: Awaited<ReturnType<typeof installCanvasGestureDom>>['dom']
let frames: Map<number, FrameRequestCallback>
let root: Root
let mount: HTMLDivElement
let editor: Editor
let errors: unknown[][]

beforeEach(() => {
  surface.props = null
  surface.presented = false
  const installed = installCanvasGestureDom()
  dom = installed.dom
  frames = installed.frames
  errors = []
  const error = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); error(...args) })
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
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

const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')
const outline = () => mount.querySelector<SVGElement>('[data-testid="canvas-selection-outline"]')
const input = (label: string) => mount.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)

function pointer(type: string, x: number, y: number, target: Element) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
  Object.defineProperties(event, { pointerId: { value: 9 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event)
  return event
}

async function flushFrames() {
  await act(async () => {
    for (const [id, fn] of [...frames]) { frames.delete(id); fn(performance.now()) }
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
}

async function presentCachedDocument(document: DesignDocument) {
  const props = surface.props
  if (!props) throw new Error('surface not mounted')
  await act(async () => {
    props.onPresentation?.({
      ...props, document, epoch: props.presentationEpoch ?? 0, pixelRatio: 1,
      managed: false, preview: false, computeBackend: 'cpu',
    })
  })
}

function outlineOrigin() {
  const d = outline()?.getAttribute('d') ?? ''
  const match = d.match(/M(-?[\d.]+)\s+(-?[\d.]+)/)
  if (!match) throw new Error(`missing outline path: ${d}`)
  return { x: Number(match[1]), y: Number(match[2]) }
}

function handlePoint(index: number) {
  const points = mount.querySelector<SVGElement>(`[data-testid="resize-${index}"]`)?.getAttribute('points') ?? ''
  const first = points.trim().split(/\s+/)[0]?.split(',').map(Number) ?? []
  if (first.length !== 2) throw new Error(`missing resize handle ${index}: ${points}`)
  return { x: first[0], y: first[1] }
}

function highZoomFixture() {
  const doc = blank('117')
  doc.schemaVersion = 5
  doc.pages[0].background = '#ffffff'
  const frame = node('frame', -410, 358, 1922, 1080)
  frame.name = '117'
  frame.clip = true
  const group = node('group', 1120, 151.9999389648438, 238.0000610351562, 118.0000610351562)
  group.name = '组合 51'
  const target = node('vector', 0, 0.00006103515625, 10, 10)
  target.name = '矢量 1'
  const unsupported = node('rectangle', 5000, 0, 10, 10)
  unsupported.effects = [effect('glass')]
  group.children = [target.id]
  frame.children = [group.id, unsupported.id]
  doc.nodes = { [frame.id]: frame, [group.id]: group, [target.id]: target, [unsupported.id]: unsupported }
  doc.pages[0].children = [frame.id]
  return { doc, target }
}

test('high-zoom CPU drag, rotation, inspector and undo stay on the live document when presentation is retained', async () => {
  const { doc, target } = highZoomFixture()
  editor.load(doc)
  const zoom = 93.4
  editor.set({
    view: { x: 491 - 710 * zoom, y: 133 - 510 * zoom, zoom },
    pixelGrid: false, snap: false, snapPixels: false,
  })
  editor.select([target.id])
  const initialTransform = [...editor.state.doc.nodes[target.id].transform]
  await act(async () => {
    root.render(
      <PendingEditContext.Provider value={editor}>
        <Canvas editor={editor} />
        <Inspector editor={editor} />
      </PendingEditContext.Provider>,
    )
    for (let i = 0; i < 12; i++) await Promise.resolve()
  })
  await flushFrames()

  expect(outline()?.style.visibility).toBe('')
  expect(mount.querySelector('[data-testid="canvas-edit-preview"]')?.getAttribute('data-active')).toBe('false')
  expect(outlineOrigin().x).toBeCloseTo(491, 1)
  expect(outlineOrigin().y).toBeCloseTo(133, 1)
  const initialHandle = handlePoint(0)
  expect(input('X')?.value).toBe('1120')
  expect(input('Y')?.value).toBe('152')
  expect(input('旋转 °')?.value).toBe('0')

  await act(async () => pointer('pointerdown', 700, 300, host()!))
  await act(async () => pointer('pointermove', 760, 360, host()!))
  await flushFrames()
  const firstMove = editor.state.doc.nodes[target.id].transform
  expect(firstMove[4]).toBeCloseTo(60 / zoom, 6)
  expect(firstMove[5]).toBeCloseTo(initialTransform[5] + 60 / zoom, 6)
  expect(Number(input('X')?.value)).toBeCloseTo(1120 + 60 / zoom, 2)
  expect(Number(input('Y')?.value)).toBeCloseTo(152 + 60 / zoom, 2)
  expect(outline()?.style.visibility).toBe('')
  expect(outlineOrigin().x).toBeCloseTo(551, 1)
  expect(outlineOrigin().y).toBeCloseTo(193, 1)
  expect(handlePoint(0).x).toBeCloseTo(initialHandle.x + 60, 1)
  expect(handlePoint(0).y).toBeCloseTo(initialHandle.y + 60, 1)

  await act(async () => pointer('pointerup', 760, 360, host()!))
  await flushFrames()
  expect(editor.state.doc.nodes[target.id].transform).toEqual(firstMove)
  expect(editor.undoLabel).toBe('移动图层')
  expect(outlineOrigin().x).toBeCloseTo(551, 1)
  expect(outlineOrigin().y).toBeCloseTo(193, 1)

  // A cached frame may reflect the first drag while later gestures continue on
  // the live document; undo must not fall back to that hidden first move.
  await presentCachedDocument(editor.state.doc)

  await act(async () => pointer('pointerdown', 700, 300, host()!))
  await act(async () => pointer('pointermove', 760, 360, host()!))
  await flushFrames()
  const secondMove = editor.state.doc.nodes[target.id].transform
  expect(secondMove[4]).toBeCloseTo(initialTransform[4] + 120 / zoom, 6)
  expect(outlineOrigin().x).toBeCloseTo(611, 1)
  expect(outlineOrigin().y).toBeCloseTo(253, 1)
  expect(Number(input('X')?.value)).toBeCloseTo(1120 + 120 / zoom, 2)
  await act(async () => pointer('pointerup', 760, 360, host()!))
  await flushFrames()

  const beforeRotateOutline = outline()?.getAttribute('d')
  const handle = mount.querySelector<SVGElement>('[data-testid="rotate-corner-0"]')
  if (!handle) throw new Error('missing rotate handle')
  const ax = Number(handle.getAttribute('data-anchor-x'))
  const ay = Number(handle.getAttribute('data-anchor-y'))
  await act(async () => pointer('pointerdown', ax, ay, handle))
  await act(async () => pointer('pointermove', ax + 50, ay + 50, host()!))
  await flushFrames()
  const rotated = editor.state.doc.nodes[target.id].transform
  expect(rotated[1]).not.toBe(0)
  expect(Number(input('旋转 °')?.value)).not.toBe(0)
  const rotatedOutline = outline()?.getAttribute('d')
  expect(rotatedOutline).not.toBe(beforeRotateOutline)
  await act(async () => pointer('pointerup', ax + 50, ay + 50, host()!))
  await flushFrames()
  expect(editor.undoLabel).toBe('旋转图层')
  expect(outline()?.getAttribute('d')).toBe(rotatedOutline)
  expect(input('旋转 °')?.value).not.toBe('0')

  await act(async () => editor.undo())
  await flushFrames()
  expect(editor.state.doc.nodes[target.id].transform).toEqual(secondMove)
  expect(outlineOrigin().x).toBeCloseTo(611, 1)
  expect(outlineOrigin().y).toBeCloseTo(253, 1)
  expect(input('旋转 °')?.value).toBe('0')
  await act(async () => editor.undo())
  await flushFrames()
  expect(editor.state.doc.nodes[target.id].transform).toEqual(firstMove)
  expect(outlineOrigin().x).toBeCloseTo(551, 1)
  expect(outlineOrigin().y).toBeCloseTo(193, 1)
  await act(async () => editor.undo())
  await flushFrames()
  expect(editor.state.doc.nodes[target.id].transform).toEqual(initialTransform)
  expect(editor.canUndo).toBe(false)
  expect(outlineOrigin().x).toBeCloseTo(491, 1)
  expect(outlineOrigin().y).toBeCloseTo(133, 1)
  expect(handlePoint(0).x).toBeCloseTo(initialHandle.x, 1)
  expect(handlePoint(0).y).toBeCloseTo(initialHandle.y, 1)
  expect(input('X')?.value).toBe('1120')
  expect(input('Y')?.value).toBe('152')
  expect(input('旋转 °')?.value).toBe('0')
}, 120000)
