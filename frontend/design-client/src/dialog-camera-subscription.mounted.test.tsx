// Mounted jsdom quantification + regression guard for camera-frame renders.
// Measures, with React <Profiler>, how many commits camera-only frames cause
// in the Canvas shell and in camera-free dialogs (AllAssetsExport,
// SketchDataDialog, SketchDistributionDialog). Only the render-device
// boundary is replaced; no native browser, GPU, or pixel-quality claim.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act, Profiler, type ProfilerOnRenderCallback } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { AllAssetsExport } from './AllAssetsExport'
import { SketchDataDialog } from './SketchDataDialog'
import { SketchDistributionDialog } from './SketchDistributionDialog'
import { sketchDistributionPrompt, type SketchDistributionRequest } from './sketch-distribution'
import { blank, node, type DesignNode } from './model'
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

let dom: any, root: Root, mount: HTMLDivElement, editor: Editor, errors: unknown[][]
let frames: Map<number, FrameRequestCallback>, frameId: number
beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'WheelEvent', 'KeyboardEvent', 'FocusEvent', 'localStorage'])
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  frames = new Map(); frameId = 0
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frames.set(++frameId, fn); return frameId })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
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
  localStorage.clear(); shortcutPreference.set('sketch-like')
  editor = new Editor(blank()); editor.set({ view: { x: 0, y: 0, zoom: 4 }, pixelGrid: false, snap: false, snapPixels: false })
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount()); editor.dispose(); dom.window.close()
  vi.unstubAllGlobals(); vi.restoreAllMocks(); expect(errors).toEqual([])
})

/** Deterministic commit + duration bookkeeping for one <Profiler> subtree. */
function commits(id: string) {
  const record = { id, count: 0, duration: 0, onRender: ((_actualId: string, _phase: string, actualDuration: number) => {
    record.count += 1
    record.duration += actualDuration
  }) as ProfilerOnRenderCallback }
  return record
}

/** Fake distribution request whose isCurrent mirrors the real one: document,
 * selection and session state only — never the camera. */
function distributionRequest(ids: readonly string[]): SketchDistributionRequest {
  return {
    isCurrent: () => editor.state.selection.length === ids.length &&
      ids.every((id, index) => editor.state.selection[index] === id),
    apply: () => {}, cancel: () => {},
  }
}

const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!

async function renderAll(nodes: DesignNode[], selectedIds: readonly string[]) {
  const doc = blank('Camera frame quantification')
  doc.nodes = Object.fromEntries(nodes.map(n => [n.id, n]))
  doc.pages[0].children = nodes.map(n => n.id)
  editor.load(doc); editor.set({ view: { x: 0, y: 0, zoom: 4 }, pixelGrid: false, snap: false, snapPixels: false })
  if (selectedIds.length) editor.select([...selectedIds])
  const shell = commits('canvas-shell'), assets = commits('all-assets-export'),
    data = commits('sketch-data'), distribution = commits('sketch-distribution')
  await act(async () => {
    root.render(<>
      <Profiler id={shell.id} onRender={shell.onRender}><Canvas editor={editor} /></Profiler>
      <Profiler id={assets.id} onRender={assets.onRender}><AllAssetsExport editor={editor} /></Profiler>
      <Profiler id={data.id} onRender={data.onRender}><SketchDataDialog editor={editor} onClose={() => {}} /></Profiler>
      <Profiler id={distribution.id} onRender={distribution.onRender}><SketchDistributionDialog editor={editor} /></Profiler>
    </>)
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  host().focus()
  // Open the distribution modal through the real prompt channel after the
  // dialog component has bound its opener. The fake request tracks the first
  // two layers, mirroring the real isCurrent (selection-dependent, camera-free).
  const request = distributionRequest([nodes[0].id, nodes[1].id])
  await act(async () => { sketchDistributionPrompt(editor)?.(request) })
  expect(document.querySelector('.remote-modal')).not.toBeNull()
  return { shell, assets, data, distribution, nodes, request }
}

async function flushFrames() {
  await act(async () => { for (const [id, fn] of [...frames]) { frames.delete(id); fn(performance.now()) } })
}

/** One coalesced camera frame per iteration: park + rAF commit, the exact
 *  wheel/trackpad path Canvas sees during a pan or pinch. */
async function cameraFrames(count: number, mutate: (view: { x: number; y: number; zoom: number }) => { x: number; y: number; zoom: number }) {
  let view = editor.effectiveView()
  for (let i = 0; i < count; i++) {
    view = mutate(view)
    await act(async () => { editor.setViewCoalesced(view, true) })
    await flushFrames()
  }
}

function dialogHtml() {
  const pick = (selector: string) => {
    const element = [...document.querySelectorAll(selector)].at(-1) as HTMLElement | null
    return element ? element.outerHTML : '(absent)'
  }
  return {
    assets: pick('.all-assets-export'),
    data: pick('[data-testid="sketch-data-dialog"]'),
    distribution: pick('.remote-modal'),
  }
}

test('quantify: 60 pan + 20 zoom frames commit the canvas shell per frame but zero camera-free dialogs, and leave dialog DOM identical', async () => {
  const nodes = [] as DesignNode[]
  for (let i = 0; i < 320; i++) nodes.push(node(i % 8 === 0 ? 'frame' : 'rectangle', (i % 20) * 140, Math.floor(i / 20) * 120, 100, 80))
  const { shell, assets, data, distribution } = await renderAll(nodes, [nodes[0].id, nodes[1].id])

  const before = dialogHtml()
  const beforeCounts = { shell: shell.count, assets: assets.count, data: data.count, distribution: distribution.count }
  await cameraFrames(60, view => ({ ...view, x: view.x + 1, y: view.y + 1 }))
  const afterPan = dialogHtml()
  await cameraFrames(20, view => ({ ...view, zoom: view.zoom * 1.03 }))
  const afterZoom = dialogHtml()

  // Baseline evidence (unchanged by this PR): the canvas shell still commits
  // at least once per camera frame — the shell split is explicitly not
  // delivered here.
  expect(shell.count - beforeCounts.shell).toBeGreaterThanOrEqual(80)
  // Camera-free dialogs no longer re-render on any camera frame.
  expect(assets.count - beforeCounts.assets).toBe(0)
  expect(data.count - beforeCounts.data).toBe(0)
  expect(distribution.count - beforeCounts.distribution).toBe(0)
  // Camera-only frames must not alter dialog DOM at all.
  expect(afterPan).toEqual(before)
  expect(afterZoom).toEqual(before)

  // Correctness preserved: real state changes still re-render every dialog.
  await act(async () => { editor.select([editor.state.doc.pages[0].children[2]]) })
  expect(assets.count).toBeGreaterThanOrEqual(1)
  expect(data.count).toBeGreaterThanOrEqual(1)
  expect(distribution.count).toBeGreaterThanOrEqual(1)
  const modal = document.querySelector<HTMLElement>('.remote-modal')!
  // One of the two tracked ids left the selection: request no longer current.
  expect(modal.querySelector('button.primary')!.hasAttribute('disabled')).toBe(true)
})

test('dialogs keep tracking document and selection changes while camera frames stay free', async () => {
  const nodes = [node('rectangle', 0, 0, 100, 80), node('rectangle', 200, 0, 60, 40), node('ellipse', 300, 0, 50, 50)]
  const { assets, data, distribution } = await renderAll(nodes, [])
  const baseline = { assets: assets.count, data: data.count, distribution: distribution.count }
  const modal = () => document.querySelector<HTMLElement>('.remote-modal')!
  // Selection is empty: the fake request is not current, apply stays disabled.
  expect(modal().querySelector('button.primary')!.hasAttribute('disabled')).toBe(true)

  await cameraFrames(30, view => ({ ...view, x: view.x + 2 }))
  expect(assets.count).toBe(baseline.assets)
  expect(data.count).toBe(baseline.data)
  expect(distribution.count).toBe(baseline.distribution)

  // A selection change is real state: the distribution request becomes
  // current and the modal re-renders through the view-free snapshot.
  await act(async () => { editor.select([nodes[0].id, nodes[1].id]) })
  expect(distribution.count).toBeGreaterThan(baseline.distribution)
  expect(modal().querySelector('button.primary')!.hasAttribute('disabled')).toBe(false)

  // While a canvas transaction previews a doc, panelSnapshot holds the
  // authored tree (engine.panelSnapshot contract): camera frames and preview
  // frames must not leak the preview doc into the dialogs.
  const authored = editor.state.doc
  await act(async () => { editor.begin('Pointer edit'); editor.preview({ [nodes[0].id]: { transform: [1, 0, 0, 1, 5, 0] } }) })
  const duringTransaction = assets.count
  expect(editor.panelSnapshot().doc).toBe(authored)
  await cameraFrames(5, view => ({ ...view, y: view.y + 3 }))
  expect(assets.count).toBe(duringTransaction)
  await act(async () => { editor.cancel() })
  expect(editor.panelSnapshot().doc).toBe(authored)
  expect(editor.state.doc).toBe(authored)

  // Toast messages are outside the narrow document subscriptions.
  const afterCancel = assets.count
  await act(async () => { editor.notify('订阅检查') })
  expect(assets.count).toBe(afterCancel)
  await act(async () => { editor.change('Rename document',draft=>{draft.name='New name'}) })
  expect(assets.count).toBeGreaterThan(afterCancel)
  expect(data.count).toBeGreaterThan(baseline.data)
})
