// Mounted pointer-up (release) task attribution for the release-split roadmap item.
// Real jsdom React tree (Canvas + Layers + PageList) over a real Editor + kernel
// WASM; only the render-device boundary is stubbed. Counts are deterministic;
// durations stay relative because CI hosts run under concurrent load.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act, Profiler } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Layers } from './Layers'
import { PageList } from './PageList'
import { Editor } from './engine'
import { blank, node, type DesignNode } from './model'
import { shortcutPreference } from './shortcut-preference'
import { CpuStage, createCpuStageDiagnostics } from './cpu-stage-diagnostics'
import { Graph } from './kernel/graph'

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
  editor = new Editor(blank()); editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount()); editor.dispose(); dom.window.close()
  vi.unstubAllGlobals(); vi.restoreAllMocks(); expect(errors).toEqual([])
})
const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!

function scene(count = 40) {
  const doc = blank('release task attribution')
  const board = node('frame', 0, 0, 1200, 900); board.name = 'Board'
  const leaves: DesignNode[] = []
  for (let i = 0; i < count; i++) {
    const leaf = node('rectangle', 20 + (i % 8) * 60, 20 + Math.floor(i / 8) * 60, 40, 30)
    leaves.push(leaf); doc.nodes[leaf.id] = leaf
  }
  board.children = leaves.map(n => n.id); doc.nodes[board.id] = board
  const mover = node('rectangle', 1500, 400, 120, 80); mover.name = 'Mover'
  doc.nodes[mover.id] = mover
  doc.pages[0].children = [board.id, mover.id]
  return { doc, board, leaves, mover }
}

type ProfilerRow = { id: string; count: number; duration: number }
type ReleaseCounters = {
  setCalls: number; notifications: number; listenerInvocations: number
  kernelLayout: number; shareDocument: number; validateStructure: number
  applyOps: number; dropIndex: number
  spans: { stage: number; count: number; durationMs: number }[]
  reactCommits: ProfilerRow[]
}

async function renderScene(count = 40, initialView: { x: number; y: number; zoom: number } = { x: 0, y: 0, zoom: 1 }) {
  const parts = scene(count)
  editor.load(parts.doc); editor.set({ view: initialView, snap: false, snapPixels: false })
  // Tag every subscriber (React and non-React) with an invocation counter.
  let listenerSerial = 0
  let notificationsTotal = 0
  const listenerCounts = new Map<number, number>()
  const originalSubscribe = editor.subscribe.bind(editor)
  editor.subscribe = (fn: () => void) => {
    const tag = ++listenerSerial
    return originalSubscribe(() => { notificationsTotal++; listenerCounts.set(tag, (listenerCounts.get(tag) ?? 0) + 1); fn() })
  }
  const reactCommits: ProfilerRow[] = []
  let inRelease = false
  const onRender = (id: string, _phase: string, actualDuration: number) => {
    if (!inRelease) return
    const row = reactCommits.find(row => row.id === id)
    if (row) { row.count++; row.duration += actualDuration } else reactCommits.push({ id, count: 1, duration: actualDuration })
  }
  const withProfilers = process.env.RELEASE_TASK_PROFILERS === '1'
  await act(async () => {
    root.render(withProfilers ? <>
      <Profiler id="Canvas" onRender={onRender}><Canvas editor={editor} /></Profiler>
      <Profiler id="Layers" onRender={onRender}><Layers editor={editor} section="layers" onSection={() => {}} /></Profiler>
      <Profiler id="PageList" onRender={onRender}><PageList editor={editor} onRename={() => {}} /></Profiler>
    </> : <Canvas editor={editor} />)
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  host().focus()
  return {
    ...parts,
    listenerCounts,
    reactCommits,
    // The authored base the gesture started from (undo restores it, not the
    // last published preview).
    authoredBase: editor.state.doc,
    notificationsTotal: () => notificationsTotal,
    markRelease: (value: boolean) => { inRelease = value },
    listenerTotal: () => listenerSerial,
  }
}

let currentScene: Awaited<ReturnType<typeof renderScene>> | null = null

function pointer(type: string, x: number, y: number, options: MouseEventInit = {}, target: Element = host(), pointerId = 7) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options })
  Object.defineProperties(event, { pointerId: { value: pointerId }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event); return event
}

async function flushFrames(at = 0) {
  await act(async () => { for (const [id, fn] of [...frames]) { frames.delete(id); fn(at) } })
}

/** Instruments exactly one synchronous release task: `work` must dispatch the
 * pointerup synchronously so every set()/listener/kernel call stays inside. */
async function attributeRelease(work: () => void): Promise<ReleaseCounters> {
  const scene = currentScene!
  // `setState` is the single mutation funnel (public set() delegates to it and
  // commit paths call it directly), so this counts every editor.set() call.
  const setSpy = vi.spyOn(editor as unknown as { setState: (patch: unknown) => void }, 'setState')
  let notifications = 0
  const unsubscribe = editor.subscribe(() => { notifications++ })
  const layoutSpy = vi.spyOn(pickingModule, 'kernelLayout')
  const shareSpy = vi.spyOn(documentPatchModule, 'shareDocument')
  const validateSpy = vi.spyOn(modelModule, 'validateStructure')
  const applyOpsSpy = vi.spyOn(Graph.prototype, 'applyOps')
  const dropIndexSpy = vi.spyOn(dropModule, 'createCanvasDropIndex')
  const spans = new Map<number, { stage: number; count: number; durationMs: number }>()
  const scope = createCpuStageDiagnostics(true, fields => {
    if (fields.cpuPhase !== 2 || fields.cpuStageCode === undefined) return
    const row = spans.get(fields.cpuStageCode) ?? { stage: fields.cpuStageCode, count: 0, durationMs: 0 }
    row.count++; row.durationMs += fields.cpuDurationMs ?? 0
    spans.set(fields.cpuStageCode, row)
  })
  scene.markRelease(true)
  const listenerBaseline = new Map(scene.listenerCounts)
  try {
    await act(async () => {
      scope.run(CpuStage.pointerUp, () => { work() })
      await Promise.resolve()
    })
  } finally {
    scene.markRelease(false)
  }
  // Read every count before mocks are restored (mockRestore resets calls).
  const counts = {
    setCalls: setSpy.mock.calls.length,
    kernelLayout: layoutSpy.mock.calls.length,
    shareDocument: shareSpy.mock.calls.length,
    validateStructure: validateSpy.mock.calls.length,
    applyOps: applyOpsSpy.mock.calls.length,
    dropIndex: dropIndexSpy.mock.calls.length,
  }
  unsubscribe()
  setSpy.mockRestore(); layoutSpy.mockRestore(); shareSpy.mockRestore()
  validateSpy.mockRestore(); applyOpsSpy.mockRestore(); dropIndexSpy.mockRestore()
  let listenerInvocations = 0
  for (const [tag, count] of scene.listenerCounts) listenerInvocations += count - (listenerBaseline.get(tag) ?? 0)
  return {
    ...counts,
    notifications, listenerInvocations,
    spans: [...spans.values()].sort((a, b) => a.stage - b.stage),
    reactCommits: scene.reactCommits,
  }
}

// Resolved module namespaces so engine-internal imports can be observed.
const modelModule = await import('./model')
const pickingModule = await import('./kernel/picking')
const documentPatchModule = await import('./document-patch')
const dropModule = await import('./canvas-drop')

const report = (label: string, data: ReleaseCounters & Record<string, unknown>) => {
  const { reactCommits, ...rest } = data
  console.info('RELEASE_TASK_METRIC', JSON.stringify({
    label,
    ...rest,
    reactCommits: reactCommits.map(row => ({ id: row.id, count: row.count, ms: Math.round(row.duration * 100) / 100 })),
  }))
}

async function expectUndoRestores(before: typeof editor.state.doc) {
  await act(async () => editor.undo())
  if (!deepEqual(editor.state.doc, before)) {
    const keys = new Set([...Object.keys(before), ...Object.keys(editor.state.doc)])
    const diff: Record<string, [unknown, unknown]> = {}
    for (const key of keys) if (!deepEqual((before as never as Record<string, unknown>)[key], (editor.state.doc as never as Record<string, unknown>)[key])) diff[key] = [(before as never as Record<string, unknown>)[key], (editor.state.doc as never as Record<string, unknown>)[key]]
    console.info('UNDO_DIFF', JSON.stringify(diff, (_k, v) => typeof v === 'object' && v !== null && Object.keys(v).length > 12 ? `<${Object.keys(v).length} keys>` : v))
  }
  expect(editor.state.doc).toEqual(before)
}
const deepEqual = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

async function beginMove(target: { x: number; y: number }) {
  await act(async () => editor.select([currentScene!.mover.id]))
  await act(async () => pointer('pointerdown', target.x, target.y))
  expect(editor.interactionActive).toBe(true)
}

/** Release-task ceiling measured on this tree (jsdom, 40 nodes): the release
 * flush publishes the final preview once and the commit publishes once, so a
 * release task performs at most two state writes and two broadcasts, and a
 * receipt-matched release never rebuilds the gesture drop index. Panels
 * therefore thaw exactly once per release; the remaining cost is history and
 * op-sync (CpuStage commitHistory + historyApply), not notification fan-out. */
function expectReleaseCeiling(attribution: ReleaseCounters) {
  expect(attribution.setCalls).toBeLessThanOrEqual(2)
  expect(attribution.notifications).toBeLessThanOrEqual(attribution.setCalls)
  expect(attribution.dropIndex).toBe(0)
}

test('plain page-level move release: task attribution', async () => {
  // Pan camera so mover (world 1500..1620) starts well inside the 1000px viewport (clientX 560..616),
  // avoiding unintended right-edge autoscroll during normal drag attribution (#5055).
  const scene = await renderScene(40, { x: -1000, y: 0, zoom: 1 }); currentScene = scene
  await beginMove({ x: 560, y: 440 })
  for (let i = 1; i <= 8; i++) { await act(async () => pointer('pointermove', 560 + i * 6, 440 + i * 3)); await flushFrames() }
  const notificationsBeforeRelease = scene.notificationsTotal()
  const attribution = await attributeRelease(() => pointer('pointerup', 616, 464))
  expect(editor.interactionActive).toBe(false)
  expect(editor.state.doc).not.toBe(scene.authoredBase)
  expect(editor.state.view.x).toBe(-1000)
  expect(editor.state.doc.nodes[scene.mover.id].transform).toEqual([1, 0, 0, 1, 1556, 424])
  report('plain-move', { ...attribution, listeners: scene.listenerTotal(), notificationsDuringDrag: notificationsBeforeRelease })
  expectReleaseCeiling(attribution)
  await expectUndoRestores(scene.authoredBase)
})

test('release with changed modifiers (receipt mismatch): task attribution', async () => {
  const scene = await renderScene(40, { x: -1000, y: 0, zoom: 1 }); currentScene = scene
  await beginMove({ x: 560, y: 440 })
  for (let i = 1; i <= 8; i++) { await act(async () => pointer('pointermove', 560 + i * 6, 440 + i * 3)); await flushFrames() }
  const notificationsBeforeRelease = scene.notificationsTotal()
  const attribution = await attributeRelease(() => pointer('pointerup', 616, 464, { metaKey: true }))
  expect(editor.interactionActive).toBe(false)
  expect(editor.state.doc).not.toBe(scene.authoredBase)
  expect(editor.state.view.x).toBe(-1000)
  report('modifier-move', { ...attribution, listeners: scene.listenerTotal(), notificationsDuringDrag: notificationsBeforeRelease })
  expectReleaseCeiling(attribution)
  await expectUndoRestores(scene.authoredBase)
})

test('move into a frame release: task attribution', async () => {
  const scene = await renderScene(40, { x: -650, y: 0, zoom: 1 }); currentScene = scene
  await beginMove({ x: 910, y: 440 })
  // Move the rectangle from the page root into the board frame area while staying inside the 1000px viewport.
  for (let i = 1; i <= 8; i++) { await act(async () => pointer('pointermove', 910 - i * 90, 440)); await flushFrames() }
  const notificationsBeforeRelease = scene.notificationsTotal()
  const attribution = await attributeRelease(() => pointer('pointerup', 190, 440))
  expect(editor.interactionActive).toBe(false)
  expect(editor.state.doc).not.toBe(scene.authoredBase)
  expect(editor.state.view.x).toBe(-650)
  expect(editor.state.doc.pages[0].children).not.toContain(scene.mover.id)
  report('frame-move', {
    ...attribution, listeners: scene.listenerTotal(), notificationsDuringDrag: notificationsBeforeRelease,
    moverReparented: !editor.state.doc.pages[0].children.includes(scene.mover.id),
  })
  expectReleaseCeiling(attribution)
  await expectUndoRestores(scene.authoredBase)
})

/** Option-held duplication is the release sequence with the most state
 * writes: the copy restart publishes during the gesture, and the release task
 * runs finish placement + commit (+ notice). Pins the broadcast count a
 * release task is allowed to produce. */
test('alt-drag duplication release: task attribution', async () => {
  const scene = await renderScene(40, { x: -1000, y: 0, zoom: 1 }); currentScene = scene
  await beginMove({ x: 560, y: 440 })
  for (let i = 1; i <= 4; i++) { await act(async () => pointer('pointermove', 560 + i * 6, 440 + i * 3)); await flushFrames() }
  // Hold Option mid-gesture: the duplication restart publishes the copy set.
  await act(async () => pointer('pointermove', 600, 470, { altKey: true })); await flushFrames()
  await act(async () => pointer('pointermove', 606, 473, { altKey: true })); await flushFrames()
  const notificationsBeforeRelease = scene.notificationsTotal()
  const attribution = await attributeRelease(() => pointer('pointerup', 612, 476, { altKey: true }))
  expect(editor.interactionActive).toBe(false)
  expect(editor.state.view.x).toBe(-1000)
  // The committed gesture keeps originals and adds one duplicated root.
  const pageChildren = editor.state.doc.pages[0].children
  expect(pageChildren.length).toBe(scene.doc.pages[0].children.length + 1)
  // Release-task broadcast contract: the release flush publishes the final
  // preview once and the commit publishes once. Panels already thaw exactly
  // once per release; a release path that starts broadcasting intermediate
  // states breaks this ceiling.
  expect(attribution.notifications).toBe(2)
  report('duplication-move', { ...attribution, listeners: scene.listenerTotal(), notificationsDuringDrag: notificationsBeforeRelease })
  expectReleaseCeiling(attribution)
  await expectUndoRestores(scene.authoredBase)
})

test('edge-autoscroll move release pans the camera and composes committed world position with viewport screen coordinates (#5055)', async () => {
  const scene = await renderScene(40, { x: -1000, y: 0, zoom: 1 }); currentScene = scene
  await beginMove({ x: 560, y: 440 })
  // Hold pointer near the right edge (> 1000 - 28) across several frames to drive edge autoscroll.
  await act(async () => pointer('pointermove', 995, 440))
  for (let i = 1; i <= 5; i++) await flushFrames(i * 16)
  await act(async () => pointer('pointerup', 995, 440))
  expect(editor.interactionActive).toBe(false)
  expect(editor.state.view.x).toBeLessThan(-1000)
  const mover = editor.state.doc.nodes[scene.mover.id]
  const screenCenterX = mover.transform[4] + mover.width / 2 + editor.state.view.x
  const screenCenterY = mover.transform[5] + mover.height / 2 + editor.state.view.y
  expect(screenCenterX).toBeCloseTo(995, 6)
  expect(screenCenterY).toBeCloseTo(440, 6)
  await expectUndoRestores(scene.authoredBase)
})
