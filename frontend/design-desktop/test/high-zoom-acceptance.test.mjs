import test from 'node:test'
import assert from 'node:assert/strict'
import { assertNativeZoomFrame, observeNativeZoomFrameInDom, waitForNativeZoomFrame, zoomReplayTargets } from '../scripts/lib/high-zoom-contract.mjs'
const ready = () => ({ dpr: 2, status: ['Ready'], tiles: [{ detailReady: 'true', previewActive: 'false', renderer: 'webgpu', samplingScale: '4', requestedCameraZoom: '2', revision: '7', requestedRevision: '7' }], presentation: [{ presentationReady: 'true', presentationBackend: 'gpu', previewActive: 'false', displayedDocument: 'owned-doc', requestedDocument: 'owned-doc', displayedEpoch: '3', requestedEpoch: '3', cameraX: '0', requestedCameraX: '0', cameraY: '-3', requestedCameraY: '-3', cameraZoom: '2', requestedCameraZoom: '2', pixelRatio: '2' }], compositor: [{ missingTextureCount: '0' }] })
test('matching ready native-density frame is accepted, but is not a pixel oracle', () => {
  const current = ready(); assert.equal(assertNativeZoomFrame(current, { zoom: 2, afterRevision: 6 }), current)
})
for (const [name, change] of [
  ['absent presentation', s => { s.presentation = [] }],
  ['presentation wait timeout', s => { s.presentation[0].presentationReady = 'false' }],
  ['CPU fallback presenter', s => { s.presentation[0].presentationBackend = 'cpu' }],
  ['old document presenter', s => { s.presentation[0].displayedDocument = 'previous-doc' }],
  ['old epoch presenter', s => { s.presentation[0].displayedEpoch = '2' }],
  ['preview presenter', s => { s.presentation[0].previewActive = 'true' }],
  ['old camera presenter', s => { s.presentation[0].cameraZoom = '32' }],
  ['wrong display density', s => { s.presentation[0].pixelRatio = '1' }],
  ['absent compositor', s => { s.compositor = [] }],
  ['missing compositor diagnostic', s => { delete s.compositor[0].missingTextureCount }],
  ['nonfinite missing-texture count', s => { s.compositor[0].missingTextureCount = 'NaN' }],
  ['one missing texture', s => { s.compositor[0].missingTextureCount = '1' }],
  ['second broken compositor', s => { s.compositor.push({ missingTextureCount: '1' }) }],
  ['absent tile frame', s => { s.tiles = [] }],
  ['unfinished detail', s => { s.tiles[0].detailReady = 'false' }],
  ['preview tiles', s => { s.tiles[0].previewActive = 'true' }],
  ['CPU tile renderer', s => { s.tiles[0].renderer = 'cpu' }],
  ['insufficient sampling density', s => { s.tiles[0].samplingScale = '2' }],
  ['stale edit revision', s => { s.tiles[0].revision = '6' }],
  ['missing revision diagnostics', s => { delete s.tiles[0].revision }],
  ['invalid display density', s => { s.dpr = NaN }],
  ['renderer failure', s => { s.status = ['Error: unavailable texture'] }],
]) test(`rejects ${name} instead of allowing a false green`, () => {
  const current = ready(); change(current); assert.throws(() => assertNativeZoomFrame(current, { zoom: 2 }))
})
test('unchanged pre-edit revision cannot satisfy zoom-then-edit acceptance', () => {
  assert.throws(() => assertNativeZoomFrame(ready(), { zoom: 2, afterRevision: 7 }))
})
test('a ready frame at another requested zoom is rejected', () => {
  assert.throws(() => assertNativeZoomFrame(ready(), { zoom: 3 }))
})
test('optional replay returns to 32 before every target from 1 through 5', () => {
  assert.deepEqual(zoomReplayTargets(false), [8, 32])
  assert.deepEqual(zoomReplayTargets(true), [8, 32, 1, 32, 2, 32, 3, 32, 4, 32, 5])
})
function fakeDomEnv(initialFrame) {
  let now = 100
  const state = structuredClone(initialFrame)
  const observers = []
  const rafCallbacks = new Map()
  let nextRaf = 1
  const timers = new Map()
  let nextTimer = 1
  const env = {
    get devicePixelRatio() { return state.dpr },
    performance: { now: () => now },
    document: {
      body: {},
      querySelectorAll(selector) {
        if (selector === '.kernel-status') return state.status.map(textContent => ({ textContent }))
        if (selector === '.kernel-tiles') return state.tiles.map(dataset => ({ dataset }))
        if (selector === '.kernel-presentation') return state.presentation.map(dataset => ({ dataset }))
        if (selector === '.kernel-compositor') return state.compositor.map(dataset => ({ dataset }))
        return []
      },
    },
    MutationObserver: class {
      constructor(callback) { this.callback = callback; this.active = false }
      observe() { this.active = true; observers.push(this) }
      disconnect() { this.active = false }
    },
    requestAnimationFrame(cb) { const id = nextRaf++; rafCallbacks.set(id, cb); return id },
    cancelAnimationFrame(id) { rafCallbacks.delete(id) },
    setTimeout(cb, delay) { const id = nextTimer++; timers.set(id, { cb, at: now + delay }); return id },
    clearTimeout(id) { timers.delete(id) },
    mutate(elapsed, fn) {
      now += elapsed
      fn(state)
      for (const observer of [...observers]) if (observer.active) observer.callback()
    },
    stepRaf(elapsed) {
      now += elapsed
      const batch = [...rafCallbacks.entries()]
      rafCallbacks.clear()
      for (const [, cb] of batch) cb(now)
    },
    fireTimers(elapsed) {
      now += elapsed
      for (const [id, entry] of [...timers.entries()]) {
        if (entry.at <= now) { timers.delete(id); entry.cb() }
      }
    },
  }
  return env
}
test('observeNativeZoomFrameInDom resolves unquantized on exact MutationObserver flip without 125ms polling (#1507)', async () => {
  const pending = ready()
  pending.tiles[0].detailReady = 'false'
  pending.tiles[0].revision = '6'
  pending.tiles[0].requestedRevision = '7'
  pending.presentation[0].presentationReady = 'false'
  const env = fakeDomEnv(pending)
  const waiter = observeNativeZoomFrameInDom({ zoom: 2, afterRevision: 6, timeoutMs: 60000 }, env)
  env.mutate(17.4, s => {
    s.tiles[0].detailReady = 'true'
    s.tiles[0].revision = '7'
    s.presentation[0].presentationReady = 'true'
  })
  const resolved = await waiter
  assert.equal(Number(resolved.inPageMs.toFixed(1)), 17.4)
  assert.equal(assertNativeZoomFrame(resolved.current, { zoom: 2, afterRevision: 6 }), resolved.current)
})
test('observeNativeZoomFrameInDom falls back to requestAnimationFrame and fast-exits on renderer error or timeout (#1507)', async () => {
  const dprMismatch = ready()
  dprMismatch.dpr = 1
  const rafEnv = fakeDomEnv(dprMismatch)
  const rafWaiter = observeNativeZoomFrameInDom({ zoom: 2, timeoutMs: 60000 }, rafEnv)
  rafEnv.mutate(0, s => { s.dpr = 2 }) // Only update dpr via rAF below: reset and test pure rAF
  const dprEnv2 = fakeDomEnv(dprMismatch)
  const rafWaiter2 = observeNativeZoomFrameInDom({ zoom: 2, timeoutMs: 60000 }, dprEnv2)
  dprMismatch.dpr = 2
  // Directly change state without firing MutationObserver
  dprEnv2.document.querySelectorAll('.kernel-presentation')[0]
  await Promise.resolve()
  // Flip dpr in env without observer notification, then advance rAF:
  const env3 = fakeDomEnv({ ...ready(), dpr: 1 })
  const waiter3 = observeNativeZoomFrameInDom({ zoom: 2, timeoutMs: 60000 }, env3)
  Object.defineProperty(env3, 'devicePixelRatio', { value: 2 })
  env3.stepRaf(8.3)
  const r3 = await waiter3
  assert.equal(Number(r3.inPageMs.toFixed(1)), 8.3)
  assertNativeZoomFrame(r3.current, { zoom: 2 })
  void rafWaiter
  dprEnv2.fireTimers(60001)
  await rafWaiter2

  // Error fast-exit
  const errInit = ready()
  errInit.tiles[0].detailReady = 'false'
  const errEnv = fakeDomEnv(errInit)
  const errWaiter = observeNativeZoomFrameInDom({ zoom: 2, timeoutMs: 60000 }, errEnv)
  errEnv.mutate(5.2, s => { s.status = ['WebGPU Error: GPU surface budget exceeded'] })
  const errResult = await errWaiter
  assert.equal(Number(errResult.inPageMs.toFixed(1)), 5.2)
  assert.throws(() => assertNativeZoomFrame(errResult.current, { zoom: 2 }), /Renderer reported an error/)

  // Page evaluate wrapper
  const fakePage = { evaluate: async (fn, opts) => fn(opts, fakeDomEnv(ready())) }
  const wrapped = await waitForNativeZoomFrame(fakePage, { zoom: 2, afterRevision: 6 })
  assert.equal(wrapped.inPageMs, 0)
  assertNativeZoomFrame(wrapped.current, { zoom: 2, afterRevision: 6 })
})
