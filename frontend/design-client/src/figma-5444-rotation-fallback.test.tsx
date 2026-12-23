// @vitest-environment jsdom
// Focused mounted Canvas regression for #5444: a Figma rotate whose composite
// plan fails closed (stationary sibling overlap) must still show one live DOM
// preview instead of leaving a frozen WebGPU frame with old baked chrome.
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

vi.mock('./kernel/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./kernel/client')>()
  return {
    ...actual,
    renderExecutionPolicy: { ...actual.renderExecutionPolicy, desktopDisplay: true, desktopFullMath: true, hdrCompositing: false },
  }
})

const boundary = vi.hoisted(() => ({
  props: null as import('./kernel/Surface').SurfaceProps | null,
  presented: false,
  covers: false,
}))

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      boundary.props = props
      if (props.interaction) {
        props.interaction.control.current = {
          apply: () => null,
          end: () => {},
          isActive: () => boundary.covers,
          blocksCanvasRefinement: () => false,
          covers: () => boundary.covers,
          feedbackPending: () => false,
          inputSequence: () => 0,
        }
      }
      useLayoutEffect(() => {
        if (boundary.presented) return
        boundary.presented = true
        props.onPresentation?.({
          ...props,
          epoch: props.presentationEpoch!,
          pixelRatio: 1,
          managed: false,
          preview: false,
          computeBackend: 'webgpu',
          gpuOverlay: false,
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
  boundary.props = null
  boundary.presented = false
  boundary.covers = false
  ;({ dom, frames } = installCanvasGestureDom())
  errors = []
  const error = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); error(...args) })
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  shortcutPreference.set('figma-like')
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

function turn(point: { x: number; y: number }, center: { x: number; y: number }, degrees: number) {
  const rad = (degrees * Math.PI) / 180
  const c = Math.cos(rad), s = Math.sin(rad)
  return {
    x: center.x + (point.x - center.x) * c - (point.y - center.y) * s,
    y: center.y + (point.x - center.x) * s + (point.y - center.y) * c,
  }
}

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
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
}

test('overlapping-sibling rotation falls back to one live DOM preview when WebGPU interaction declines', async () => {
  const doc = blank('Figma 5444 rotation fallback') as DesignDocument
  doc.rasterProfile = 'figma'
  doc.pages[0].background = '#f2f2f2'
  const board = node('frame', 60, 60, 360, 300)
  board.clip = true
  board.fills = [paint('#ff6b82')]
  const background = node('group', 20, 20, 300, 240)
  const paintChild = node('rectangle', 0, 0, 300, 240)
  paintChild.fills = [paint('#ffffff')]
  background.children = [paintChild.id]
  const card = node('frame', 140, 110, 150, 90)
  card.clip = true
  card.fills = [paint('#111111')]
  board.children = [background.id, card.id]
  doc.nodes = { [board.id]: board, [background.id]: background, [paintChild.id]: paintChild, [card.id]: card }
  doc.pages[0].children = [board.id]
  editor.load(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false, pixelGrid: false })
  editor.select([background.id])
  await act(async () => {
    root.render(<Canvas editor={editor} />)
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
  await flushFrames()
  host().focus()
  const handle = mount.querySelector<HTMLElement>('[data-testid="rotate-corner-1"]')!
  expect(handle).not.toBeNull()
  const start = { x: Number(handle.dataset.anchorX), y: Number(handle.dataset.anchorY) }
  const center = { x: 230, y: 200 }
  await act(async () => pointer('pointerdown', start.x, start.y, handle))
  const pt = turn(start, center, 25)
  await act(async () => pointer('pointermove', pt.x, pt.y))
  await flushFrames()

  expect(mount.querySelector('[data-testid="rotation-composite-preview"]')).toBeNull()
  expect(mount.querySelector('[data-testid="rotation-source-preview"]')).toBeNull()
  const preview = mount.querySelector<HTMLElement>('[data-testid="canvas-edit-preview"]')!
  expect(preview.dataset.active).toBe('true')
  expect(preview.style.visibility).toBe('visible')
  expect(preview.style.background).toBe('rgb(242, 242, 242)')
  const live = editor.state.doc.nodes[background.id].transform
  expect(live[1]).not.toBe(0)
  const painted = preview.querySelector<SVGGElement>(`[data-edit-node="${background.id}"]`)
  expect(painted?.getAttribute('transform')).toBe(`matrix(${live.join(' ')})`)
  const outlines = mount.querySelectorAll('[data-testid="canvas-selection-outline"]')
  expect(outlines).toHaveLength(1)
  expect(outlines[0].getAttribute('opacity')).toBe('1')

  await act(async () => pointer('pointerup', pt.x, pt.y))
  expect(editor.interactionActive).toBe(false)
  expect(editor.state.selection).toEqual([background.id])
})
