// Mounted production Canvas + Inspector + real Editor/WASM regression for #6073.
// Only the render-device boundary is doubled; no native browser/GPU/pixel claim.
import { installDom, installTestGlobals } from './test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Inspector } from './Inspector'
import { PendingEditContext } from './pending-edit-context'
import { Editor } from './engine'
import { blank } from './model'
import { shortcutPreference } from './shortcut-preference'
import { interfacePreference } from './interface-preference'
import { dispatchEditorCommand } from './editor-commands'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => {
      props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
    }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

let dom: any, root: Root, mount: HTMLDivElement, editor: Editor, errors: unknown[][]

beforeEach(() => {
  dom = installDom(['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLButtonElement', 'HTMLCanvasElement', 'SVGElement', 'Element', 'Node', 'Event', 'MouseEvent', 'WheelEvent', 'KeyboardEvent', 'FocusEvent', 'localStorage'])
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    devicePixelRatio: 1,
    CSS: { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) },
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 }, clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {} })
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  errors = []
  const error = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); error(...args) })
  localStorage.clear()
  shortcutPreference.set('figma-like')
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  editor = new Editor(blank('Figma pen close 6073'))
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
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
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  expect(errors).toEqual([])
})

const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!

async function renderApp() {
  await act(async () => {
    root.render(<PendingEditContext.Provider value={editor}><Canvas editor={editor} /><Inspector editor={editor} /></PendingEditContext.Provider>)
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  host().focus()
}

function pointer(type: string, x: number, y: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
  Object.defineProperties(event, { pointerId: { value: 7 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  host().dispatchEvent(event)
  return event
}

async function clickPoint(x: number, y: number) {
  await act(async () => pointer('pointerdown', x, y))
  await act(async () => pointer('pointerup', x, y))
}

async function key(value: string) {
  await act(async () => {
    host().dispatchEvent(new KeyboardEvent('keydown', { key: value, code: value.length === 1 ? `Key${value.toUpperCase()}` : value, bubbles: true, cancelable: true }))
  })
}

async function activate(command: Parameters<typeof dispatchEditorCommand>[1]) {
  host().focus()
  await act(async () => { await dispatchEditorCommand(editor, command) })
}

test('#6073 Figma pen close keeps the selected vector in vector edit, adds no fill, and then explicit Fill works', async () => {
  await renderApp()
  await activate('set-tool-pen')
  expect(editor.state.tool).toBe('pen')
  await clickPoint(100, 100)
  await clickPoint(180, 100)
  await clickPoint(140, 170)
  expect(editor.state.doc.pages[0].children).toHaveLength(0)
  await clickPoint(100, 100)

  expect(editor.state.tool).toBe('vector')
  expect(editor.state.vectorEditLatched).toBe(true)
  expect(editor.state.selection).toHaveLength(1)
  const closed = editor.state.doc.nodes[editor.state.selection[0]]
  expect(closed.kind).toBe('vector')
  expect(closed.network!.vertices).toHaveLength(3)
  expect(closed.network!.edges).toHaveLength(3)
  for (const vertex of closed.network!.vertices)
    expect(closed.network!.edges.filter(edge => edge.from === vertex.id || edge.to === vertex.id)).toHaveLength(2)
  expect(closed.fills).toEqual([])
  expect(closed.strokes.filter(stroke => stroke.visible && stroke.width > 0)).toHaveLength(1)
  expect(mount.querySelector('[data-testid="pen-hint"]')).toBeNull()
  expect(mount.querySelectorAll('[data-testid="pen-anchor"]')).toHaveLength(0)

  const toolbar = mount.querySelector('[data-testid="vector-edit-toolbar"]')
  expect(toolbar).not.toBeNull()
  expect(toolbar!.querySelector('[data-testid="vector-edit-vector"]')?.getAttribute('aria-pressed')).toBe('true')

  const inspector = mount.querySelector('aside.inspector')!
  expect(inspector).not.toBeNull()
  const addFill = [...inspector.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => button.getAttribute('aria-label') === '添加填充')
  expect(addFill).toBeTruthy()
  expect(addFill!.disabled).toBe(false)
  expect(inspector.querySelector('input[aria-label="填充颜色值"]')).toBeNull()

  const beforeFill = editor.state.doc
  await act(async () => { addFill!.click(); for (let i = 0; i < 4; i++) await Promise.resolve() })
  const afterFill = editor.state.doc
  const filled = afterFill.nodes[closed.id]
  expect(filled.fills).toHaveLength(1)
  expect(filled.fills[0]).toMatchObject({ visible: true, color: '#818cf8' })
  expect(filled.strokes).toEqual(closed.strokes)
  expect(filled.network).toEqual(closed.network)
  expect(editor.state.selection).toEqual([closed.id])
  expect(editor.state.tool).toBe('vector')
  expect(editor.state.vectorEditLatched).toBe(true)

  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(beforeFill)
  await act(async () => editor.redo())
  expect(editor.state.doc).toEqual(afterFill)
})

test('#6073 open Figma pen path still commits stroke-only, returns to select, and adds no fill', async () => {
  await renderApp()
  await activate('set-tool-pen')
  await clickPoint(100, 100)
  await clickPoint(200, 160)
  expect(editor.state.doc.pages[0].children).toHaveLength(0)
  await key('Enter')
  expect(editor.state.tool).toBe('select')
  expect(editor.state.selection).toHaveLength(1)
  const open = editor.state.doc.nodes[editor.state.selection[0]]
  expect(open.kind).toBe('vector')
  expect(open.network!.vertices).toHaveLength(2)
  expect(open.network!.edges).toHaveLength(1)
  expect(open.fills.filter(fill => fill.visible)).toHaveLength(0)
  expect(open.strokes.filter(stroke => stroke.visible && stroke.width > 0)).toHaveLength(1)
  expect(mount.querySelector('[data-testid="vector-edit-toolbar"]')).toBeNull()
})
