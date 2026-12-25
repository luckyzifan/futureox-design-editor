// Pure contracts of the camera-free canvas shell. No DOM, React or GPU: the
// mounted render gate lives in canvas-camera-free.mounted.test.tsx.
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  PAN_RERENDER_MARGIN_PX,
  PanStableFrames,
  WHEEL_ZOOM_RERENDER_RATIO,
  cameraGroupTransform,
  cameraSample,
  isCameraOnlyFrameChange,
  isPanOnlyFrameChange,
  pannedGroupTransform,
  panSample,
} from './canvas-camera-free.ts'
import { EXPERIMENTAL_OPT_IN_FLAGS, PROMOTED_DEFAULT_ON_FLAGS, isDefaultOnFlagEnabled } from './kernel/render-flag-policy.ts'

const camera = (x, y, zoom = 4) => ({ x, y, zoom })
const frame = (overrides = {}) => ({
  view: camera(0, 0), document: { id: 'doc' }, interactionDocument: undefined, pageId: 'page', epoch: 1,
  width: 1000, height: 800, pixelRatio: 1, managed: false, preview: false, ...overrides,
})

test('the margin is half of the 256px stage culling margin', () => {
  assert.equal(PAN_RERENDER_MARGIN_PX, 128)
})

test('only a same-zoom x/y change is a pan-only frame', () => {
  const base = frame()
  const variant = overrides => ({ ...base, ...overrides })
  assert.equal(isPanOnlyFrameChange(null, base), false)
  assert.equal(isPanOnlyFrameChange(base, null), false)
  assert.equal(isPanOnlyFrameChange(base, base), false)
  assert.equal(isPanOnlyFrameChange(base, variant({ view: camera(12, -30) })), true)
  // Equal but not identical content is not folded: identity is the proof.
  assert.equal(isPanOnlyFrameChange(base, variant({ view: camera(12, -30), document: { ...base.document } })), false)
  // Every other difference publishes: zoom, content, page, epoch, precision, scope.
  assert.equal(isPanOnlyFrameChange(base, variant({ view: camera(12, -30, 8) })), false)
  assert.equal(isPanOnlyFrameChange(base, variant({ document: { id: 'next' } })), false)
  assert.equal(isPanOnlyFrameChange(base, variant({ pageId: 'other' })), false)
  assert.equal(isPanOnlyFrameChange(base, variant({ epoch: 2 })), false)
  assert.equal(isPanOnlyFrameChange(base, variant({ preview: true })), false)
  assert.equal(isPanOnlyFrameChange(base, variant({ managed: true })), false)
  assert.equal(isPanOnlyFrameChange(base, variant({ pixelRatio: 2 })), false)
  assert.equal(isPanOnlyFrameChange(base, variant({ gpuOverlay: true })), false)
  assert.equal(isPanOnlyFrameChange(variant({ gpuOverlay: true }), variant({ gpuOverlay: undefined })), false)
})

function signal() {
  let cached = { frame: null }
  const listeners = new Set()
  return {
    getSnapshot: () => cached,
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener) },
    publish: value => { cached = { frame: value }; for (const listener of [...listeners]) listener() },
  }
}

test('pan-only frames keep the published identity and never notify', () => {
  const source = signal(), store = new PanStableFrames(source, () => true)
  let notified = 0
  const unsubscribe = store.subscribe(() => { notified++ })
  assert.deepEqual(store.getSnapshot(), { frame: null })
  const first = frame()
  source.publish(first)
  assert.equal(store.getSnapshot().frame, first)
  assert.equal(notified, 1)
  const pan = overrides => ({ ...first, view: camera(overrides.x, overrides.y) })
  source.publish(pan({ x: 10, y: 0 })); source.publish(pan({ x: 10, y: 40 }))
  // The pan reached the store: a reader that renders for another cause is not
  // behind, it is exactly one non-pan frame away from the latest.
  assert.equal(store.getSnapshot().frame, first)
  assert.equal(source.getSnapshot().frame.view.y, 40)
  assert.equal(notified, 1)
  // The first frame that changes anything else publishes the latest frame,
  // never an intermediate pan.
  const exact = { ...pan({ x: 10, y: 40 }), preview: true }
  source.publish(exact)
  assert.equal(store.getSnapshot().frame, exact)
  assert.equal(notified, 2)
  unsubscribe()
  const zoomed = { ...exact, view: camera(10, 40, 8) }
  source.publish(zoomed)
  assert.equal(notified, 2)
  assert.equal(store.getSnapshot().frame, zoomed)
})

test('inactive, every changed frame publishes: the legacy shell needs the pan frame', () => {
  const source = signal(), store = new PanStableFrames(source, () => false)
  let notified = 0
  store.subscribe(() => { notified++ })
  const first = frame()
  source.publish(first)
  const pan = { ...first, view: camera(10, 4) }
  source.publish(pan)
  assert.equal(store.getSnapshot().frame, pan)
  assert.equal(notified, 2)
})

test('a sample inside the margin applies exactly; a zoom change or a pan past it renders', () => {
  const rendered = camera(20, -5, 4)
  assert.deepEqual(panSample(rendered, rendered), { kind: 'apply', dx: 0, dy: 0 })
  assert.deepEqual(panSample(rendered, camera(148, 123, 4)), { kind: 'apply', dx: 128, dy: 128 })
  assert.deepEqual(panSample(rendered, camera(-108, -133, 4)), { kind: 'apply', dx: -128, dy: -128 })
  assert.deepEqual(panSample(rendered, camera(148.5, 123, 4)), { kind: 'render' })
  assert.deepEqual(panSample(rendered, camera(148, -134, 4)), { kind: 'render' })
  assert.deepEqual(panSample(rendered, camera(20, -5, 8)), { kind: 'render' })
  assert.deepEqual(panSample(rendered, camera(NaN, -5, 4)), { kind: 'render' })
  assert.deepEqual(panSample(rendered, camera(Infinity, -5, 4)), { kind: 'render' })
  assert.deepEqual(panSample(rendered, camera(24, -5, 4), 4), { kind: 'apply', dx: 4, dy: 0 })
  assert.deepEqual(panSample(rendered, camera(25, -5, 4), 4), { kind: 'render' })
})

test('world groups keep their rendered camera plus the pan; screen groups only the pan', () => {
  assert.equal(pannedGroupTransform('world', camera(20, -5, 4), 0, 0), 'translate(20 -5) scale(4)')
  assert.equal(pannedGroupTransform('world', camera(20, -5, 4), 12.5, -3), 'translate(32.5 -8) scale(4)')
  assert.equal(pannedGroupTransform('screen', camera(20, -5, 4), 12.5, -3), 'translate(12.5 -3)')
  assert.equal(pannedGroupTransform('screen', camera(20, -5, 4), 0, 0), 'translate(0 0)')
})

test('the camera-free shell is promoted default-ON with explicit "0" kill switch', () => {
  assert.ok(PROMOTED_DEFAULT_ON_FLAGS.includes('VITE_DESIGN_CANVAS_CAMERA_FREE'))
  assert.equal(EXPERIMENTAL_OPT_IN_FLAGS.includes('VITE_DESIGN_CANVAS_CAMERA_FREE'), false)
  for (const on of [undefined, '', '1', 'true', 'yes', 1, true])
    assert.equal(isDefaultOnFlagEnabled({ VITE_DESIGN_CANVAS_CAMERA_FREE: on }, 'VITE_DESIGN_CANVAS_CAMERA_FREE'), true)
  assert.equal(isDefaultOnFlagEnabled({ VITE_DESIGN_CANVAS_CAMERA_FREE: '0' }, 'VITE_DESIGN_CANVAS_CAMERA_FREE'), false)
})

test('continuous wheel-zoom ticks inside ratio budget apply imperatively; discrete jumps render immediately', () => {
  assert.equal(WHEEL_ZOOM_RERENDER_RATIO, 1.5)
  const rendered = camera(20, -10, 4)
  const smallZoom = camera(15, -12, 4.4)
  const sample = cameraSample(rendered, smallZoom)
  assert.equal(sample.kind, 'apply')
  assert.equal(cameraGroupTransform('world', rendered, smallZoom), 'translate(15 -12) scale(4.4)')
  assert.equal(cameraGroupTransform('screen', rendered, smallZoom), `translate(${15 - 20 * 1.1} ${-12 - -10 * 1.1}) scale(1.1)`)
  // Discrete 2x zoom jump (4 -> 8) exceeds 1.5x ratio and renders immediately.
  assert.deepEqual(cameraSample(rendered, camera(40, 0, 8)), { kind: 'render' })
  // Frame folding honors the same bounded zoom ratio.
  const base = frame({ view: rendered })
  assert.equal(isCameraOnlyFrameChange(base, { ...base, view: smallZoom }), true)
  assert.equal(isCameraOnlyFrameChange(base, { ...base, view: camera(40, 0, 8) }), false)
})

test('disabling imperative projection publishes the latest pan without another frame', () => {
  const source = signal()
  let enabled = true
  const store = new PanStableFrames(source, () => enabled)
  const start = frame(), end = { ...start, view: camera(42, 7) }
  source.publish(start)
  const initial = store.getSnapshot()
  source.publish(end)
  assert.equal(store.getSnapshot(), initial)
  enabled = false
  const settled = store.getSnapshot()
  assert.equal(settled.frame, end)
  assert.equal(store.getSnapshot(), settled)
})

test('exchanging optional frame fields cannot be folded into a pan', () => {
  const first = frame()
  const a = { ...first, oldField: undefined }
  const b = { ...first, newField: undefined, view: camera(1, 0) }
  assert.equal(isPanOnlyFrameChange(a, b), false)
})
