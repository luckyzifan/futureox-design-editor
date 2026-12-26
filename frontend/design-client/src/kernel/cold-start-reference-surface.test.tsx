import React from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { blank } from '../model'
import { defaultColorSettings } from '../color'
import { KernelSurface, ReferenceSurface, type PresentedFrame, type SurfaceProps } from './Surface'
import { ProgressiveSurface } from './ProgressiveSurface'

// The launch policy is pinned once per page load from the preload bridge. This
// file supplies it the way a desktop host would, before the surface module loads.
const launch = vi.hoisted(() => ({ reference: false, hdr: false, cpu: false }))
vi.mock('./client', async (original) => {
  const actual = await original<typeof import('./client')>()
  return {
    ...actual,
    backendPreference: () => launch.cpu ? 'cpu' : 'webgpu',
    get gpuColdStartReference() { return launch.reference },
    get renderExecutionPolicy() { return { ...actual.renderExecutionPolicy, cpuOnly: launch.cpu, hdrCompositing: launch.hdr } },
  }
})

// Component transition boundary only. Children, workers, browser canvases and GPU
// are not executed; the real desktop app covers what appears and when.
function harness(component = KernelSurface, platform = 'win32') {
  vi.stubGlobal('window', { devicePixelRatio: 2, coreDesktop: { version: 1, platform } })
  const slots: any[] = []
  let cursor = 0
  const hooks = {
    useState(init: any) { const i = cursor++; if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init; return [slots[i], (value: any) => { slots[i] = typeof value === 'function' ? value(slots[i]) : value }] },
    useRef(init: any) { const i = cursor++; return slots[i] ??= { current: init } },
    useMemo(fn: any, deps: any[]) { const i = cursor++; const old = slots[i]; if (!old || deps.some((v, index) => !Object.is(v, old.deps[index]))) slots[i] = { deps, value: fn() }; return slots[i].value },
    useCallback(fn: any) { const i = cursor++; return slots[i] ??= fn },
    useSyncExternalStore(_: any, snapshot: () => any) { cursor++; return snapshot() },
    useEffect() { cursor++ },
    useLayoutEffect() { cursor++ },
  }
  const internals = (React as any).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE
  return (props: SurfaceProps) => {
    cursor = 0; const previous = internals.H; internals.H = hooks
    try { return component(props) } finally { internals.H = previous }
  }
}
const elements = (tree: any, type: unknown) => [tree.props.children].flat(Infinity).filter((value: any) => value?.type === type)
function child(tree: any, type: unknown) { return elements(tree, type)[0] }

afterEach(() => { vi.unstubAllGlobals(); launch.reference = false; launch.hdr = false; launch.cpu = false })

function canvas(): SurfaceProps {
  const document = blank()
  return { document, pageId: document.pages[0].id, width: 900, height: 650, view: { x: 0, y: 0, zoom: 1 }, grid: false }
}
/** One exact frame of what a surface was asked to display. */
function frame(props: SurfaceProps, computeBackend: 'cpu' | 'webgpu'): PresentedFrame {
  return { ...props, epoch: props.presentationEpoch || 0, pixelRatio: 2, managed: false, computeBackend }
}

test.each(['cpu', 'fallback', 'darwin'])('only a visible Windows CPU target can own move previews (%s)', mode => {
  launch.cpu = mode !== 'fallback'
  const render = harness(KernelSurface, mode === 'darwin' ? 'darwin' : 'win32')
  const props = canvas()
  const interaction: NonNullable<SurfaceProps['interaction']> = {
    document: props.document, selection: ['leaf'], epoch: 0, active: true, gestureKind: 'move',
    control: { current: null }, onReady: vi.fn(),
  }
  if (!launch.cpu) child(render(props), ProgressiveSurface).props.onFallback('PREVIEW_CPU_FALLBACK: budget')
  const initial = child(render({ ...props, interaction }), ReferenceSurface)
  expect(initial.props.interaction).toBeUndefined()
  initial.props.onPresentation(frame(props, 'cpu'))
  const move = { ...props, document: { ...props.document }, interaction }
  const cpu = child(render(move), ReferenceSurface)
  expect(cpu.props.interaction).toBe(mode === 'darwin' ? undefined : interaction)
  const sample = { ...frame(move, 'cpu'), preview: true, referenceMovePreview: true }
  cpu.props.onPresentation(sample)
  const tree = render(move)
  expect(tree.props['data-preview-active']).toBe(String(mode !== 'darwin'))
  expect(tree.props['data-presentation-ready']).toBe('false')
  const released = { ...move, interaction: { ...interaction, active: false } }
  child(render(released), ReferenceSurface).props.onPresentation(frame(released, 'cpu'))
  render(released)
  cpu.props.onPresentation(sample)
  expect(render(released).props['data-presentation-ready']).toBe('true')
  expect(render({ ...move, presentationEpoch: 1 }).props['data-preview-active']).toBe('false')
})

test('covered GPU cannot take moves from the displayed CPU reference or certify a drag sample', () => {
  launch.reference = true
  const render = harness(), props = canvas()
  const interaction: NonNullable<SurfaceProps['interaction']> = {
    document: props.document, selection: ['leaf'], epoch: 0, active: true, gestureKind: 'move',
    control: { current: null }, onReady: vi.fn(),
  }
  child(render(props), ReferenceSurface).props.onPresentation(frame(props, 'cpu'))
  const move = { ...props, document: { ...props.document }, interaction }
  let tree = render(move)
  expect(child(tree, ProgressiveSurface).props.interaction).toBeUndefined()
  expect(child(tree, ProgressiveSurface).props.document).toBe(props.document)
  const cpu = child(tree, ReferenceSurface)
  expect(cpu.props.document).toBe(move.document)
  expect(cpu.props.interaction).toBe(interaction)
  cpu.props.onPresentation({ ...frame(move, 'cpu'), preview: true, referenceMovePreview: true })
  child(tree, ProgressiveSurface).props.onPresentation(frame(props, 'webgpu'))
  tree = render(move)
  expect(tree.props['data-preview-active']).toBe('true')
  expect(tree.props['data-presentation-ready']).toBe('false')
  const released = { ...move, interaction: { ...interaction, active: false } }
  tree = render(released)
  expect(child(tree, ProgressiveSurface).props.document).toBe(move.document)
  child(tree, ProgressiveSurface).props.onPresentation(frame(released, 'webgpu'))
  tree = render(released)
  expect(child(tree, ProgressiveSurface).props.interaction).toBe(released.interaction)
  expect(tree.props['data-preview-active']).toBe('false')
  expect(tree.props['data-presentation-ready']).toBe('true')
})

test('under the launch policy the exact CPU reference displays while the GPU prepares, and the GPU takes over', () => {
  launch.reference = true
  const render = harness(), props = canvas()
  let tree = render(props)
  const first = child(tree, ReferenceSurface)
  expect(first.props.backend).toBe('cpu')
  expect(first.props.visible).toBe(true)
  expect(first.props.paused).toBe(false)
  // It stands in for a fallback that has not happened: the same reference, the same policy.
  expect(first.props.fallbackFrom).toBe('webgpu')
  expect(first.props.referenceFirst).toBe(true)
  expect(child(tree, ProgressiveSurface).props.referenceFirst).toBe(true)
  // Its own failure does not fail the GPU target.
  expect(first.props.onRenderFailure).toBeUndefined()
  expect(child(tree, ProgressiveSurface).props.paused).toBe(false)
  expect(child(tree, ProgressiveSurface).props.statusHidden).toBe(true)
  expect(tree.props['data-presentation-backend']).toBe('none')
  expect(tree.props['data-presentation-ready']).toBe('false')
  // Only an exact frame of the request displays.
  first.props.onPresentation({ ...frame(props, 'cpu'), preview: true })
  first.props.onPresentation({ ...frame(props, 'cpu'), computeBackend: 'webgpu' })
  first.props.onPresentation(null)
  expect(render(props).props['data-presentation-backend']).toBe('none')
  first.props.onPresentation(frame(props, 'cpu'))
  tree = render(props)
  expect(tree.props['data-presentation-backend']).toBe('cpu')
  expect(tree.props['data-presentation-ready']).toBe('true')
  expect(tree.props['data-presentation-state']).toBe('ready')
  const shown = child(tree, ReferenceSurface)
  expect(shown.key).toBe(first.key)
  // It stays live: it is the only display until the GPU presents.
  expect(shown.props.paused).toBe(false)
  expect(shown.props.visible).toBe(true)
  expect(shown.props.onRenderFailure).toBeUndefined()
  expect(child(tree, ProgressiveSurface).props.paused).toBe(false)
  const moved = { ...props, view: { x: 240, y: -80, zoom: 2 } }
  // A covered GPU preview cannot invalidate the visible CPU frame or publish
  // a different camera. A real camera change still requires a new exact frame.
  child(tree, ProgressiveSurface).props.onPresentation({ ...frame(moved, 'webgpu'), preview: true })
  tree = render(props)
  expect(tree.props['data-presentation-backend']).toBe('cpu')
  expect(tree.props['data-visual-camera-x']).toBe(props.view.x)
  expect(tree.props['data-preview-active']).toBe('false')
  expect(tree.props['data-presentation-ready']).toBe('true')
  tree = render(moved)
  expect(child(tree, ReferenceSurface).props.view).toEqual(moved.view)
  expect(tree.props['data-presentation-ready']).toBe('false')
  child(tree, ReferenceSurface).props.onPresentation(frame(moved, 'cpu'))
  expect(render(moved).props['data-presentation-ready']).toBe('true')
  child(tree, ProgressiveSurface).props.onPresentation(frame(moved, 'webgpu'))
  tree = render(moved)
  expect(tree.props['data-presentation-backend']).toBe('gpu')
  expect(tree.props['data-presentation-ready']).toBe('true')
  expect(tree.props['data-fallback-phase']).toBe('none')
  expect(child(tree, ReferenceSurface)).toBeUndefined()
  expect(child(tree, ProgressiveSurface).props.statusHidden).toBe(false)
})

test('the launch budget ending while the reference displays commits at once and releases only the GPU surface', () => {
  launch.reference = true
  const render = harness(), props = canvas()
  child(render(props), ReferenceSurface).props.onPresentation(frame(props, 'cpu'))
  const before = child(render(props), ReferenceSurface)
  child(render(props), ProgressiveSurface).props.onFallback('PREVIEW_CPU_FALLBACK: budget')
  const tree = render(props)
  expect(tree.props['data-fallback-phase']).toBe('cpu')
  expect(tree.props['data-fallback-reason']).toBe('PREVIEW_CPU_FALLBACK: budget')
  expect(tree.props['data-presentation-backend']).toBe('cpu')
  expect(tree.props['data-presentation-ready']).toBe('true')
  expect(child(tree, ProgressiveSurface)).toBeUndefined()
  const after = child(tree, ReferenceSurface)
  expect(after.key).toBe(before.key)
  expect(after.props.visible).toBe(true)
  expect(after.props.paused).toBe(false)
  expect(after.props.fallbackFrom).toBe(before.props.fallbackFrom)
  // The reference is now the target, so its failure is the display's failure.
  expect(typeof after.props.onRenderFailure).toBe('function')
})

test('a GPU frame that arrives first sends the reference away, and no later CPU frame takes the display back', () => {
  launch.reference = true
  const render = harness(), props = canvas()
  let tree = render(props)
  const stale = child(tree, ReferenceSurface).props.onPresentation
  child(tree, ProgressiveSurface).props.onPresentation(frame(props, 'webgpu'))
  tree = render(props)
  expect(tree.props['data-presentation-backend']).toBe('gpu')
  expect(child(tree, ReferenceSurface)).toBeUndefined()
  stale(frame(props, 'cpu'))
  expect(render(props).props['data-presentation-backend']).toBe('gpu')
})

test('a new page lets the reference display again until the GPU shows that page', () => {
  launch.reference = true
  const render = harness(), props = canvas()
  child(render(props), ProgressiveSurface).props.onPresentation(frame(props, 'webgpu'))
  expect(render(props).props['data-presentation-backend']).toBe('gpu')
  const page = { ...props, pageId: 'other-page' }
  let tree = render(page)
  expect(tree.props['data-presentation-backend']).toBe('none')
  expect(child(tree, ReferenceSurface)?.props.visible).toBe(true)
  child(tree, ReferenceSurface).props.onPresentation(frame(page, 'cpu'))
  tree = render(page)
  expect(tree.props['data-presentation-backend']).toBe('cpu')
  expect(tree.props['data-presentation-ready']).toBe('true')
  child(tree, ProgressiveSurface).props.onPresentation(frame(page, 'webgpu'))
  tree = render(page)
  expect(tree.props['data-presentation-backend']).toBe('gpu')
  expect(child(tree, ReferenceSurface)).toBeUndefined()
})

test('an exact pixel preview turned on while the reference displays keeps that picture until the pixel view commits', () => {
  launch.reference = true
  const render = harness(), props = canvas()
  child(render(props), ReferenceSurface).props.onPresentation(frame(props, 'cpu'))
  expect(render(props).props['data-presentation-ready']).toBe('true')
  const pixels = { ...props, pixelPreview: 1 as const }
  let tree = render(pixels)
  expect(child(tree, ProgressiveSurface)).toBeUndefined()
  const references = elements(tree, ReferenceSurface)
  expect(references.map(element => element.props.backend)).toEqual(['webgpu', 'cpu'])
  // The displayed picture is retained; the pixel view is not visible before it commits.
  expect(references[1].props.visible).toBe(true)
  expect(references[1].props.paused).toBe(true)
  expect(references[0].props.visible).toBe(false)
  expect(tree.props['data-presentation-ready']).toBe('false')
  references[0].props.onPresentation(frame(pixels, 'webgpu'))
  tree = render(pixels)
  expect(elements(tree, ReferenceSurface).map(element => element.props.backend)).toEqual(['webgpu'])
  expect(tree.props['data-presentation-ready']).toBe('true')
})

test('without the launch policy the GPU stays the only display', () => {
  launch.reference = false
  const render = harness(), props = canvas()
  const tree = render(props)
  expect(child(tree, ReferenceSurface)).toBeUndefined()
  expect(child(tree, ProgressiveSurface).props.referenceFirst).toBe(false)
  expect(child(tree, ProgressiveSurface).props.statusHidden).toBe(false)
})

test('an HDR host keeps the GPU as the only display of a color-managed document', () => {
  launch.reference = true
  const render = harness(), plain = canvas()
  const props: SurfaceProps = { ...plain, document: { ...plain.document, colorManagement: defaultColorSettings() } }
  // Without HDR output both displays take the same capability.
  expect(child(render(props), ReferenceSurface)?.props.visible).toBe(true)
  launch.hdr = true
  expect(child(render(props), ReferenceSurface)).toBeUndefined()
  expect(child(render(props), ProgressiveSurface).props.statusHidden).toBe(false)
})
