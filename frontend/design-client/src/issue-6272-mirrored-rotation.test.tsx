// @vitest-environment jsdom
// #6272: mirrored layers must round-trip their panel rotation and the
// multi-selection rotation HUD must agree with the live inspector readout.
// jsdom only; Electron/macOS/Metal are not exercised here.
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, type DesignNode, type Matrix, type Point } from './model'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { PendingEditContext } from './pending-edit-context'
import { nodeFlipVertical, panelRotationDegrees } from './rotation-field'
import { shortcutPreference } from './shortcut-preference'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => {
      props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
    }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

let dom: ReturnType<typeof installCanvasGestureDom>['dom'], root: Root, mount: HTMLDivElement, editor: Editor, errors: unknown[][]
beforeEach(() => {
  dom = installCanvasGestureDom().dom
  errors = []
  const error = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); error(...args) })
  localStorage.clear()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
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
  shortcutPreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  expect(errors).toEqual([])
})

const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
const angleField = () => mount.querySelector<HTMLInputElement>('input[aria-label="旋转 °"]')!
async function settle() { for (let i = 0; i < 6; i++) await Promise.resolve() }
async function loadAndSelect(nodes: DesignNode[]) {
  const doc = blank('Issue 6272')
  doc.nodes = Object.fromEntries(nodes.map(item => [item.id, item]))
  doc.pages[0].children = nodes.map(item => item.id)
  editor.load(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  await act(async () => editor.select(nodes.map(item => item.id)))
  await settle()
}
async function show(element: ReactElement) {
  await act(async () => {
    root.render(<PendingEditContext.Provider value={editor}>{element}</PendingEditContext.Provider>)
    await settle()
  })
}
async function showInspector() {
  const nodes = editor.state.selection.map(id => editor.state.doc.nodes[id])
  await show(<MultiSelectionInspector editor={editor} nodes={nodes} />)
}
function pointer(type: string, x: number, y: number, target: Element = host()) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
  Object.defineProperties(event, { pointerId: { value: 7 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event)
}
function key(value: string, target: EventTarget) {
  const event = new KeyboardEvent('keydown', { key: value, code: value, bubbles: true, cancelable: true })
  target.dispatchEvent(event)
}
async function typeInto(input: HTMLInputElement, text: string) {
  await act(async () => {
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => key('Enter', input))
}
function turn(p: Point, center: Point, degrees: number) {
  const t = degrees * Math.PI / 180, c = Math.cos(t), s = Math.sin(t)
  return { x: center.x + (p.x - center.x) * c - (p.y - center.y) * s, y: center.y + (p.x - center.x) * s + (p.y - center.y) * c }
}
const verticalMirror = (angle: number, x: number, y = 80): Matrix => {
  const r = angle * Math.PI / 180, c = Math.cos(r), s = Math.sin(r)
  return [c, s, s, -c, x, y]
}

test('#6272 entering an angle on mirrored layers writes the same sign the inspector reads', async () => {
  const a = node('rectangle', 0, 0, 100, 80), b = node('rectangle', 200, 0, 100, 80)
  a.transform = verticalMirror(30, 0)
  b.transform = verticalMirror(30, 200)
  await loadAndSelect([a, b])
  await showInspector()
  expect(angleField().value).toBe('30')
  await typeInto(angleField(), '45')
  for (const id of [a.id, b.id]) {
    const node = editor.state.doc.nodes[id]
    expect(nodeFlipVertical(node.transform, id)).toBe(true)
    expect(panelRotationDegrees(node.transform, 'figma', id)).toBeCloseTo(45, 6)
  }
  await showInspector()
  expect(angleField().value).toBe('45')
  await typeInto(angleField(), '45')
  for (const id of [a.id, b.id]) {
    expect(panelRotationDegrees(editor.state.doc.nodes[id].transform, 'figma', id)).toBeCloseTo(45, 6)
  }
})

test('#6272 multi-selection rotation applies one panel angle to normal and vertically mirrored layers', async () => {
  const normal = node('rectangle', 0, 0, 100, 80)
  const mirrored = node('rectangle', 200, 0, 100, 80)
  mirrored.transform = verticalMirror(0, 200, 80)
  await loadAndSelect([normal, mirrored])
  await showInspector()
  expect(angleField().value).toBe('0')
  await typeInto(angleField(), '45')
  expect(nodeFlipVertical(editor.state.doc.nodes[normal.id].transform, normal.id)).toBe(false)
  expect(nodeFlipVertical(editor.state.doc.nodes[mirrored.id].transform, mirrored.id)).toBe(true)
  expect(panelRotationDegrees(editor.state.doc.nodes[normal.id].transform, 'figma', normal.id)).toBeCloseTo(45, 6)
  expect(panelRotationDegrees(editor.state.doc.nodes[mirrored.id].transform, 'figma', mirrored.id)).toBeCloseTo(45, 6)
  await showInspector()
  expect(angleField().value).toBe('45')
})

test('#6272 multi-selection rotation HUD matches the live inspector for mirrored layers', async () => {
  const a = node('rectangle', 0, 0, 100, 80), b = node('rectangle', 160, 0, 100, 80)
  a.transform = verticalMirror(0, 0, 80)
  b.transform = verticalMirror(0, 160, 80)
  await loadAndSelect([a, b])
  await show(<><Canvas editor={editor} /><MultiSelectionInspector editor={editor} nodes={[editor.state.doc.nodes[a.id], editor.state.doc.nodes[b.id]]} /></>)
  host().focus()
  const handle = mount.querySelector<HTMLElement>('[data-testid="rotate-corner-1"]')!
  expect(handle).not.toBeNull()
  const start = { x: Number(handle.dataset.anchorX), y: Number(handle.dataset.anchorY) }
  const center = { x: 130, y: 40 }
  const moved = turn(start, center, 30)
  await act(async () => pointer('pointerdown', start.x, start.y, handle))
  await act(async () => pointer('pointermove', moved.x, moved.y))
  await settle()
  expect(mount.querySelector('[data-testid="rotation-feedback"]')?.textContent?.trim()).toBe('30°')
  expect(angleField().value).toBe('30')
  expect(editor.liveRotation?.textById[a.id]).toBe('30')
  expect(editor.liveRotation?.textById[b.id]).toBe('30')
  await act(async () => pointer('pointerup', moved.x, moved.y))
  expect(panelRotationDegrees(editor.state.doc.nodes[a.id].transform, 'figma', a.id)).toBeCloseTo(30, 4)
  expect(panelRotationDegrees(editor.state.doc.nodes[b.id].transform, 'figma', b.id)).toBeCloseTo(30, 4)
})
