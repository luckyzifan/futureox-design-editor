// #5299: dragging a locked divider must not select/reparent its layout parent,
// and switching Sketch -> Figma layout must preserve exact geometry, revision
// and undo state. Mounted jsdom Canvas + real Editor/WASM; not Electron/GPU.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { worldMatrix } from './geometry'
import { applyInterfaceLayout } from './interface-layout'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, defaultSizing, node } from './model'
import { shortcutPreference } from './shortcut-preference'
import { installDom, installTestGlobals } from './test-dom'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => {
      props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
    }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

let dom: ReturnType<typeof installDom>, root: Root, mount: HTMLDivElement, editor: Editor, errors: unknown[][]
let frames: Map<number, FrameRequestCallback>, frameId: number

beforeEach(() => {
  frames = new Map(); frameId = 0
  dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement',
    'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'FocusEvent',
    'PointerEvent', 'localStorage', 'getComputedStyle',
  ])
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    devicePixelRatio: 1,
    CSS: { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) },
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: (fn: FrameRequestCallback) => { frames.set(++frameId, fn); return frameId },
    cancelAnimationFrame: (id: number) => { frames.delete(id) },
  })
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux x86_64' })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {} })
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  errors = []
  vi.spyOn(console, 'error').mockImplementation((...args) => errors.push(args))
  localStorage.clear()
  interfacePreference.reset()
  shortcutPreference.set('sketch-like')
  editor = new Editor(blank())
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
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
function pointer(type: string, x: number, y: number, options: MouseEventInit = {}) {
  const event = new dom.window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === 'pointerup' ? 0 : 1, ...options })
  Object.defineProperties(event, { pointerId: { value: 7 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  host().dispatchEvent(event)
  return event
}
async function flushFrames() {
  await act(async () => {
    for (const [id, fn] of [...frames]) { frames.delete(id); fn(0) }
    for (let i = 0; i < 4; i++) await Promise.resolve()
  })
}
async function dragLockedDivider() {
  await act(async () => {
    editor.select([divider.id])
    editor.set({ view: { x: 100 - world[4] * 0.5, y: 300 - world[5] * 0.5, zoom: 0.5 } })
  })
  await act(async () => { host().focus() })
  const startX = (world[4] + 600) * 0.5 + editor.state.view.x
  const startY = (world[5] + divider.height / 2) * 0.5 + editor.state.view.y
  await act(async () => pointer('pointerdown', startX, startY))
  await flushFrames()
  await act(async () => pointer('pointermove', startX, startY + 40))
  await flushFrames()
  await act(async () => pointer('pointerup', startX, startY + 40))
  await flushFrames()
}

let divider: ReturnType<typeof node>
let world: ReturnType<typeof worldMatrix>

test('locked divider drag, undo and Sketch -> Figma switch preserve exact geometry and history', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('Design system .italia - UI Kit Italia - source')
  const page = doc.pages[0]
  page.name = 'Cover'
  const stack = { ...defaultLayout(), gap: 0, padding: [0, 0, 0, 0] as [number, number, number, number] }
  const cover = node('frame', 0, 0, 1280, 770); cover.name = 'Cover'; cover.layout = { ...stack, mode: 'vertical' }
  const frame44 = node('frame', 0, 0, 1280, 570); frame44.name = 'Frame 44'; frame44.layout = { ...stack, mode: 'vertical' }
  const frame31 = node('frame', 72, 120, 1136, 120); frame31.name = 'Frame 31'; frame31.layout = { ...stack, mode: 'vertical' }
  const frame53 = node('frame', 0, 0, 1136, 103); frame53.name = 'Frame 53'; frame53.layout = { ...stack, mode: 'vertical' }
  const frame51 = node('frame', 0, 0, 1136, 102); frame51.name = 'Frame 51'; frame51.layout = { ...stack, mode: 'horizontal' }
  const rect = node('rectangle', 0, 102, 1136, 1); rect.name = 'Rectangle 22'; rect.locked = true
  rect.sizing = { ...defaultSizing(), width: 'fill', height: 'fixed', alignSelf: 'stretch' }
  frame53.children = [frame51.id, rect.id]
  frame31.children = [frame53.id]
  frame44.children = [frame31.id]
  cover.children = [frame44.id]
  for (const n of [cover, frame44, frame31, frame53, frame51, rect]) doc.nodes[n.id] = n
  page.children = [cover.id]
  divider = rect
  await act(async () => {
    editor.load(doc)
    editor.select([divider.id])
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  world = worldMatrix(editor.state.doc, divider.id, editor.parentMap(editor.state.doc))
  await act(async () => {
    root.render(<Canvas editor={editor} />)
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  await flushFrames()
  const before = editor.authoredDocument
  const beforeVersion = editor.state.version
  const beforeWorld = worldMatrix(editor.state.doc, divider.id, editor.parentMap(editor.state.doc))

  await dragLockedDivider()
  // The attempted drag on the locked divider must not select or mutate its
  // layout parent, even though the pointer hit resolves behind the lock.
  expect(editor.state.version).toBe(beforeVersion)
  expect(editor.authoredDocument).toBe(before)
  expect(editor.state.selection).toEqual([divider.id])
  expect(editor.canUndo).toBe(false)
  expect(worldMatrix(editor.state.doc, divider.id, editor.parentMap(editor.state.doc))).toEqual(beforeWorld)
  expect(editor.state.doc.nodes[divider.id]).toMatchObject({ width: 1136, height: 1, locked: true })

  // Ctrl+Z has no phantom edit to undo and cannot change geometry.
  await act(async () => {
    window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true }))
    for (let i = 0; i < 4; i++) await Promise.resolve()
  })
  expect(editor.state.version).toBe(beforeVersion)
  expect(editor.authoredDocument).toBe(before)

  // Sketch -> Figma layout switch must preserve the authored document.
  await act(async () => {
    applyInterfaceLayout('figma')
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  await flushFrames()
  expect(interfacePreference.getSnapshot().uiMode).toBe('figma')
  expect(editor.state.version).toBe(beforeVersion)
  expect(editor.authoredDocument).toBe(before)
  expect(editor.state.selection).toEqual([divider.id])
  expect(editor.state.doc.nodes[divider.id]).toMatchObject({ width: 1136, height: 1, locked: true })
  expect(worldMatrix(editor.state.doc, divider.id, editor.parentMap(editor.state.doc))).toEqual(beforeWorld)
  expect(editor.canUndo).toBe(false)
})
