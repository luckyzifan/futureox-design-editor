import { installDom } from './test-dom'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { blank, node, type DesignNode } from './model'
import { interfacePreference } from './interface-preference'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => {
      props.onPresentation?.({ ...props, epoch: props.presentationEpoch ?? 0, pixelRatio: 1, managed: false })
    }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})
let dom: any, root: Root, mount: HTMLDivElement, editor: Editor
beforeEach(async () => {
  dom = installDom(['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'WheelEvent', 'KeyboardEvent', 'FocusEvent', 'localStorage'])
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux x86_64' })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', () => 1); vi.stubGlobal('cancelAnimationFrame', () => {})
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 }, clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {} })
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  localStorage.clear(); interfacePreference.set({ uiMode: 'sketch' })
  editor = new Editor(blank()); editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  mount = document.createElement('div'); document.body.append(mount); root = (await import('react-dom/client')).createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount()); editor.dispose(); interfacePreference.reset(); dom.window.close()
  vi.unstubAllGlobals(); vi.restoreAllMocks()
})
function host() {
  const element = mount.querySelector<HTMLElement>('[data-testid="canvas"]')
  if (!element) throw new Error('Canvas did not mount')
  return element
}
async function render(nodes: DesignNode[], roots = nodes.map(n => n.id)) {
  const doc = blank('Locked group'); doc.nodes = Object.fromEntries(nodes.map(n => [n.id, n])); doc.pages[0].children = roots
  editor.load(doc); editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  await act(async () => { root.render(<Canvas editor={editor} />); for (let i = 0; i < 6; i++) await Promise.resolve() })
  return editor.state.doc
}
function pointer(type: string, x: number, y: number, options: MouseEventInit = {}) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options })
  Object.defineProperties(event, { pointerId: { value: 7 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  host().dispatchEvent(event)
}
test('#4034 a locked group child cannot be selected from the canvas but transforms after layer-tree selection', async () => {
  const group = node('group', 200, 100, 251, 421); group.name = '编组'
  const child = node('rectangle', 0, 0, 251, 421); child.name = '矩形'
  group.children = [child.id]
  await render([group, child], [group.id])
  await act(async () => editor.update([group.id], { locked: true }, '切换锁定'))
  const doc = editor.state.doc
  await act(async () => { pointer('pointerdown', 325, 300); pointer('pointerup', 325, 300) })
  expect(editor.state.selection).not.toContain(child.id)
  expect(editor.state.selection).not.toContain(group.id)
  await act(async () => {
    pointer('pointerdown', 325, 300)
    pointer('pointermove', 400, 350)
    pointer('pointerup', 400, 350)
  })
  expect(editor.state.doc).toBe(doc)
  // Layer-list selection shows the inherited lock and still transforms on canvas.
  await act(async () => { editor.select([child.id]); await Promise.resolve() })
  expect(mount.querySelector('[data-testid^="resize"]')).not.toBeNull()
  const selectedDoc = editor.state.doc
  await act(async () => {
    pointer('pointerdown', 325, 300)
    pointer('pointermove', 380, 340)
    pointer('pointerup', 380, 340)
  })
  expect(editor.state.doc).not.toBe(selectedDoc)
  expect(editor.state.doc.nodes[child.id].transform[4]).toBeCloseTo(selectedDoc.nodes[child.id].transform[4] + 55, 4)
  expect(editor.state.doc.nodes[child.id].transform[5]).toBeCloseTo(selectedDoc.nodes[child.id].transform[5] + 40, 4)
  expect(editor.state.doc.nodes[group.id]).toEqual(selectedDoc.nodes[group.id])
})

test('#6035 a locked layer selected in the layer list also resizes and rotates on canvas', async () => {
  const rect = node('rectangle', 100, 120, 100, 80); rect.name = '锁定矩形'; rect.locked = true
  await render([rect])
  await act(async () => { editor.select([rect.id]); await Promise.resolve() })
  const handleFor = (testId: string) => {
    const element = mount.querySelector<SVGElement>(`[data-testid="${testId}"]`)
    expect(element).not.toBeNull()
    return element
  }
  const at = (element: SVGElement, type: string, x: number, y: number) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
    Object.defineProperties(event, { pointerId: { value: 7 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
    element.dispatchEvent(event)
  }
  const resize = handleFor('resize-2')
  const cx = Number(resize.getAttribute('cx')), cy = Number(resize.getAttribute('cy'))
  await act(async () => {
    at(resize, 'pointerdown', cx, cy)
    at(host(), 'pointermove', cx + 40, cy + 30)
    at(host(), 'pointerup', cx + 40, cy + 30)
  })
  expect(editor.state.doc.nodes[rect.id].width).toBeGreaterThan(120)
  expect(editor.state.doc.nodes[rect.id].height).toBeGreaterThan(95)
  const rotate = handleFor('rotate-corner-2')
  const ax = Number(rotate.getAttribute('data-anchor-x')), ay = Number(rotate.getAttribute('data-anchor-y'))
  await act(async () => {
    at(rotate, 'pointerdown', ax, ay)
    at(host(), 'pointermove', ax + 50, ay + 60)
    at(host(), 'pointerup', ax + 50, ay + 60)
  })
  expect(Math.abs(editor.state.doc.nodes[rect.id].transform[1]) + Math.abs(editor.state.doc.nodes[rect.id].transform[2])).toBeGreaterThan(1e-4)
  expect(editor.state.doc.nodes[rect.id].locked).toBe(true)
})
