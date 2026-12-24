// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { blank, node, type DesignDocument, type DesignNode } from './model'
import { interfacePreference } from './interface-preference'
import { installTestGlobals } from './test-dom'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => {
      props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
    }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined
let frames: Map<number, FrameRequestCallback>
let frameId: number

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  frames = new Map(); frameId = 0
  installTestGlobals({
    devicePixelRatio: 1,
    CSS: { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) },
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: (fn: FrameRequestCallback) => { frames.set(++frameId, fn); return frameId },
    cancelAnimationFrame: (id: number) => frames.delete(id),
  })
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) as never
  Object.defineProperties(window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {},
  })
  window.HTMLElement.prototype.setPointerCapture = () => {}
  window.HTMLElement.prototype.hasPointerCapture = () => false
  window.HTMLElement.prototype.releasePointerCapture = () => {}
  vi.spyOn(window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  host?.remove()
  host = undefined
  editor?.dispose()
  editor = undefined
  interfacePreference.reset()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function render(nodes: DesignNode[], roots = nodes.map(node => node.id)) {
  const doc: DesignDocument = blank('Canvas 6038')
  doc.schemaVersion = 38
  doc.nodes = Object.fromEntries(nodes.map(node => [node.id, node]))
  doc.pages[0].children = roots
  editor = new Editor(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<Canvas editor={editor!} />)
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  host.querySelector<HTMLElement>('[data-testid="canvas"]')!.focus()
  return editor.state.doc
}

function pointer(type: string, x: number, y: number, target: Element) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
  Object.defineProperties(event, { pointerId: { value: 7 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event)
  return event
}

test('#6038 drawing nested Sketch frames assigns alternating blue fills', async () => {
  const outer = node('frame', 100, 100, 400, 300)
  await render([outer], [outer.id])
  const canvas = host!.querySelector<HTMLElement>('[data-testid="canvas"]')!
  await act(async () => {
    editor!.set({ tool: 'frame' })
    pointer('pointerdown', 150, 150, canvas)
  })
  await act(async () => {
    pointer('pointermove', 260, 240, canvas)
  })
  await act(async () => {
    pointer('pointerup', 260, 240, canvas)
  })
  const nestedId = editor!.state.doc.nodes[outer.id].children[0]
  expect(nestedId).toBeTruthy()
  expect(editor!.state.doc.nodes[nestedId].fills[0].color).toBe('#d6defd')
  await act(async () => {
    editor!.set({ tool: 'frame' })
    pointer('pointerdown', 170, 170, canvas)
  })
  await act(async () => {
    pointer('pointermove', 240, 230, canvas)
  })
  await act(async () => {
    pointer('pointerup', 240, 230, canvas)
  })
  const deepId = editor!.state.doc.nodes[nestedId].children[0]
  expect(deepId).toBeTruthy()
  expect(editor!.state.doc.nodes[deepId].fills[0].color).toBe('#88a1ff')
})

test('#6038 Sketch fixed-edge guides render for a frame child', async () => {
  const frame = node('frame', 0, 0, 320, 200)
  const child = node('rectangle', 40, 30, 100, 60)
  child.constraints = { horizontal: 'start', vertical: 'end' }
  frame.children = [child.id]
  await render([frame, child], [frame.id])
  await act(async () => editor!.select([child.id]))
  const group = document.querySelector('[data-testid="sketch-constraint-guides"]')
  expect(group).not.toBeNull()
  const guides = [...document.querySelectorAll('[data-testid="figma-constraint-guide"]')]
  expect(guides.map(guide => guide.getAttribute('data-constraint-edge'))).toEqual(['h-left', 'v-bottom'])
  expect(guides.every(guide => guide.getAttribute('stroke-dasharray') === '3 3')).toBe(true)
})
