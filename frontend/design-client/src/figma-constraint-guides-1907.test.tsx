// Issue #1907: a Figma frame child draws dashed constraint feedback from its
// edges to the parent frame, following the existing constraint state.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { blank, node, type DesignDocument, type DesignNode } from './model'
import { interfacePreference } from './interface-preference'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => {
      props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
    }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" data-view={JSON.stringify(props.view)} />
  } }
})

let dom: any, root: Root, editor: Editor
beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLCanvasElement', 'SVGElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'PointerEvent', 'FocusEvent', 'localStorage'])
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {} })
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  editor = new Editor(blank())
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false, tool: 'select' })
  const mount = document.createElement('div')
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
})

async function renderCanvas(nodes: DesignNode[], roots = nodes.map(node => node.id)) {
  const doc: DesignDocument = blank('1907 constraints')
  doc.schemaVersion = 4
  doc.nodes = Object.fromEntries(nodes.map(node => [node.id, node]))
  doc.pages[0].children = roots
  editor.load(doc)
  await act(async () => { root.render(<Canvas editor={editor} />); for (let i = 0; i < 6; i++) await Promise.resolve() })
  return editor.state.doc
}

test('a selected frame child shows dashed guides for its pinned edges', async () => {
  const frame = node('frame', 0, 0, 320, 200)
  const child = node('rectangle', 40, 30, 100, 60)
  child.constraints = { horizontal: 'start', vertical: 'end' }
  frame.children = [child.id]
  await renderCanvas([frame, child], [frame.id])
  await act(async () => editor.select([child.id]))
  const group = document.querySelector('[data-testid="figma-constraint-guides"]')
  expect(group).not.toBeNull()
  const guides = [...group!.querySelectorAll('[data-testid="figma-constraint-guide"]')]
  expect(guides.map(guide => guide.getAttribute('data-constraint-edge'))).toEqual(['h-left', 'v-bottom'])
  for (const guide of guides) {
    expect(guide.getAttribute('stroke')).toBe('#0d99ff')
    expect(guide.getAttribute('stroke-dasharray')).toBe('3 3')
  }
})

test('changing the constraint state redraws the dashed guides', async () => {
  const frame = node('frame', 0, 0, 320, 200)
  const child = node('rectangle', 40, 30, 100, 60)
  child.constraints = { horizontal: 'start', vertical: 'start' }
  frame.children = [child.id]
  await renderCanvas([frame, child], [frame.id])
  await act(async () => editor.select([child.id]))
  const edges = () => [...document.querySelectorAll('[data-testid="figma-constraint-guide"]')]
    .map(guide => guide.getAttribute('data-constraint-edge'))
  expect(edges()).toEqual(['h-left', 'v-top'])
  await act(async () => editor.updateProperties([child.id], node => {
    node.constraints = { horizontal: 'stretch', vertical: 'center' }
  }, '修改约束'))
  expect(edges()).toEqual(['h-left', 'h-right', 'v-center'])
})

test('#5427 guides in a rotated parent frame follow the parent axes and edges', async () => {
  const frame = node('frame', 0, 0, 320, 200)
  const angle = (35 * Math.PI) / 180
  const cos = Math.cos(angle), sin = Math.sin(angle)
  const tx = 120, ty = 80
  frame.transform = [cos, sin, -sin, cos, tx, ty]
  const child = node('rectangle', 40, 30, 100, 60)
  child.constraints = { horizontal: 'start', vertical: 'start' }
  frame.children = [child.id]
  await renderCanvas([frame, child], [frame.id])
  await act(async () => editor.select([child.id]))
  const guides = [...document.querySelectorAll('[data-testid="figma-constraint-guide"]')]
  expect(guides.map(guide => guide.getAttribute('data-constraint-edge'))).toEqual(['h-left', 'v-top'])
  const expected = {
    'h-left': { x1: 0, y1: 60, x2: 40, y2: 60 },
    'v-top': { x1: 90, y1: 0, x2: 90, y2: 30 },
  } as const
  for (const guide of guides) {
    const edge = guide.getAttribute('data-constraint-edge') as keyof typeof expected
    const local = expected[edge]
    const world = { x1: cos * local.x1 - sin * local.y1 + tx, y1: sin * local.x1 + cos * local.y1 + ty,
      x2: cos * local.x2 - sin * local.y2 + tx, y2: sin * local.x2 + cos * local.y2 + ty }
    expect(Number(guide.getAttribute('x1'))).toBeCloseTo(world.x1, 5)
    expect(Number(guide.getAttribute('y1'))).toBeCloseTo(world.y1, 5)
    expect(Number(guide.getAttribute('x2'))).toBeCloseTo(world.x2, 5)
    expect(Number(guide.getAttribute('y2'))).toBeCloseTo(world.y2, 5)
  }
  const hLeft = guides[0]
  expect(Number(hLeft.getAttribute('y2')) - Number(hLeft.getAttribute('y1')))
    .toBeCloseTo((Number(hLeft.getAttribute('x2')) - Number(hLeft.getAttribute('x1'))) * Math.tan(angle), 5)
})