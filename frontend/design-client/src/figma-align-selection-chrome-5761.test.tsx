// Mounted production Canvas + Inspector + real Editor/WASM regression for #5761.
// On the Linux CPU reference path the exact frame can lag a committed command;
// selection chrome must still follow the live authored document immediately.
// Only the render-device boundary is doubled; no real-GPU Electron or pixel claim.
import { installDom, installTestGlobals } from './test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Inspector } from './Inspector'
import { PendingEditContext } from './pending-edit-context'
import { Editor } from './engine'
import { blank, node, type DesignDocument } from './model'
import { shortcutPreference } from './shortcut-preference'
import { interfacePreference } from './interface-preference'
import { defaultColorSettings } from './color'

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
          computeBackend: 'cpu',
          preview: false,
          gpuOverlay: false,
        })
      }, [props])
      return <div className="kernel-presentation" data-presentation-ready="false" data-testid="surface-boundary" />
    },
  }
})

const ZOOM = 0.697, LEFT = 300, TOP = 100
let dom: any, root: Root, mount: HTMLDivElement, editor: Editor, errors: unknown[][]

beforeEach(() => {
  surface.props = null
  surface.presented = false
  dom = installDom(['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'WheelEvent', 'KeyboardEvent', 'FocusEvent', 'localStorage'])
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux' })
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    devicePixelRatio: 1,
    CSS: { escape: (value: string) => value },
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 }, clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {},
  })
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  errors = []
  const error = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); error(...args) })
  localStorage.clear()
  shortcutPreference.set('figma-like')
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN', sketchAppearance: 'light', sketchCanvas: 'light' })
  editor = new Editor(blank('Figma align stale chrome 5761'))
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

const outline = () => mount.querySelector<SVGElement>('[data-testid="canvas-selection-outline"]')!
const sizeLabel = () => mount.querySelector('[data-testid="canvas-selection-size"]')?.textContent?.trim() ?? ''
const xInput = () => mount.querySelector<HTMLInputElement>('input[aria-label="X"]')!
function outlineBounds() {
  const points = outline().getAttribute('points')!.trim().split(/\s+/).map(pair => pair.split(',').map(Number))
  const xs = points.map(point => point[0]), ys = points.map(point => point[1])
  return { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) }
}
function viewFor(zoom: number, x: number, y: number, left: number, top: number) {
  return { zoom, x: left - x * zoom, y: top - y * zoom }
}

async function presentFrame(document: DesignDocument) {
  const props = surface.props!
  await act(async () => {
    props.onPresentation?.({
      ...props,
      document,
      epoch: props.presentationEpoch ?? 0,
      pixelRatio: 1,
      managed: false,
      computeBackend: 'cpu',
      preview: false,
      gpuOverlay: false,
    })
  })
}

async function setup() {
  const doc = blank('Figma align 5761')
  doc.schemaVersion = 3
  doc.rasterProfile = 'figma'
  doc.pages[0].background = '#ffffff'
  // Disable the editable SVG fallback so the retained CPU reference picture is
  // the only presentation, as on the live Linux Figma document.
  doc.colorManagement = defaultColorSettings()
  const group = node('group', 1120, 0, 238, 10)
  group.name = '组合 51'
  const vector2 = node('vector', 0, 0, 10, 10)
  vector2.name = '矢量 2'
  vector2.transform = [-1, 0, 0, -1, 10, 118]
  const vector3 = node('vector', 0, 0, 10, 10)
  vector3.name = '矢量 3'
  vector3.transform = [-1, 0, 0, -1, 238, 118]
  group.children = [vector2.id, vector3.id]
  doc.nodes = { [group.id]: group, [vector2.id]: vector2, [vector3.id]: vector3 }
  doc.pages[0].children = [group.id]
  editor.load(doc)
  editor.set({ view: viewFor(ZOOM, 1120, 108, LEFT, TOP), snap: true, snapPixels: true, pixelGrid: false })
  editor.select([vector2.id, vector3.id])
  await act(async () => {
    root.render(<PendingEditContext.Provider value={editor}><Canvas editor={editor} /><Inspector editor={editor} /></PendingEditContext.Provider>)
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
  return { vector2, vector3 }
}

function alignLeftButton() {
  const buttons = [...mount.querySelectorAll<HTMLButtonElement>('button[aria-label="左对齐"]')].filter(button => !button.disabled)
  expect(buttons.length).toBeGreaterThan(0)
  return buttons[0]
}

test('Figma multi-selection align-left and undo update canvas chrome immediately while CPU frames lag (#5761)', async () => {
  const { vector2, vector3 } = await setup()
  const initial = editor.state.doc
  expect(editor.state.selection).toEqual([vector2.id, vector3.id])
  expect(outlineBounds()).toEqual({ x: 1120, y: 108, width: 238, height: 10 })
  expect(sizeLabel()).toBe('238 × 10')
  expect(xInput().value).toBe('')
  expect(xInput().placeholder).toBe('混合')

  await act(async () => {
    alignLeftButton().click()
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  const aligned = editor.state.doc
  expect(aligned).not.toBe(initial)
  expect(aligned.nodes[vector2.id].transform).toEqual(vector2.transform)
  expect(aligned.nodes[vector3.id].transform[4]).toBeCloseTo(10, 6)
  expect(aligned.nodes[vector3.id].transform[5]).toBeCloseTo(118, 6)
  expect(editor.state.selection).toEqual([vector2.id, vector3.id])
  // No matching frame has been presented (as if the exact CPU presentation
  // timed out); the status/panel already describe the live document, and so
  // must the canvas chrome without waiting for a menu repaint.
  expect(Number(xInput().value)).toBeCloseTo(1120, 6)
  expect(outlineBounds()).toEqual({ x: 1120, y: 108, width: 10, height: 10 })
  expect(sizeLabel()).toBe('10 × 10')

  // A stale exact frame arriving after the command must not restore old chrome.
  await presentFrame(initial)
  expect(editor.state.doc).toBe(aligned)
  expect(outlineBounds()).toEqual({ x: 1120, y: 108, width: 10, height: 10 })
  expect(sizeLabel()).toBe('10 × 10')
  expect(Number(xInput().value)).toBeCloseTo(1120, 6)

  // The eventual matching frame keeps the same chrome.
  await presentFrame(aligned)
  expect(outlineBounds()).toEqual({ x: 1120, y: 108, width: 10, height: 10 })
  expect(sizeLabel()).toBe('10 × 10')

  await act(async () => {
    editor.undo()
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  const undone = editor.state.doc
  expect(undone).toEqual(initial)
  expect(undone.nodes[vector2.id].transform).toEqual(vector2.transform)
  expect(undone.nodes[vector3.id].transform).toEqual(vector3.transform)
  expect(editor.state.selection).toEqual([vector2.id, vector3.id])
  expect(xInput().value).toBe('')
  expect(xInput().placeholder).toBe('混合')
  // The canvas still presented `aligned`, yet chrome follows the undo snapshot.
  expect(outlineBounds()).toEqual({ x: 1120, y: 108, width: 238, height: 10 })
  expect(sizeLabel()).toBe('238 × 10')

  // A stale aligned frame arriving after undo must not move chrome back.
  await presentFrame(aligned)
  expect(editor.state.doc).toBe(undone)
  expect(outlineBounds()).toEqual({ x: 1120, y: 108, width: 238, height: 10 })
  expect(sizeLabel()).toBe('238 × 10')
  expect(xInput().value).toBe('')
  expect(xInput().placeholder).toBe('混合')

  await presentFrame(undone)
  expect(outlineBounds()).toEqual({ x: 1120, y: 108, width: 238, height: 10 })
  expect(sizeLabel()).toBe('238 × 10')

  await act(async () => {
    editor.redo()
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  const redone = editor.state.doc
  expect(redone).not.toBe(undone)
  expect(redone.nodes[vector2.id].transform).toEqual(vector2.transform)
  expect(redone.nodes[vector3.id].transform[4]).toBeCloseTo(10, 6)
  expect(editor.state.selection).toEqual([vector2.id, vector3.id])
  expect(Number(xInput().value)).toBeCloseTo(1120, 6)
  expect(outlineBounds()).toEqual({ x: 1120, y: 108, width: 10, height: 10 })
  expect(sizeLabel()).toBe('10 × 10')

  await presentFrame(redone)
  expect(outlineBounds()).toEqual({ x: 1120, y: 108, width: 10, height: 10 })
  expect(sizeLabel()).toBe('10 × 10')
})
