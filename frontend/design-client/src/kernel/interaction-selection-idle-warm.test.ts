import { afterEach, expect, test, vi } from 'vitest'
import { blank, effect, node, paint, stroke, type DesignDocument } from '../model'
import { contoursToNetwork } from '../geometry'
import type { CanvasCamera } from '../canvas-camera'
import type { InteractionProps } from './interaction-layers'
import { InteractionRenderer } from './interaction-renderer'
import { KernelClient, type KernelOptions } from './client'
import { EXPERIMENTAL_OPT_IN_FLAGS } from './render-flag-policy'

const transport = vi.hoisted(() => ({ jobs: [] as any[], poses: [] as any[], released: [] as number[] }))
vi.mock('./client', () => ({ KernelClient: class {
  cancelPreview() {}
  dispose() {}
  stopResidentInteraction() {}
  settleResidentInteraction(...args: unknown[]) { transport.poses.push(['settle', ...args]) }
  moveResidentInteraction(...args: unknown[]) { transport.poses.push(args) }
  releasePresented(ids: number[]) { transport.released.push(...ids) }
  render(document: DesignDocument, options: KernelOptions, ...rest: any[]) {
    return new Promise((resolve, reject) => transport.jobs.push({ document, options, reject, signal: rest[6],
      resolve: (result = {}) => resolve({ bytes: new Uint8Array(options.width * options.height * 4), ...result }) }))
  }
} }))

type CandidateFlag =
  | 'VITE_DESIGN_TEXT_SELECTION_WARM'
  | 'VITE_DESIGN_VECTOR_SELECTION_WARM'
  | 'VITE_DESIGN_VIEWPORT_POSE_WARM'
  | 'VITE_DESIGN_OVERVIEW_WARM_AFTER_PRESENT'

// While a candidate is still strict opt-in, explicitly request `=1`. Once it
// is promoted default-on, clear any inherited environment value to exercise
// the default path; the dedicated tests cover the exact `'0'` negative control.
function enableFlag(name: CandidateFlag) {
  if ((EXPERIMENTAL_OPT_IN_FLAGS as readonly string[]).includes(name)) vi.stubEnv(name, '1')
  else vi.stubEnv(name, undefined)
}
function disableFlag(name: CandidateFlag) { vi.stubEnv(name, '0') }

const owners: InteractionRenderer[] = []
afterEach(() => {
  owners.splice(0).forEach(owner => owner.dispose())
  transport.jobs.length = transport.poses.length = transport.released.length = 0
  vi.useRealTimers(); vi.unstubAllEnvs()
})

type LeafKind = 'text' | 'vector' | 'inner-shadow'

function fixture(kind: LeafKind = 'text', opts: {
  allowIdleWarm?: boolean; shared?: boolean; pageChild?: boolean; zoom?: number; dpr?: number; secondLeaf?: boolean
} = {}) {
  vi.useFakeTimers()
  const document = blank(kind), root = node('frame', 0, 0, 400, 300)
  root.clip = false; root.blend = 'normal'
  let leaf: ReturnType<typeof node>
  if (kind === 'text') {
    leaf = node('text', 80, 90, 160, 48)
    leaf.text = 'Idle warm'; leaf.fontSize = 24
    leaf.strokes = []; leaf.fills = [paint('#123456')]; leaf.effects = []
  } else if (kind === 'vector') {
    leaf = node('vector', 80, 90, 120, 70)
    leaf.network = contoursToNetwork([[{ x: 0, y: 0 }, { x: 120, y: 0 }, { x: 60, y: 70 }]])
    leaf.fills = []; leaf.strokes = [stroke('#123456', 3)]; leaf.effects = []
  } else {
    leaf = node('vector', 80, 90, 80, 56)
    leaf.network = contoursToNetwork([[{ x: 0, y: 0 }, { x: 80, y: 0 }, { x: 80, y: 56 }, { x: 0, y: 56 }]])
    leaf.fills = [paint('#227755')]; leaf.strokes = []; leaf.effects = [effect('inner-shadow')]
  }
  document.nodes[root.id] = root; document.nodes[leaf.id] = leaf
  if (kind === 'inner-shadow') {
    const mask = node('rectangle', 0, 0, 400, 300)
    mask.mask = true; mask.maskType = 'shape'
    document.nodes[mask.id] = mask; root.children = [mask.id, leaf.id]
  } else root.children = [leaf.id]
  let other: ReturnType<typeof node> | undefined
  if (opts.secondLeaf) {
    other = node('text', 80, 160, 100, 30); other.text = 'Second'; other.fontSize = 16
    other.strokes = []; other.fills = [paint('#654321')]; other.effects = []
    root.children.push(other.id); document.nodes[other.id] = other
  }
  document.pages[0].children = opts.pageChild ? [leaf.id] : [root.id]
  const owner = new InteractionRenderer(vi.fn(), opts.shared === false ? undefined : new KernelClient(), opts.allowIdleWarm !== false)
  owners.push(owner)
  const props: InteractionProps = { document, selection: [leaf.id], active: false, epoch: 1,
    control: { current: null }, onReady: vi.fn() }
  const view: CanvasCamera = { x: 0, y: 0, zoom: opts.zoom ?? 0.5 }
  const dpr = opts.dpr ?? 2
  const size = { width: 400, height: 300 }
  const prepare = (settled: DesignDocument | undefined, next: InteractionProps = props,
    camera: CanvasCamera = view, profile: KernelOptions['rasterProfile'] = 'analytic',
    backend: 'webgpu' | 'auto' | 'cpu' = 'webgpu', nextDpr = dpr) =>
    owner.prepare(next, document.pages[0].id, camera, nextDpr, profile, backend, settled, size)
  const move = () => owner.control.apply(document, { [leaf.id]: { transform: [1, 0, 0, 1, 92, 90] } })
  const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }
  return { owner, document, root, leaf, other, props, view, size, dpr, prepare, move, flush }
}

function innerShadowFixture() {
  const f = fixture('inner-shadow', { zoom: 2 })
  // Center the 80x56 leaf (world center 120,118) in the 400x300 viewport at zoom 2.
  const camera: CanvasCamera = { x: 200 - 120 * 2, y: 150 - 118 * 2, zoom: 2 }
  const empty: InteractionProps = { ...f.props, selection: [] }
  const other = node('rectangle', 250, 40, 30, 30)
  other.visible = false
  f.document.nodes[other.id] = other
  return { ...f, camera, empty, other }
}

test.each(['text', 'vector'] as const)('%s selection warms once in idle, stays hidden, and feeds the first gesture', async kind => {
  const f = fixture(kind)
  enableFlag(kind === 'text' ? 'VITE_DESIGN_TEXT_SELECTION_WARM' : 'VITE_DESIGN_VECTOR_SELECTION_WARM')
  const original = JSON.stringify(f.document)
  f.prepare(f.document)
  await vi.advanceTimersByTimeAsync(1)
  expect(transport.jobs).toHaveLength(1)
  const job = transport.jobs[0]
  expect(job.options).toMatchObject({ rasterProfile: 'analytic', livePreview: true, renderIntent: 'preview',
    interactionChannel: true, interactionSelection: [f.leaf.id] })
  expect(job.document).toBe(f.document)
  expect(f.owner.control.isActive()).toBe(false)
  expect(f.owner.items(f.view)).toBeNull()
  expect(f.owner.presentedInput.sequence).toBe(0)
  expect(f.owner.moves).toBe(0)
  expect(f.owner.samples).toBe(0)
  expect(JSON.stringify(f.document)).toBe(original)
  expect(f.props.selection).toEqual([f.leaf.id])

  job.resolve({ gpuTile: 911, residentInteraction: true }); await f.flush()
  expect(f.owner.ready).toBe(true); expect(f.owner.samples).toBe(1)
  expect(f.owner.control.isActive()).toBe(false)
  expect(f.owner.items(f.view)).toBeNull()
  expect(f.owner.presentedInput.sequence).toBe(0)
  expect(f.owner.moves).toBe(0)
  for (let i = 0; i < 3; i++) { f.prepare(f.document); await vi.advanceTimersByTimeAsync(500) }
  expect(transport.jobs).toHaveLength(1)
  expect(f.move()).not.toBeNull()
  expect(transport.poses).toHaveLength(1)
  expect(transport.poses[0][0]).toBe(911)
  expect(transport.jobs).toHaveLength(1)
})

test.each(['text', 'vector'] as const)('%s selection warm has an exact "0" kill switch and declines ineligible states', async kind => {
  const flag: CandidateFlag = kind === 'text' ? 'VITE_DESIGN_TEXT_SELECTION_WARM' : 'VITE_DESIGN_VECTOR_SELECTION_WARM'
  const enabled = () => enableFlag(flag)
  const cases: { name: string; setup: () => ReturnType<typeof fixture>; run?: (f: ReturnType<typeof fixture>) => void }[] = [
    { name: 'kill switch', setup: () => { disableFlag(flag); return fixture(kind) } },
    { name: 'high device zoom', setup: () => { enabled(); return fixture(kind, { zoom: 1, dpr: 2 }) } },
    { name: 'visible effect', setup: () => { enabled(); const f = fixture(kind); f.leaf.effects = [effect('shadow')]; return f } },
    { name: 'page child selection', setup: () => { enabled(); const f = fixture(kind, { pageChild: true }); f.leaf.blend = 'multiply'; return f } },
    { name: 'multiple selection', setup: () => { enabled(); const f = fixture(kind, { secondLeaf: true }); f.props.selection = [f.leaf.id, f.other!.id]; return f } },
    { name: 'no idle permission', setup: () => { enabled(); return fixture(kind, { allowIdleWarm: false }) } },
    { name: 'no shared client', setup: () => { enabled(); return fixture(kind, { shared: false }) } },
    { name: 'non-analytic profile', setup: () => { enabled(); return fixture(kind) }, run: f => f.prepare(f.document, f.props, f.view, 'figmaSubpixel') },
    { name: 'non-gpu backend', setup: () => { enabled(); return fixture(kind) }, run: f => f.prepare(f.document, f.props, f.view, 'analytic', 'cpu') },
    { name: 'navigating', setup: () => { enabled(); const f = fixture(kind); f.props.navigating = true; return f } },
    { name: 'unsettled canvas', setup: () => { enabled(); return fixture(kind) }, run: f => f.prepare(undefined) },
    { name: 'error state', setup: () => { enabled(); return fixture(kind) },
      run: f => { f.prepare(f.document); f.owner.error = 'device failure' } },
  ]
  for (const item of cases) {
    transport.jobs.length = 0
    const f = item.setup()
    if (item.run) item.run(f); else f.prepare(f.document)
    await vi.advanceTimersByTimeAsync(200)
    expect(transport.jobs, item.name).toHaveLength(0)
    f.owner.dispose()
    vi.unstubAllEnvs()
    transport.jobs.length = 0
  }
})

function installDesktopBridge(platform: string) {
  vi.stubGlobal('window', { coreDesktop: { version: 1, platform } })
}

test.each([false, true])('text translation only queues a terminal pose for axis-aligned glyphs, rotated %s', async rotated => {
  installDesktopBridge('win32')
  try {
    const f = fixture('text', { zoom: 1.35, dpr: 1.5 })
    if (rotated) f.leaf.transform = [.8, .6, -.6, .8, 80, 90]
    f.prepare(f.document, { ...f.props, active: true })
    transport.jobs[0].resolve({ gpuTile: 917, residentInteraction: true })
    await f.flush()
    expect(f.owner.ready).toBe(true)
    const transform: typeof f.leaf.transform = [...f.leaf.transform]
    transform[4] += 12
    const committed = { ...f.document, nodes: { ...f.document.nodes, [f.leaf.id]: { ...f.leaf, transform } } }
    expect(f.owner.control.apply(f.document, { [f.leaf.id]: { transform } })).not.toBeNull()
    const before = transport.poses.length
    f.owner.control.releaseInput?.('move')
    expect(transport.poses.length - before).toBe(rotated ? 0 : 1)
    f.owner.control.end(committed)
    expect(transport.poses.length - before).toBe(rotated ? 0 : 2)
    expect(transport.jobs).toHaveLength(1)
  } finally { vi.unstubAllGlobals() }
})

test.each([false, true])('release during a text handoff uses the committed transform, rotated %s', async rotated => {
  installDesktopBridge('win32')
  try {
    const f = fixture('text', { zoom: 1.35, dpr: 1.5 })
    f.prepare(f.document, { ...f.props, active: true })
    transport.jobs[0].resolve({ gpuTile: 918, residentInteraction: true })
    await f.flush()
    expect(f.move()).not.toBeNull()
    const transform: typeof f.leaf.transform = rotated ? [.8, .6, -.6, .8, 92, 90] : [1, 0, 0, 1, 92, 90]
    const committed = { ...f.document, nodes: { ...f.document.nodes, [f.leaf.id]: { ...f.leaf, transform } } }
    // Model a materialized handoff with the worker already active for
    // the next input but the previous axis-aligned plan still on screen.
    Object.assign(f.owner, { latestPatch: undefined, latestCandidate: committed, liveAuthored: committed })
    const before = transport.poses.length
    f.owner.control.releaseInput?.('move')
    expect(transport.poses.length - before).toBe(rotated ? 0 : 1)
  } finally { vi.unstubAllGlobals() }
})

test('Windows magnified text leaves the worker available for the next input', async () => {
  installDesktopBridge('win32')
  try {
    const f = fixture('text', { zoom: 4, dpr: 1.5 })
    f.prepare(f.document, { ...f.props, figmaBoardPreview: false })
    await vi.advanceTimersByTimeAsync(900)
    expect(transport.jobs).toHaveLength(0)
  } finally { vi.unstubAllGlobals() }
})

test.each([['win32', false, false], ['win32', true, false], ['darwin', false, true]] as const)(
  'Windows backdrop releases use canvas tiles in either workspace mode (%s, %s)', async (host, figmaBoardPreview, terminal) => {
    installDesktopBridge(host)
    try {
      const f = fixture('vector', { zoom: 1.35, dpr: 1.5 })
      f.leaf.effects = [effect('background-blur')]
      f.prepare(f.document, { ...f.props, active: true, figmaBoardPreview })
      const job = transport.jobs[0]
      job.resolve({ gpuTile: 919, residentInteraction: true })
      await f.flush()
      expect(f.owner.ready).toBe(true)
      const transform: typeof f.leaf.transform = [1, 0, 0, 1, 92, 90]
      const committed = { ...f.document, nodes: { ...f.document.nodes, [f.leaf.id]: { ...f.leaf, transform } } }
      expect(f.move()).not.toBeNull()
      const before = transport.poses.length
      f.owner.control.releaseInput?.('move')
      expect(transport.poses.length - before).toBe(terminal ? 1 : 0)
      f.owner.control.end(committed)
      expect(transport.poses.length - before).toBe(terminal ? 2 : 0)
      expect(transport.jobs).toHaveLength(1)
    } finally { vi.unstubAllGlobals() }
  })

test.each([
  [false, 4, 'background-blur', 0], [false, 1, 'background-blur', 0],
  [false, 1.34801136363636, 'background-blur', 0], [true, 1, 'background-blur', 1],
  [true, 4, 'background-blur', 1], [false, 4, 'gaussian-blur', 1],
] as const)('Windows blur standby respects Sketch viewport (%s, %i, %s)', async (figmaBoardPreview, zoom, kind, count) => {
  installDesktopBridge('win32')
  try {
    const f = fixture('vector', { zoom, dpr: 1.5 })
    f.leaf.effects = [effect(kind)]
    f.prepare(f.document, { ...f.props, figmaBoardPreview })
    await vi.advanceTimersByTimeAsync(900)
    expect(transport.jobs).toHaveLength(count)
  } finally { vi.unstubAllGlobals() }
})

test.each([
  ['win32', 2, true, 1], ['win32', 2, false, 0], ['darwin', 2, true, 0], ['win32', 7, true, 0],
] as const)('Windows blur capture respects host, density and idle ownership (%s, %i, %s)', async (platform, dpr, idle, count) => {
  installDesktopBridge(platform)
  try {
    const f = fixture('vector', { dpr, allowIdleWarm: idle })
    f.leaf.effects = [effect('background-blur')]
    f.prepare(f.document)
    await vi.advanceTimersByTimeAsync(1)
    f.prepare(f.document)
    await vi.advanceTimersByTimeAsync(1)
    expect(transport.jobs).toHaveLength(count)
    expect(f.owner.control.isActive()).toBe(false)
  } finally { vi.unstubAllGlobals() }
})

test.each([
  ['win32', 'background-blur', true], ['win32', 'gaussian-blur', false],
] as const)('magnified %s %s limits only backdrop warmup to the exact viewport', async (platform, kind, clipped) => {
  installDesktopBridge(platform)
  try {
    const f = fixture('vector', { zoom: 6, dpr: 1.5 })
    f.leaf.effects = [effect(kind)]
    const camera = { x: -640.25, y: -600.5, zoom: 6 }
    f.prepare(f.document, f.props, camera)
    await vi.advanceTimersByTimeAsync(1)
    expect(transport.jobs).toHaveLength(1)
    const { options } = transport.jobs[0]
    expect(options.view.zoom).toBe(camera.zoom * f.dpr)
    expect(options.interactionClippedBoard).toBeUndefined()
    expect(!!options.interactionClippedIdleCapture).toBe(clipped)
    if (clipped) {
      const output = { x: options.view.x - camera.x * f.dpr, y: options.view.y - camera.y * f.dpr,
        w: f.size.width * f.dpr, h: f.size.height * f.dpr }
      expect(options.captureViewport).toEqual(output)
      expect(options.interactionWindow).toEqual(output)
      expect(options.interactionWindowFixed).toBe(true)
      expect([options.width, options.height]).toEqual([output.w, output.h])
    }
  } finally { vi.unstubAllGlobals() }
})

test('evidence effects never warm, but hidden effects remain eligible', async () => {
  enableFlag('VITE_DESIGN_TEXT_SELECTION_WARM')
  const hidden = fixture('text')
  hidden.leaf.effects = [{ ...effect('shadow'), visible: false }]
  hidden.prepare(hidden.document); await vi.advanceTimersByTimeAsync(1)
  expect(transport.jobs).toHaveLength(1)
  transport.jobs.length = 0
  const visible = fixture('text')
  visible.leaf.effects = [{ ...effect('shadow'), visible: true }]
  visible.prepare(visible.document); await vi.advanceTimersByTimeAsync(200)
  expect(transport.jobs).toHaveLength(0)
})

test('text selection warm ignores overview readiness, while vector warm waits for a matching presented overview', async () => {
  enableFlag('VITE_DESIGN_OVERVIEW_WARM_AFTER_PRESENT')
  enableFlag('VITE_DESIGN_VECTOR_SELECTION_WARM')
  enableFlag('VITE_DESIGN_TEXT_SELECTION_WARM')
  // Text warm does not need an overview acknowledgement.
  const text = fixture('text')
  text.prepare(text.document); await vi.advanceTimersByTimeAsync(1)
  expect(transport.jobs).toHaveLength(1)
  transport.jobs.length = 0

  // Vector warm waits for the matching non-preview overview acknowledgement.
  const vector = fixture('vector')
  vector.prepare(vector.document); await vi.advanceTimersByTimeAsync(200)
  expect(transport.jobs).toHaveLength(0)
  const ack = { document: vector.document, pageId: vector.document.pages[0].id, epoch: 1,
    view: vector.view, width: vector.size.width, height: vector.size.height, dpr: vector.dpr }
  for (const wrong of [
    { ...ack, width: ack.width + 1 },
    { ...ack, view: { ...ack.view, x: ack.view.x + 1 } },
    { ...ack, epoch: 2 },
    { ...ack, pageId: 'another-page' },
  ]) {
    vector.owner.acknowledgeOverview(wrong)
    await vi.advanceTimersByTimeAsync(200)
    expect(transport.jobs, JSON.stringify(wrong)).toHaveLength(0)
  }
  vector.owner.acknowledgeOverview(ack)
  await vi.advanceTimersByTimeAsync(1)
  expect(transport.jobs).toHaveLength(1)

  // A high-density viewport cannot acknowledge or warm the low-zoom leaf.
  transport.jobs.length = 0
  const high = fixture('vector', { zoom: 1, dpr: 2 })
  high.prepare(high.document); await vi.advanceTimersByTimeAsync(200)
  high.owner.acknowledgeOverview({ ...ack, document: high.document, view: high.view, dpr: high.dpr })
  await vi.advanceTimersByTimeAsync(200)
  expect(transport.jobs).toHaveLength(0)

  // Changing the document invalidates an earlier overview acknowledgement.
  const changed = fixture('vector')
  changed.prepare(changed.document); await vi.advanceTimersByTimeAsync(1)
  changed.owner.acknowledgeOverview({ ...ack, document: changed.document, pageId: changed.document.pages[0].id,
    view: changed.view, width: changed.size.width, height: changed.size.height, dpr: changed.dpr })
  await vi.advanceTimersByTimeAsync(1)
  expect(transport.jobs).toHaveLength(1)
  const nextDocument: DesignDocument = { ...changed.document, nodes: { ...changed.document.nodes,
    [changed.leaf.id]: { ...changed.leaf, opacity: 0.9 } } }
  changed.prepare(undefined, { ...changed.props, document: nextDocument })
  await vi.advanceTimersByTimeAsync(200)
  changed.prepare(undefined, { ...changed.props, document: nextDocument })
  await vi.advanceTimersByTimeAsync(200)
  expect(transport.jobs).toHaveLength(1)
})

test('with the overview warm flag off or killed, vector warm does not wait for an overview acknowledgement', async () => {
  for (const overviewValue of ['0', undefined] as const) {
    transport.jobs.length = 0; vi.unstubAllEnvs()
    vi.stubEnv('VITE_DESIGN_OVERVIEW_WARM_AFTER_PRESENT', overviewValue)
    enableFlag('VITE_DESIGN_VECTOR_SELECTION_WARM')
    const f = fixture('vector')
    f.prepare(f.document); await vi.advanceTimersByTimeAsync(1)
    expect(transport.jobs, String(overviewValue)).toHaveLength(1)
    // The acknowledgement entry point is a no-op while its flag is off.
    f.owner.acknowledgeOverview({ document: f.document, pageId: f.document.pages[0].id, epoch: 1,
      view: f.view, width: f.size.width, height: f.size.height, dpr: f.dpr })
    await vi.advanceTimersByTimeAsync(200)
    expect(transport.jobs, String(overviewValue)).toHaveLength(1)
    f.owner.dispose()
  }
})

test('an optional leaf warm failure is absorbed once per context and a new context can retry', async () => {
  enableFlag('VITE_DESIGN_TEXT_SELECTION_WARM')
  const f = fixture('text')
  f.prepare(f.document); await vi.advanceTimersByTimeAsync(1)
  expect(transport.jobs).toHaveLength(1)
  transport.jobs[0].reject(Error('Optional capture unavailable')); await f.flush()
  expect(f.owner.error).toBe('')
  expect((f.owner as any).idleWarmFailed).toBeDefined()
  f.prepare(f.document); await vi.advanceTimersByTimeAsync(1000)
  expect(transport.jobs).toHaveLength(1)
  const changed = { ...f.view, x: 8 }
  f.prepare(undefined, f.props, changed); await vi.advanceTimersByTimeAsync(100)
  f.prepare(f.document, f.props, changed); await vi.advanceTimersByTimeAsync(1)
  expect(transport.jobs).toHaveLength(2)
  transport.jobs[1].resolve({ gpuTile: 912, residentInteraction: true }); await f.flush()
  expect(f.owner.ready).toBe(true)
})

test('a real device failure in a leaf warm is not hidden as optional idle work', async () => {
  enableFlag('VITE_DESIGN_TEXT_SELECTION_WARM')
  const f = fixture('text')
  f.prepare(f.document); await vi.advanceTimersByTimeAsync(1)
  transport.jobs[0].reject(Error('WebGPU 设备已丢失')); await f.flush()
  expect(f.owner.error).toContain('设备已丢失')
})

test.each(['camera', 'document', 'selection', 'epoch', 'ready', 'dispose'] as const)(
  'leaf selection warm retires on %s and late pixels never publish', async change => {
    enableFlag('VITE_DESIGN_TEXT_SELECTION_WARM')
    const f = fixture('text')
    f.prepare(f.document); await vi.advanceTimersByTimeAsync(1)
    const warm = transport.jobs[0]
    if (change === 'camera') f.prepare(undefined, f.props, { ...f.view, x: 8 })
    if (change === 'document') f.prepare(undefined, { ...f.props,
      document: { ...f.document, nodes: { ...f.document.nodes, [f.leaf.id]: { ...f.leaf, opacity: 0.5 } } } })
    if (change === 'selection') f.prepare(undefined, { ...f.props, selection: [] })
    if (change === 'epoch') f.prepare(undefined, { ...f.props, epoch: 2 })
    if (change === 'ready') f.owner.prepare(undefined, f.document.pages[0].id, f.view, f.dpr, 'analytic', 'webgpu')
    if (change === 'dispose') f.owner.dispose()
    expect(warm.signal.aborted).toBe(true)
    warm.resolve({ gpuTile: 913, residentInteraction: true }); await f.flush()
    expect(transport.released).toContain(913)
    expect(f.owner.ready).toBe(false)
    expect(f.owner.items(f.view)).toBeNull()
    await vi.advanceTimersByTimeAsync(1000)
    expect(transport.jobs).toHaveLength(1)
  })

test('a real gesture before the leaf idle timer fires captures immediately without a delayed duplicate', async () => {
  enableFlag('VITE_DESIGN_TEXT_SELECTION_WARM')
  const f = fixture('text')
  f.prepare(f.document)
  expect(f.move()).not.toBeNull()
  await vi.advanceTimersByTimeAsync(1000)
  expect(transport.jobs).toHaveLength(1)
  expect(transport.jobs[0].options.interactionSelection).toEqual([f.leaf.id])
  expect(f.owner.moves).toBe(1)
  expect(f.owner.samples).toBe(0)
})

test.each(['text', 'vector'] as const)('%s idle warming never delays or duplicates an active gesture capture', async kind => {
  enableFlag(kind === 'text' ? 'VITE_DESIGN_TEXT_SELECTION_WARM' : 'VITE_DESIGN_VECTOR_SELECTION_WARM')
  const f = fixture(kind)
  f.prepare(f.document)
  f.prepare(f.document, { ...f.props, active: true, gestureKind: 'move' })
  await vi.advanceTimersByTimeAsync(1000)
  expect(transport.jobs).toHaveLength(1)
  expect(transport.jobs[0].options.interactionLocalIdleCapture).toBeUndefined()
  expect(f.owner.control.isActive()).toBe(true)
  transport.jobs[0].resolve({ gpuTile: 914, residentInteraction: true }); await f.flush()
  await vi.advanceTimersByTimeAsync(1000)
  expect(transport.jobs).toHaveLength(1)
})

test.each(['text', 'vector'] as const)('%s undo restore handoff warms the restored leaf only when its warm flag is enabled', async kind => {
  const flag: CandidateFlag = kind === 'text' ? 'VITE_DESIGN_TEXT_SELECTION_WARM' : 'VITE_DESIGN_VECTOR_SELECTION_WARM'
  for (const mode of ['enabled', 'kill-switch'] as const) {
    transport.jobs.length = 0; transport.poses.length = 0; transport.released.length = 0; vi.unstubAllEnvs()
    const f = fixture(kind)
    enableFlag(flag)
    f.prepare(f.document); await vi.advanceTimersByTimeAsync(1)
    expect(transport.jobs).toHaveLength(1)
    transport.jobs[0].resolve({ gpuTile: 920, residentInteraction: true }); await f.flush()
    expect(f.owner.ready).toBe(true)
    const moved = [1, 0, 0, 1, 92, 90] as [number, number, number, number, number, number]
    const committed: DesignDocument = { ...f.document, nodes: { ...f.document.nodes,
      [f.leaf.id]: { ...f.leaf, transform: moved } } }
    expect(f.owner.control.apply(f.document, { [f.leaf.id]: { transform: moved } })).not.toBeNull()
    f.owner.control.end(committed)
    expect((f.owner as any).handoff).toBeDefined()
    f.prepare(committed, { ...f.props, document: committed }); await f.flush()
    expect((f.owner as any).handoff?.settled).toBe(true)
    if (mode === 'kill-switch') disableFlag(flag)
    f.prepare(f.document, f.props)
    await vi.advanceTimersByTimeAsync(1)
    if (mode === 'enabled') {
      expect(transport.jobs).toHaveLength(2)
      expect((f.owner as any).handoff).toBeUndefined()
      expect(transport.jobs[1].options).toMatchObject({ renderIntent: 'preview', livePreview: true,
        interactionSelection: [f.leaf.id] })
      transport.jobs[1].resolve({ gpuTile: 921, residentInteraction: true }); await f.flush()
      expect(f.owner.ready).toBe(true)
      expect(f.owner.control.isActive()).toBe(false)
      expect(f.owner.items(f.view)).toBeNull()
    } else {
      expect(transport.jobs).toHaveLength(1)
      expect((f.owner as any).handoff).toBeDefined()
    }
    f.owner.dispose()
    vi.unstubAllEnvs()
  }
})

test('viewport pose warm prepares a hidden standby selection with an exact "0" kill switch', async () => {
  enableFlag('VITE_DESIGN_VIEWPORT_POSE_WARM')
  const f = innerShadowFixture()
  const original = JSON.stringify(f.document)
  f.prepare(undefined, f.empty, f.camera, 'analytic')
  await vi.advanceTimersByTimeAsync(1)
  expect(transport.jobs).toHaveLength(1)
  const job = transport.jobs[0]
  expect(job.options).toMatchObject({ interactionSelection: [f.leaf.id], interactionLocalIdleCapture: true,
    renderIntent: 'preview', livePreview: true, rasterProfile: 'analytic' })
  expect(f.empty.selection).toEqual([])
  expect(f.props.selection).toEqual([f.leaf.id])
  expect(JSON.stringify(f.document)).toBe(original)
  expect(f.owner.control.isActive()).toBe(false)
  expect(f.owner.items(f.camera)).toBeNull()
  job.resolve({ gpuTile: 915, residentInteraction: true }); await f.flush()
  expect(f.owner.items(f.camera)).toBeNull()
  expect(f.owner.control.isActive()).toBe(false)
  expect(f.owner.presentedInput.sequence).toBe(0)
  expect(f.empty.selection).toEqual([])
  f.prepare(f.document, f.props, f.camera, 'analytic')
  expect(f.move()).not.toBeNull()
  expect(transport.poses[0][0]).toBe(915)
  expect(transport.jobs).toHaveLength(1)

  transport.jobs.length = 0; transport.poses.length = 0
  disableFlag('VITE_DESIGN_VIEWPORT_POSE_WARM')
  const off = innerShadowFixture()
  off.prepare(undefined, off.empty, off.camera, 'analytic')
  await vi.advanceTimersByTimeAsync(200)
  expect(transport.jobs).toHaveLength(0)
})

test('viewport pose warm prepares a hidden standby selection from a settled empty selection', async () => {
  enableFlag('VITE_DESIGN_VIEWPORT_POSE_WARM')
  const f = innerShadowFixture()
  f.prepare(f.document, f.empty, f.camera, 'analytic')
  await vi.advanceTimersByTimeAsync(1)
  expect(transport.jobs).toHaveLength(1)
  expect(transport.jobs[0].options).toMatchObject({ interactionSelection: [f.leaf.id],
    interactionLocalIdleCapture: true, renderIntent: 'preview' })
  expect(f.empty.selection).toEqual([])
  expect(f.owner.control.isActive()).toBe(false)
  expect(f.owner.items(f.camera)).toBeNull()
})

test('viewport pose warm declines ineligible geometry, camera and host states', async () => {
  type ViewportFixture = ReturnType<typeof fixture> & { camera: CanvasCamera; empty: InteractionProps }
  const cases: { name: string; setup: () => { f: ViewportFixture; camera?: CanvasCamera; profile?: KernelOptions['rasterProfile']; backend?: 'webgpu' | 'auto' | 'cpu' } }[] = [
    { name: 'low zoom', setup: () => { enableFlag('VITE_DESIGN_VIEWPORT_POSE_WARM'); const f = innerShadowFixture(); return { f, camera: { ...f.camera, zoom: 1.99 } } } },
    { name: 'no idle permission', setup: () => { enableFlag('VITE_DESIGN_VIEWPORT_POSE_WARM'); const f = fixture('inner-shadow', { zoom: 2, allowIdleWarm: false }); return { f: { ...f, camera: { x: -80, y: -100, zoom: 2 }, empty: { ...f.props, selection: [] } } } } },
    { name: 'no shared client', setup: () => { enableFlag('VITE_DESIGN_VIEWPORT_POSE_WARM'); const f = fixture('inner-shadow', { zoom: 2, shared: false }); return { f: { ...f, camera: { x: -80, y: -100, zoom: 2 }, empty: { ...f.props, selection: [] } } } } },
    { name: 'non-analytic profile', setup: () => { enableFlag('VITE_DESIGN_VIEWPORT_POSE_WARM'); const f = innerShadowFixture(); return { f, profile: 'figmaSubpixel' } } },
    { name: 'non-webgpu backend', setup: () => { enableFlag('VITE_DESIGN_VIEWPORT_POSE_WARM'); const f = innerShadowFixture(); return { f, backend: 'cpu' } } },
    { name: 'non-inner-shadow leaf', setup: () => { enableFlag('VITE_DESIGN_VIEWPORT_POSE_WARM'); const f = innerShadowFixture(); f.leaf.effects = []; return { f } } },
    { name: 'active gesture', setup: () => { enableFlag('VITE_DESIGN_VIEWPORT_POSE_WARM'); const f = innerShadowFixture(); f.empty = { ...f.empty, active: true }; return { f } } },
    { name: 'navigating', setup: () => { enableFlag('VITE_DESIGN_VIEWPORT_POSE_WARM'); const f = innerShadowFixture(); f.empty = { ...f.empty, navigating: true }; return { f } } },
    { name: 'existing selection', setup: () => { enableFlag('VITE_DESIGN_VIEWPORT_POSE_WARM'); const f = innerShadowFixture(); f.empty = { ...f.empty, selection: [f.leaf.id] }; return { f } } },
    { name: 'kill switch', setup: () => { enableFlag('VITE_DESIGN_VIEWPORT_POSE_WARM'); disableFlag('VITE_DESIGN_VIEWPORT_POSE_WARM'); return { f: innerShadowFixture() } } },
  ]
  for (const item of cases) {
    transport.jobs.length = 0
    const { f, camera = f.camera, profile = 'analytic', backend = 'webgpu' } = item.setup()
    f.prepare(undefined, f.empty, camera, profile, backend)
    await vi.advanceTimersByTimeAsync(200)
    expect(transport.jobs, item.name).toHaveLength(0)
    f.owner.dispose()
    vi.unstubAllEnvs()
    transport.jobs.length = 0
  }
})

test.each(['camera', 'document', 'selection', 'epoch', 'ready', 'dispose'] as const)(
  'viewport pose warm retires on %s and late pixels never publish', async change => {
    enableFlag('VITE_DESIGN_VIEWPORT_POSE_WARM')
    const f = innerShadowFixture()
    f.prepare(undefined, f.empty, f.camera, 'analytic')
    await vi.advanceTimersByTimeAsync(1)
    const warm = transport.jobs[0]
    if (change === 'camera') f.prepare(undefined, f.empty, { ...f.camera, x: f.camera.x + 8 }, 'analytic')
    if (change === 'document') f.prepare(undefined, { ...f.empty,
      document: { ...f.document, nodes: { ...f.document.nodes, [f.leaf.id]: { ...f.leaf, opacity: 0.5 } } } }, f.camera, 'analytic')
    if (change === 'selection') f.prepare(undefined, { ...f.empty, selection: [f.other.id] }, f.camera, 'analytic')
    if (change === 'epoch') f.prepare(undefined, { ...f.empty, epoch: 2 }, f.camera, 'analytic')
    if (change === 'ready') f.owner.prepare(undefined, f.document.pages[0].id, f.camera, f.dpr, 'analytic', 'webgpu')
    if (change === 'dispose') f.owner.dispose()
    expect(warm.signal.aborted).toBe(true)
    warm.resolve({ gpuTile: 916, residentInteraction: true }); await f.flush()
    expect(transport.released).toContain(916)
    expect(f.owner.ready).toBe(false)
    expect(f.owner.items(f.camera)).toBeNull()
    await vi.advanceTimersByTimeAsync(1000)
    expect(transport.jobs).toHaveLength(1)
  })
