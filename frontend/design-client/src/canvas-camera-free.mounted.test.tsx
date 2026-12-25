// Mounted jsdom gate for the camera-free canvas shell
// (VITE_DESIGN_CANVAS_CAMERA_FREE, strict opt-in). Under the flag a same-zoom
// pan moves the stage without rendering the Canvas shell; a zoom change, a
// pan past the margin, the settle after a pan and any other state change still
// render it. Only the render-device boundary (KernelSurface) is replaced, by a
// stub that publishes frames shaped like ReferenceSurface's. This proves render
// bookkeeping and stage transforms in jsdom — no browser compositor, GPU,
// motion smoothness or pixel claim.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, type DesignNode } from './model'
import { isDefaultOnFlagEnabled } from './kernel/render-flag-policy'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => {
      props.onPresentation?.({
        view: props.view, preview: false, document: props.document, pageId: props.pageId,
        epoch: props.presentationEpoch!, width: props.width, height: props.height, pixelRatio: 1,
        managed: false, computeBackend: 'webgpu', grid: props.grid, checkerboard: props.checkerboard,
        pixelPreview: props.pixelPreview,
      })
    }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" data-view={`${props.view.x},${props.view.y},${props.view.zoom}`}
      data-grid={String(props.grid)} data-checkerboard={String(props.checkerboard)} data-command={String(props.commandCamera)} />
  } }
})

let dom: any, root: Root, mount: HTMLDivElement, editor: Editor, errors: unknown[][]
let frames: Map<number, FrameRequestCallback>, frameId: number
beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'WheelEvent', 'KeyboardEvent', 'FocusEvent', 'localStorage', 'SVGElement'])
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  frames = new Map(); frameId = 0
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frames.set(++frameId, fn); return frameId })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id) })
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 }, clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {} })
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  errors = []; const error = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); error(...args) })
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({uiMode:'figma'})
  editor = new Editor(blank())
  editor.set({ view: { x: 0, y: 0, zoom: 4 }, pixelGrid: false, snap: false, snapPixels: false })
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount()); editor.dispose(); dom.window.close()
  interfacePreference.reset(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); expect(errors).toEqual([])
})

const stage = () => mount.querySelector<SVGSVGElement>('svg.stage')!
/** The camera the shell last rendered with. React writes it; nothing else. */
const shellX = () => stage().style.getPropertyValue('--canvas-chrome-x')
const shellZoom = () => stage().style.getPropertyValue('--canvas-chrome-zoom')
const panGroups = (kind: 'world' | 'screen') =>
  [...stage().children].filter(element => element.getAttribute('data-canvas-camera-pan') === kind) as SVGGElement[]
const worldTransform = () => panGroups('world').map(group => {
  const transform = group.getAttribute('transform')
  if (transform === null) throw new Error('a world pan group carries no transform')
  return transform
})
const surface = () => mount.querySelector<HTMLElement>('[data-testid="surface-boundary"]')!

async function mountCanvas(nodes: DesignNode[], selected: readonly string[]) {
  const doc = blank('Camera-free shell')
  doc.nodes = Object.fromEntries(nodes.map(n => [n.id, n]))
  doc.pages[0].children = nodes.map(n => n.id)
  editor.load(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 4 }, pixelGrid: false, snap: false, snapPixels: false })
  if (selected.length) editor.select([...selected])
  await act(async () => { root.render(<Canvas editor={editor} />) })
  await settle()
}
/** Run every queued animation frame and the work it schedules, until quiet. */
async function settle() {
  for (let round = 0; round < 6 && (frames.size || round === 0); round++) {
    await act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve() })
    if (!frames.size) break
    await act(async () => { for (const [id, fn] of [...frames]) { frames.delete(id); fn(performance.now()) } })
  }
  await act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve() })
}
/** One committed camera write, and the frame the surface publishes for it. */
async function commitView(view: { x: number; y: number; zoom: number }) {
  await act(async () => { editor.set({ view }) })
  // The shell renders in a microtask when it renders at all; do not run frames.
  await act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve() })
}
const pan = (dx: number, dy = 0) => commitView({ x: dx, y: dy, zoom: editor.state.view.zoom })

describe('camera-free shell, flag on', () => {
  beforeEach(() => { vi.stubEnv('VITE_DESIGN_CANVAS_CAMERA_FREE', '1') })

  test('a same-zoom pan moves the stage and reaches the surface without rendering the shell', async () => {
    const nodes = [node('rectangle', 0, 0, 100, 80), node('ellipse', 200, 40, 60, 40)]
    await mountCanvas(nodes, [nodes[0].id])
    expect(isDefaultOnFlagEnabled(import.meta.env, 'VITE_DESIGN_CANVAS_CAMERA_FREE')).toBe(true)
    const before = shellX(), beforeWorld = worldTransform()
    expect(panGroups('world').length).toBeGreaterThanOrEqual(5)

    await pan(40, 30)
    // The surface received the committed camera and published its frame.
    expect(surface().dataset.view).toBe('40,30,4')
    // The shell did not render: its camera is the one React wrote at mount.
    expect(shellX()).toBe(before)
    // The stage follows the presented camera exactly.
    expect(worldTransform()).toEqual(beforeWorld.map(transform => transform.replace(/^translate\([^)]*\)/, 'translate(40 30)')))
    // Settled: one more render makes the React camera the real one.
    await settle()
    expect(shellX()).toBe('40px')
    expect(worldTransform()).toEqual(beforeWorld.map(transform => transform.replace(/^translate\([^)]*\)/, 'translate(40 30)')))
  })

  test('several pan commits stay unrendered until the camera settles, then render once', async () => {
    const nodes = [node('rectangle', 0, 0, 100, 80)]
    await mountCanvas(nodes, [])
    await pan(10); await pan(20); await pan(30, 5)
    expect(shellX()).toBe('0px')
    expect(worldTransform().every(transform => transform.startsWith('translate(30 5) scale(4)'))).toBe(true)
    expect(frames.size).toBeGreaterThanOrEqual(1)
    await settle()
    expect(shellX()).toBe('30px')
    expect(shellZoom()).toBe('4')
  })

  test('a pan past the margin renders the shell without waiting for the settle', async () => {
    await mountCanvas([node('rectangle', 0, 0, 100, 80)], [])
    await pan(128)
    expect(shellX()).toBe('0px')
    expect(worldTransform().every(transform => transform.startsWith('translate(128 0) scale(4)'))).toBe(true)
    await pan(257)
    expect(shellX()).toBe('257px')
    expect(worldTransform().every(transform => transform.startsWith('translate(257 0) scale(4)'))).toBe(true)
  })

  test('continuous small wheel-zoom ticks stay unrendered until settle while discrete 2x jumps render immediately', async () => {
    await mountCanvas([node('rectangle', 0, 0, 100, 80)], [])
    await commitView({ x: -10, y: -5, zoom: 4.4 })
    expect(shellZoom()).toBe('4')
    expect(worldTransform().every(transform => transform.startsWith('translate(-10 -5) scale(4.4)'))).toBe(true)
    await settle()
    expect(shellZoom()).toBe('4.4')
  })

  test('a zoom change, another state change and a command camera still render the shell', async () => {
    await mountCanvas([node('rectangle', 0, 0, 100, 80)], [])
    await commitView({ x: 40, y: 0, zoom: 8 })
    expect(shellZoom()).toBe('8')
    expect(worldTransform().every(transform => transform.startsWith('translate(40 0) scale(8)'))).toBe(true)
    await act(async () => { editor.set({ checkerboard: true }) })
    await settle()
    // The shell passed a current renderer-owned setting down; grid is now separate SVG chrome.
    expect(surface().dataset.checkerboard).toBe('true')
    expect(surface().dataset.grid).toBe('false')
    await act(async () => { editor.setViewFromCommand({ x: 60, y: 0, zoom: 8 }) })
    await settle()
    expect(surface().dataset.command).toBe('true')
  })

  test('Sketch square grid is rendered by SVG chrome, not the kernel surface', async () => {
    interfacePreference.set({uiMode:'sketch'})
    await mountCanvas([node('rectangle', 0, 0, 100, 80)], [])
    await act(async () => { editor.set({grid:false,showAuthoredLayout:false}) })
    await settle()
    expect(mount.querySelector('[data-sketch-regular-grid]')).toBeNull()
    await act(async () => { editor.set({grid:true}) })
    await settle()
    expect(surface().dataset.grid).toBe('false')
    const grid=mount.querySelector('[data-sketch-regular-grid]')
    expect(grid).not.toBeNull()
    expect(grid?.querySelector('pattern')).not.toBeNull()
    await act(async () => { editor.set({grid:false}) })
    await settle()
    expect(mount.querySelector('[data-sketch-regular-grid]')).toBeNull()
  })

  test('a tool outside the navigation allowlist keeps the legacy per-frame render', async () => {
    await mountCanvas([node('rectangle', 0, 0, 100, 80)], [])
    await act(async () => { editor.set({ tool: 'rectangle' }) })
    await settle()
    await pan(40)
    expect(shellX()).toBe('40px')
    expect(worldTransform().every(transform => transform.startsWith('translate(40 0) scale(4)'))).toBe(true)
  })
})

describe('camera-free shell, flag off (negative control)', () => {
  test('the stage carries no pan markers and every camera frame renders the shell', async () => {
    vi.stubEnv('VITE_DESIGN_CANVAS_CAMERA_FREE', '0')
    const nodes = [node('rectangle', 0, 0, 100, 80)]
    await mountCanvas(nodes, [nodes[0].id])
    expect(isDefaultOnFlagEnabled(import.meta.env, 'VITE_DESIGN_CANVAS_CAMERA_FREE')).toBe(false)
    expect(mount.querySelector('[data-canvas-camera-pan]')).toBeNull()
    await pan(40, 30)
    expect(shellX()).toBe('40px')
    expect(surface().dataset.view).toBe('40,30,4')
    expect(mount.querySelector('[data-canvas-camera-pan]')).toBeNull()
  })
})
