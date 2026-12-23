import React from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { blank } from '../model'
import { interfacePreference } from '../interface-preference'
import { KernelSurface, ReferenceSurface, type PresentedFrame, type SurfaceProps } from './Surface'
import { ProgressiveSurface } from './ProgressiveSurface'

// Component transition boundary only. Children, workers, browser canvases and GPU
// are not executed; the separate fault-injection browser gate covers pixels.
function harness(component = KernelSurface) {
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
function child(tree: any, type: unknown) {
  return [tree.props.children].flat(Infinity).find((value: any) => value?.type === type)
}
beforeEach(() => { vi.stubGlobal('window', { devicePixelRatio: 2 }) })
afterEach(() => vi.unstubAllGlobals())

test('changing the interface language updates the mounted progressive canvas without changing its owner', () => {
  vi.stubGlobal('window', { devicePixelRatio: 1 })
  const document = blank(), render = harness()
  const props: SurfaceProps = { document, pageId: document.pages[0].id, width: 900, height: 650, view: { x: 0, y: 0, zoom: 1 }, grid: false }
  const previous = interfacePreference.getSnapshot().locale
  try {
    interfacePreference.set({ locale: 'zh-CN' })
    const chinese = child(render(props), ProgressiveSurface)
    interfacePreference.set({ locale: 'en' })
    const english = child(render(props), ProgressiveSurface)
    expect(chinese.props.locale).toBe('zh-CN')
    expect(english.props.locale).toBe('en')
    expect(english.key).toBe(chinese.key)
    const memoComparison = Reflect.get(ProgressiveSurface, 'compare')
    expect(memoComparison(chinese.props, { ...chinese.props, locale: 'en' })).toBe(false)
  } finally {
    interfacePreference.set({ locale: previous })
  }
})

test.each(['figma', 'sketch'] as const)('%s CPU fallback updates its accessible output labels and status in place', uiMode => {
  vi.stubGlobal('window', { devicePixelRatio: 1 })
  const document = blank(), render = harness(props => ReferenceSurface({ ...props, backend: 'cpu' }))
  const props: SurfaceProps = { document, pageId: document.pages[0].id, width: 300, height: 200,
    view: { x: 0, y: 0, zoom: 1 }, grid: false }
  const previous = interfacePreference.getSnapshot()
  try {
    for (const locale of ['en', 'zh-CN', 'en'] as const) {
      interfacePreference.set({ uiMode, locale })
      const children = [render(props).props.children].flat(Infinity)
      const canvases = children.filter(element => element?.type === 'canvas')
      const english = locale === 'en'
      expect(canvases.map(c => c.key)).toEqual(['0:false', '0:true', '1:false', '1:true', '2:false', '2:true'])
      expect(new Set(canvases.map(c => c.props['aria-label']))).toEqual(new Set(english
        ? ['Vector renderer output', 'Wide-gamut HDR output']
        : ['自研矢量渲染输出', '广色域 HDR 显示输出']))
      const status = children.find(element => element?.props?.role === 'status')
      expect(status.props.children).toBe(english ? 'Starting the rendering kernel…' : '正在初始化自研渲染内核…')
    }
  } finally {
    interfacePreference.set(previous)
  }
})

test('auxiliary preview surfaces forward fail-fast GPU scheduling without changing the primary gate', () => {
  const document = blank(), render = harness()
  const base: SurfaceProps = { document, pageId: document.pages[0].id, width: 300, height: 200,
    view: { x: 0, y: 0, zoom: 1 }, grid: false }
  const auxiliary = render({ ...base, gpuFallbackOnBusy: true })
  expect(child(auxiliary, ProgressiveSurface)?.props.gpuFallbackOnBusy).toBe(true)
  const primary = render(base)
  expect(child(primary, ProgressiveSurface)?.props.gpuFallbackOnBusy).toBeUndefined()
  expect(Reflect.get(ProgressiveSurface, 'compare')(
    child(auxiliary, ProgressiveSurface)!.props,
    { ...child(auxiliary, ProgressiveSurface)!.props, gpuFallbackOnBusy: false },
  )).toBe(false)
})

test('pending fallback retains GPU across pixel-preview and playback switches until exact CPU commit', () => {
  const document = blank(), render = harness()
  let props: SurfaceProps = { document, pageId: document.pages[0].id, width: 900, height: 650, view: { x: 0, y: 0, zoom: 1 }, grid: false }
  const oldFrame: PresentedFrame = { ...props, epoch: 0, pixelRatio: 2, managed: false }
  let tree = render(props)
  child(tree, ProgressiveSurface).props.onPresentation(oldFrame)
  tree = render(props)
  child(tree, ProgressiveSurface).props.onFallback('PREVIEW_CPU_FALLBACK: budget')
  for (const change of [{ pixelPreview: 1 as const }, { animation: { clipId: 'clip', timeMs: 200 } }]) {
    props = { ...props, ...change, view: { ...props.view, zoom: 2 } }
    tree = render(props)
    expect(child(tree, ProgressiveSurface)?.props.paused).toBe(true)
    expect(child(tree, ReferenceSurface)?.props.visible).toBe(false)
    expect(tree.props['data-presentation-ready']).toBe('false')
    child(tree, ReferenceSurface).props.onPresentation(null)
    child(tree, ReferenceSurface).props.onPresentation(oldFrame)
    expect(render(props).props['data-fallback-phase']).toBe('pending')
  }
  child(tree, ReferenceSurface).props.onPresentation({ ...oldFrame, ...props, view: props.view })
  tree = render(props)
  expect(child(tree, ProgressiveSurface)).toBeUndefined()
  expect(child(tree, ReferenceSurface).props.visible).toBe(true)
  expect(tree.props['data-fallback-phase']).toBe('cpu')
  expect(tree.props['data-presentation-ready']).toBe('true')
})

test('same-camera render-contract changes cannot mark old pixels ready or finish a fallback', () => {
  for (const change of [
    { grid: true },
    { rasterProfile: 'figmaSoftware' as const },
    { pixelPreview: 1 as const },
    { animation: { clipId: 'another-clip', timeMs: 100 } },
  ]) {
    const document = blank(), render = harness()
    const original: SurfaceProps = { document, pageId: document.pages[0].id, width: 900, height: 650,
      view: { x: 0, y: 0, zoom: 1 }, grid: false }
    const oldFrame: PresentedFrame = { ...original, epoch: 0, pixelRatio: 2, managed: false }
    let tree = render(original)
    child(tree, ProgressiveSurface).props.onPresentation(oldFrame)
    tree = render(original)
    expect(tree.props['data-presentation-ready']).toBe('true')
    child(tree, ProgressiveSurface).props.onFallback('PREVIEW_CPU_FALLBACK: budget')
    const requested = { ...original, ...change }
    tree = render(requested)
    expect(tree.props['data-presentation-ready']).toBe('false')
    child(tree, ReferenceSurface).props.onPresentation(oldFrame)
    expect(render(requested).props['data-fallback-phase']).toBe('pending')
    child(tree, ReferenceSurface).props.onPresentation({ ...oldFrame, ...change })
    tree = render(requested)
    expect(tree.props['data-fallback-phase']).toBe('cpu')
    expect(tree.props['data-presentation-ready']).toBe('true')
  }
})

test('intentional pixel mode changes retain the previous complete strategy until the new strategy commits', () => {
  const document = blank(), render = harness()
  let props: SurfaceProps = { document, pageId: document.pages[0].id, width: 900, height: 650,
    view: { x: 0, y: 0, zoom: 1 }, grid: false }
  let tree = render(props)
  child(tree, ProgressiveSurface).props.onPresentation({ ...props, epoch: 0, pixelRatio: 2, managed: false })
  props = { ...props, pixelPreview: 1 }
  tree = render(props)
  expect(child(tree, ProgressiveSurface)?.props.paused).toBe(true)
  expect(child(tree, ReferenceSurface)?.props.visible).toBe(false)
  child(tree, ReferenceSurface).props.onPresentation(null)
  tree = render(props)
  expect(tree.props['data-presentation-backend']).toBe('gpu')
  child(tree, ReferenceSurface).props.onPresentation({ ...props, epoch: 0, pixelRatio: 2, managed: false })
  tree = render(props)
  expect(child(tree, ProgressiveSurface)).toBeUndefined()
  expect(child(tree, ReferenceSurface)?.props.visible).toBe(true)
  props = { ...props, pixelPreview: 0 }
  tree = render(props)
  expect(child(tree, ReferenceSurface)?.props.paused).toBe(true)
  expect(child(tree, ProgressiveSurface)?.props.visible).toBe(true)
  child(tree, ProgressiveSurface).props.onPresentation(null)
  expect(render(props).props['data-presentation-backend']).toBe('cpu')
  child(tree, ProgressiveSurface).props.onPresentation({ ...props, epoch: 0, pixelRatio: 2, managed: false })
  tree = render(props)
  expect(child(tree, ReferenceSurface)).toBeUndefined()
  expect(child(tree, ProgressiveSurface)?.props.visible).toBe(true)
  expect(tree.props['data-presentation-ready']).toBe('true')
})

test('a held strategy cannot carry a previous document or page into a replacement', () => {
  for (const replacement of ['document', 'page', 'epoch']) {
    const document = blank(), render = harness()
    const props: SurfaceProps = { document, pageId: document.pages[0].id, width: 900, height: 650,
      view: { x: 0, y: 0, zoom: 1 }, grid: false }
    let tree = render(props)
    child(tree, ProgressiveSurface).props.onPresentation({ ...props, epoch: 0, pixelRatio: 2, managed: false })
    const change = replacement === 'document' ? { document: blank() } : replacement === 'page'
      ? { pageId: 'other-page' } : { presentationEpoch: 1 }
    tree = render({ ...props, ...change, pixelPreview: 1 })
    expect(child(tree, ProgressiveSurface)).toBeUndefined()
    expect(child(tree, ReferenceSurface)?.props.visible).toBe(true)
    expect(tree.props['data-presentation-backend']).toBe('none')
    expect(tree.props['data-presentation-ready']).toBe('false')
  }
})

test('oversized minified pixel preview requests the CPU reference and commits its frame', () => {
  const document = blank(), render = harness()
  const props: SurfaceProps = { document, pageId: document.pages[0].id, width: 1280, height: 800,
    view: { x: 0, y: 0, zoom: 0.5 }, grid: false, pixelPreview: 2 }
  let tree = render(props)
  const reference = child(tree, ReferenceSurface)
  expect(reference.props.backend).toBe('cpu')
  expect(reference.props.visible).toBe(true)
  expect(child(tree, ProgressiveSurface)).toBeUndefined()
  expect(tree.props['data-presentation-ready']).toBe('false')
  reference.props.onPresentation({ ...props, epoch: 0, pixelRatio: 2, managed: false, computeBackend: 'cpu' })
  tree = render(props)
  expect(tree.props['data-presentation-backend']).toBe('cpu')
  expect(tree.props['data-presentation-ready']).toBe('true')
})

test('the canvas exposes only the fixed WebGPU renderer, ignoring legacy choices', () => {
  vi.stubGlobal('localStorage', { getItem: () => 'webgl2' })
  const document = blank(), render = harness()
  const props: SurfaceProps = { document, pageId: document.pages[0].id, width: 900, height: 650,
    view: { x: 0, y: 0, zoom: 1 }, grid: false }
  const surface = child(render(props), ProgressiveSurface)
  expect(surface.props.backend).toBe('webgpu')
  expect(surface.props.onBackendChange).toBeUndefined()
})

test('pending compute fallback removes old page pixels immediately on page or epoch replacement', () => {
  for (const change of [{ pageId: 'other-page' }, { presentationEpoch: 1 }]) {
    const document = blank(), render = harness()
    const props: SurfaceProps = { document, pageId: document.pages[0].id, width: 900, height: 650,
      view: { x: 0, y: 0, zoom: 1 }, grid: false }
    let tree = render(props)
    child(tree, ProgressiveSurface).props.onPresentation({ ...props, epoch: 0, pixelRatio: 2, managed: false })
    child(tree, ProgressiveSurface).props.onFallback('PREVIEW_CPU_FALLBACK: budget')
    tree = render({ ...props, ...change })
    expect(child(tree, ProgressiveSurface)).toBeUndefined()
    expect(child(tree, ReferenceSurface).props.visible).toBe(false)
    expect(tree.props['data-presentation-backend']).toBe('none')
  }
})


test('a continuous camera stream forwards the latest view and treats a superseded frame as a preview', () => {
  const document = blank(), render = harness()
  const props: SurfaceProps = { document, pageId: document.pages[0].id, width: 900, height: 650,
    view: { x: 0, y: 0, zoom: 1 }, grid: false }
  let tree = render(props)
  const backend = child(tree, ProgressiveSurface).props.backend
  let desired = props
  for (let i = 1; i <= 30; i++) {
    desired = { ...props, view: { x: i * 10.25, y: -i * 7.5, zoom: 1 + i / 100 } }
    tree = render(desired)
    expect(child(tree, ProgressiveSurface).props.view).toEqual(desired.view)
    expect(tree.props['data-presentation-ready']).toBe('false')
  }
  child(tree, ProgressiveSurface).props.onPresentation({ ...props, epoch: 0, pixelRatio: 2,
    managed: false, computeBackend: backend })
  tree = render(desired)
  expect(tree.props['data-camera-x']).toBeUndefined()
  expect(tree.props['data-preview-active']).toBe('true')
  expect(tree.props['data-visual-camera-x']).toBe(props.view.x)
  expect(tree.props['data-visual-camera-y']).toBe(props.view.y)
  expect(tree.props['data-presentation-ready']).toBe('false')
  expect(child(tree, ProgressiveSurface).props.view).toEqual(desired.view)
  child(tree, ProgressiveSurface).props.onPresentation({ ...desired, epoch: 0, pixelRatio: 2,
    managed: false, computeBackend: backend })
  tree = render(desired)
  expect(tree.props['data-presentation-ready']).toBe('true')
  expect(tree.props['data-camera-x']).toBe(desired.view.x)
})

test('navigation queue invalidates immediately on document edits and advances after a failed camera', () => {
  const document = blank(), render = harness()
  const props: SurfaceProps = { document, pageId: document.pages[0].id, width: 900, height: 650,
    view: { x: 0, y: 0, zoom: 1 }, grid: false }
  let tree = render(props)
  const moved = { ...props, view: { x: 240, y: -80, zoom: 2 } }
  tree = render(moved)
  child(tree, ProgressiveSurface).props.onRenderFailure()
  tree = render(moved)
  expect(child(tree, ProgressiveSurface).props.view).toEqual(moved.view)
  const edited = { ...moved, document: { ...document, name: 'edited' }, view: { x: 480, y: 120, zoom: 3 } }
  tree = render(edited)
  expect(child(tree, ProgressiveSurface).props.document).toBe(edited.document)
  expect(child(tree, ProgressiveSurface).props.view).toEqual(edited.view)
  child(tree, ProgressiveSurface).props.onPresentation({ ...moved, epoch: 0, pixelRatio: 2, managed: false })
  expect(render(edited).props['data-presentation-ready']).toBe('false')
})

test('no-adapter recovery is one-way and never accepts a superseded CPU frame', () => {
  const document = blank(), render = harness()
  const props: SurfaceProps = { document, pageId: document.pages[0].id, width: 900, height: 650,
    view: { x: 0, y: 0, zoom: 1 }, grid: false }
  let tree = render(props)
  const fallback = child(tree, ProgressiveSurface).props.onFallback
  fallback('没有可用的 WebGPU 适配器'); fallback('GPU device lost')
  tree = render(props)
  expect(tree.props['data-fallback-reason']).toBe('没有可用的 WebGPU 适配器')
  const replacement = { ...props, document: { ...document, name: 'new revision' }, presentationEpoch: 2 }
  tree = render(replacement)
  child(tree, ReferenceSurface).props.onPresentation({ ...props, epoch: 0, pixelRatio: 2, managed: false, computeBackend: 'cpu' })
  expect(render(replacement).props['data-presentation-ready']).toBe('false')
  child(tree, ReferenceSurface).props.onPresentation({ ...replacement, epoch: 2, pixelRatio: 2, managed: false, computeBackend: 'cpu' })
  tree = render(replacement)
  expect(tree.props['data-fallback-phase']).toBe('cpu')
  expect(tree.props['data-presentation-ready']).toBe('true')
  expect(child(tree, ProgressiveSurface)).toBeUndefined()
})

test('same-id document edits release the held CPU frame and pass the new revision to ReferenceSurface', () => {
  const document = blank('117'), render = harness()
  const props: SurfaceProps = { document, pageId: document.pages[0].id, width: 900, height: 650,
    view: { x: 0, y: 0, zoom: 7.142 }, grid: false }
  const oldFrame: PresentedFrame = { ...props, epoch: 0, pixelRatio: 2, managed: false }
  let tree = render(props)
  child(tree, ProgressiveSurface).props.onPresentation(oldFrame)
  tree = render(props)
  child(tree, ProgressiveSurface).props.onFallback('PREVIEW_CPU_FALLBACK: budget')
  tree = render(props)
  child(tree, ReferenceSurface).props.onPresentation(oldFrame)
  tree = render(props)
  expect(child(tree, ReferenceSurface).props.document).toBe(document)
  // Ctrl+D produces a new immutable document with the same file id.
  const edited = { ...document, name: '117 edited' }
  tree = render({ ...props, document: edited })
  expect(child(tree, ReferenceSurface).props.document).toBe(edited)
  expect(tree.props['data-requested-document']).toBe(edited.id)
})

test('returning to the original camera cannot certify a pan preview as the exact GPU image', () => {
  const document = blank(), render = harness()
  const props: SurfaceProps = { document, pageId: document.pages[0].id, width: 799, height: 782,
    view: { x: 193.375, y: 55.0625, zoom: 0.375 }, grid: false }
  const surface = child(render(props), ProgressiveSurface)
  const exact: PresentedFrame = { ...props, epoch: 0, pixelRatio: 2, managed: false, computeBackend: surface.props.backend }
  surface.props.onPresentation(exact)
  expect(render(props).props['data-presentation-ready']).toBe('true')
  const moved = { ...props, panGestureActive: true, view: { ...props.view, x: props.view.x + 120 } }
  child(render(moved), ProgressiveSurface).props.onPresentation({ ...exact, view: moved.view, preview: true })
  const released = render(props)
  expect(released.props['data-preview-active']).toBe('true')
  expect(released.props['data-presentation-ready']).toBe('false')
  child(released, ProgressiveSurface).props.onPresentation({ ...exact, preview: true })
  expect(render(props).props['data-presentation-ready']).toBe('false')
  child(render(props), ProgressiveSurface).props.onPresentation(exact)
  expect(render(props).props['data-presentation-ready']).toBe('true')
})
