import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { acceptExactCpuFallback, acceptStrictHostCpu, assertNativeZoomFrame, describeAcceptedZoomFrame, exactFrameTimeoutMs, observeNativeZoomFrameInDom, summarizeMotionTrace, waitForNativeZoomFrame, wheelZoomStepDelta, zoomReplayTargets } from '../scripts/lib/high-zoom-contract.mjs'
import { ensureEditorLayout, selectNodeExportFormat, verifyNodeExportPreview } from '../scripts/lib/export-panel-controls.mjs'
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
        if (selector === '.kernel-reference') return (state.reference ?? []).map(dataset => ({ dataset }))
        if (selector === 'canvas.kernel-surface') return (state.cpuSurface ?? []).map(dataset => ({
          dataset, width: Number(dataset.bitmapWidth), height: Number(dataset.bitmapHeight),
        }))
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
const exactCpu = () => ({
  dpr: 1.5,
  status: ['CPU · 2631 ms · 190 图层'],
  tiles: [],
  compositor: [],
  presentation: [{
    presentationReady: 'true', presentationBackend: 'cpu', fallbackPhase: 'cpu',
    fallbackReason: 'PREVIEW_CPU_FALLBACK: GPU 显示线程已重置: GPU 画布程序准备超时，请重试',
    presentationState: 'ready', previewActive: 'false',
    displayedDocument: 'fig-doc', requestedDocument: 'fig-doc', displayedEpoch: '4', requestedEpoch: '4',
    cameraX: '40', requestedCameraX: '40', cameraY: '40', requestedCameraY: '40',
    cameraZoom: '1', requestedCameraZoom: '1', pixelRatio: '1.5',
  }],
  reference: [{
    detailReady: 'true', referenceHeld: 'latest', renderer: 'cpu', revision: '7', requestedRevision: '7',
    pixelRatio: '1.5', cameraX: '40', cameraY: '40', cameraZoom: '1',
    frameWidth: '1280', frameHeight: '720', renderScale: '1.5', bitmapWidth: '1920', bitmapHeight: '1080',
  }],
  cpuSurface: [{
    renderer: 'cpu', frameVisible: 'true', bitmapWidth: '1920', bitmapHeight: '1080',
    cameraX: '40', cameraY: '40', cameraZoom: '1',
  }],
})
test('default gate still rejects the documented exact CPU fallback', () => {
  assert.throws(() => assertNativeZoomFrame(exactCpu(), { zoom: 1 }), /Matching ready GPU presentation did not finish/)
})
test('opt-in accepts the documented exact CPU fallback with document, camera, DPR, size, and revision', () => {
  const current = exactCpu()
  assert.equal(assertNativeZoomFrame(current, { zoom: 1, afterRevision: 6, acceptCpuFallback: true }), current)
})
test('opt-in keeps the GPU fidelity contract and still accepts a GPU frame without CPU diagnostics', () => {
  const current = ready()
  assert.equal(assertNativeZoomFrame(current, { zoom: 2, afterRevision: 6, acceptCpuFallback: true }), current)
  const broken = ready()
  broken.compositor[0].missingTextureCount = '2'
  assert.throws(() => assertNativeZoomFrame(broken, { zoom: 2, acceptCpuFallback: true }), /missing textures/)
  const coarse = ready()
  coarse.tiles[0].samplingScale = '2'
  assert.throws(() => assertNativeZoomFrame(coarse, { zoom: 2, acceptCpuFallback: true }), /Native-density WebGPU/)
})
test('opt-in CPU acceptance follows the requested zoom without a WebGPU sampling scale', () => {
  const frame = exactCpu()
  for (const camera of [frame.presentation[0], frame.reference[0], frame.cpuSurface[0]]) camera.cameraZoom = '32'
  frame.presentation[0].requestedCameraZoom = '32'
  assert.equal(assertNativeZoomFrame(frame, { zoom: 32, acceptCpuFallback: true }), frame)
  assert.throws(() => assertNativeZoomFrame(frame, { zoom: 1, acceptCpuFallback: true }), /exact CPU fallback/)
})
for (const [name, change] of [
  ['pending fallback', s => { s.presentation[0].fallbackPhase = 'pending' }],
  ['strict CPU launch', s => { s.presentation[0].fallbackPhase = 'none'; s.presentation[0].fallbackReason = '' }],
  ['missing fallback reason', s => { s.presentation[0].fallbackReason = '' }],
  ['preview CPU frame', s => { s.presentation[0].previewActive = 'true' }],
  ['wrong document', s => { s.presentation[0].displayedDocument = 'other-doc' }],
  ['wrong camera', s => { s.presentation[0].cameraX = '1' }],
  ['wrong pixel ratio', s => { s.presentation[0].pixelRatio = '1' }],
  ['stale revision', s => { s.reference[0].revision = '6' }],
  ['unchanged revision', s => { s.reference[0].revision = '7'; s.reference[0].requestedRevision = '7' }],
  ['wider held bitmap', s => { s.reference[0].referenceHeld = 'wider' }],
  ['CPU detail not ready', s => { s.reference[0].detailReady = 'false' }],
  ['non-CPU renderer', s => { s.reference[0].renderer = 'webgpu' }],
  ['bitmap size drift', s => { s.reference[0].bitmapWidth = '1922'; s.cpuSurface[0].bitmapWidth = '1922' }],
  ['hidden CPU bitmap', s => { s.cpuSurface[0].frameVisible = 'false' }],
  ['bitmap identity mismatch', s => { s.cpuSurface[0].bitmapWidth = '1919' }],
  ['CPU status error', s => { s.status = ['渲染失败'] }],
  ['presentation-only fallback', s => { delete s.reference; delete s.cpuSurface }],
]) test(`opt-in still rejects ${name}`, () => {
  const current = exactCpu()
  change(current)
  const options = { zoom: 1, acceptCpuFallback: true, ...(name === 'unchanged revision' ? { afterRevision: 7 } : {}) }
  assert.throws(() => assertNativeZoomFrame(current, options), /exact CPU fallback|Renderer reported an error/)
})
test('CPU fallback opt-in waits 180s while the GPU frame bound stays 60s', () => {
  assert.equal(exactFrameTimeoutMs(false), 60_000)
  assert.equal(exactFrameTimeoutMs(undefined), 60_000)
  assert.equal(exactFrameTimeoutMs('1'), 60_000)
  assert.equal(exactFrameTimeoutMs(true), 180_000)
})
test('CPU fallback acceptance is an explicit host opt-in', () => {
  const env = {}
  assert.equal(acceptExactCpuFallback([], env), false)
  assert.equal(acceptExactCpuFallback(['--accept-cpu-fallback'], env), true)
  assert.equal(acceptExactCpuFallback([], { FUTUREOX_ACCEPT_CPU_FALLBACK: '1' }), true)
  assert.equal(acceptExactCpuFallback(['--open-only'], { FUTUREOX_ACCEPT_CPU_FALLBACK: '0' }), false)
  assert.equal(acceptExactCpuFallback(['--accept-cpu-fallback'], { FUTUREOX_ACCEPT_CPU_FALLBACK: '0' }), true)
  assert.throws(() => acceptExactCpuFallback([], { FUTUREOX_ACCEPT_CPU_FALLBACK: 'yes' }), /FUTUREOX_ACCEPT_CPU_FALLBACK/)
})
test('observeNativeZoomFrameInDom accepts an exact CPU fallback only when opted in', async () => {
  const pending = exactCpu()
  pending.reference[0].detailReady = 'false'
  pending.presentation[0].presentationReady = 'false'
  const env = fakeDomEnv(pending)
  const denied = await observeNativeZoomFrameInDom({ zoom: 1, timeoutMs: 0 }, env)
  assert.equal(Object.hasOwn(denied.current, 'reference'), false)
  assert.throws(() => assertNativeZoomFrame(denied.current, { zoom: 1 }), /Matching ready GPU presentation did not finish/)
  const opted = observeNativeZoomFrameInDom({ zoom: 1, afterRevision: 6, acceptCpuFallback: true, timeoutMs: 60000 }, env)
  env.mutate(12.5, s => {
    s.reference[0].detailReady = 'true'
    s.presentation[0].presentationReady = 'true'
  })
  const resolved = await opted
  assert.equal(Number(resolved.inPageMs.toFixed(1)), 12.5)
  assert.equal(assertNativeZoomFrame(resolved.current, { zoom: 1, afterRevision: 6, acceptCpuFallback: true }), resolved.current)
  assert.equal(resolved.current.presentation[0].fallbackReason.includes('PREVIEW_CPU_FALLBACK:'), true)
  const page = { evaluate: async (fn, opts) => fn(opts, fakeDomEnv(exactCpu())) }
  const wrapped = await waitForNativeZoomFrame(page, { zoom: 1, afterRevision: 6, acceptCpuFallback: true })
  assert.equal(wrapped.inPageMs, 0)
  assertNativeZoomFrame(wrapped.current, { zoom: 1, afterRevision: 6, acceptCpuFallback: true })
})
test('IddDriver / missing-adapter exact CPU fallback and explicit strict-CPU opt-in preserve pixel/camera/revision contracts (#1881)', async () => {
  const idd = exactCpu()
  idd.presentation[0].fallbackReason = 'GPU_UNAVAILABLE: Hardware WebGPU adapter unavailable (fallback adapter rejected)'
  assert.throws(() => assertNativeZoomFrame(idd, { zoom: 1 }), /Matching ready GPU presentation did not finish/)
  assert.equal(assertNativeZoomFrame(idd, { zoom: 1, afterRevision: 6, acceptCpuFallback: true }), idd)
  assert.deepEqual(describeAcceptedZoomFrame(idd), {
    presentationBackend: 'cpu',
    fallbackPhase: 'cpu',
    fallbackReason: idd.presentation[0].fallbackReason,
    revision: 7,
    density: 1.5,
    frameWidth: 1280,
    frameHeight: 720,
    bitmapWidth: 1920,
    bitmapHeight: 1080,
  })
  assert.deepEqual(describeAcceptedZoomFrame(ready()), {
    presentationBackend: 'gpu',
    fallbackPhase: 'none',
    fallbackReason: '',
    revision: 7,
    density: 4,
  })

  // Explicit strict-CPU opt-in accepts exact CPU under host cpuOnly policy, never fallbackPhase=cpu without --accept-cpu-fallback, and never blank/stale frames.
  assert.equal(acceptStrictHostCpu([], {}), false)
  assert.equal(acceptStrictHostCpu(['--accept-strict-cpu'], {}), true)
  assert.equal(acceptStrictHostCpu([], { FUTUREOX_ACCEPT_STRICT_CPU: '1' }), true)
  assert.throws(() => acceptStrictHostCpu([], { FUTUREOX_ACCEPT_STRICT_CPU: 'true' }), /FUTUREOX_ACCEPT_STRICT_CPU/)
  assert.equal(exactFrameTimeoutMs(false, true), 180_000)

  const strict = exactCpu()
  strict.presentation[0].fallbackPhase = 'none'
  strict.presentation[0].fallbackReason = ''
  assert.throws(() => assertNativeZoomFrame(strict, { zoom: 1, acceptCpuFallback: true }), /exact CPU fallback/)
  assert.throws(() => assertNativeZoomFrame(idd, { zoom: 1, acceptStrictCpu: true }), /exact CPU fallback/)
  assert.equal(assertNativeZoomFrame(strict, { zoom: 1, afterRevision: 6, acceptStrictCpu: true }), strict)
  const hiddenStrict = structuredClone(strict)
  hiddenStrict.cpuSurface[0].frameVisible = 'false'
  assert.throws(() => assertNativeZoomFrame(hiddenStrict, { zoom: 1, acceptStrictCpu: true }), /exact CPU fallback/)
  const page = { evaluate: async (fn, opts) => fn(opts, fakeDomEnv(strict)) }
  const waited = await waitForNativeZoomFrame(page, { zoom: 1, afterRevision: 6, acceptStrictCpu: true })
  assertNativeZoomFrame(waited.current, { zoom: 1, afterRevision: 6, acceptStrictCpu: true })
})

test('#5049 wheel zoom sequence reaches 32x without overshoot, motion tolerance stays isolated from strict 3200% checks, and rAF trace rejects negative intervals', async () => {
  const initial = 0.45733610822060355
  const delta = wheelZoomStepDelta(initial, 32, 60)
  let zoom = initial
  for (let i = 0; i < 60; i++) {
    zoom = Math.max(0.01, Math.min(256, zoom * Math.exp(-delta * 0.003)))
  }
  assert.ok(Math.abs(zoom - 32) < 1e-12, `60 wheel steps drifted to ${zoom}`)

  const near32 = ready()
  const settledZoom = '31.999999999999996'
  near32.presentation[0].cameraZoom = settledZoom
  near32.presentation[0].requestedCameraZoom = settledZoom
  near32.tiles[0].requestedCameraZoom = settledZoom
  near32.tiles[0].samplingScale = String(Number(settledZoom) * 2)
  // Default strict check rejects float drift (preserving exact 3200% spinbutton contract).
  assert.throws(() => assertNativeZoomFrame(near32, { zoom: 32 }))
  // Wheel-motion convergence check accepts continuous float convergence when settled and full-density.
  assert.equal(assertNativeZoomFrame(near32, { zoom: 32, zoomTolerance: 0.05 }), near32)
  const env = fakeDomEnv(near32)
  const resolved = await observeNativeZoomFrameInDom({ zoom: 32, zoomTolerance: 0.05, timeoutMs: 0 }, env)
  assertNativeZoomFrame(resolved.current, { zoom: 32, zoomTolerance: 0.05 })

  // Overshot 32.096x (old extra -1 bug) is still rejected even under 0.05 tolerance.
  const overshot = structuredClone(near32)
  overshot.presentation[0].cameraZoom = '32.09614141981435'
  overshot.presentation[0].requestedCameraZoom = '32.09614141981435'
  overshot.tiles[0].requestedCameraZoom = '32.09614141981435'
  overshot.tiles[0].samplingScale = String(32.09614141981435 * 2)
  assert.throws(() => assertNativeZoomFrame(overshot, { zoom: 32, zoomTolerance: 0.05 }))

  // Unsettled cameraZoom !== requestedCameraZoom is still rejected under tolerance.
  const unsettled = structuredClone(near32)
  unsettled.presentation[0].cameraZoom = '31.99'
  assert.throws(() => assertNativeZoomFrame(unsettled, { zoom: 32, zoomTolerance: 0.05 }))

  // Consecutive rAF deltas starting from 2nd callback stay non-negative even when first vsync < performance.now().
  const rafTimestamps = [94.835, 111.5, 128.167, 144.834]
  let previous = null
  const trace = []
  for (const now of rafTimestamps) {
    if (previous !== null) trace.push({ milliseconds: now - previous, zoom: 32, cameraLag: 0 })
    previous = now
  }
  const summary = summarizeMotionTrace(trace)
  assert.equal(summary.frames, 3)
  assert.ok(summary.p50 > 16 && summary.p50 < 17)
  assert.equal(summary.over33ms, 0)
  assert.throws(() => summarizeMotionTrace([{ milliseconds: -5.165, zoom: 0.5, cameraLag: 0 }]), /non-negative/)
})

test('#5048 selectNodeExportFormat and ensureEditorLayout drive custom listbox triggers without calling selectOption', async () => {
  const clicks = []
  let currentValue = 'jpeg'
  const mockControl = {
    async waitFor() {},
    async evaluate(fn) {
      return fn({
        tagName: 'BUTTON',
        getAttribute: name => (name === 'aria-haspopup' ? 'listbox' : name === 'data-value' ? currentValue : null),
      })
    },
    async click() { clicks.push('trigger') },
    async selectOption() { throw new Error('Element is not a <select> element') },
  }
  const mockOption = {
    async waitFor() {},
    async click() { clicks.push('option:png'); currentValue = 'png' },
  }
  const mockListbox = {
    async waitFor() {},
    locator(selector) {
      assert.equal(selector, '[role="option"][data-value="png"]')
      return mockOption
    },
  }
  const mockPanel = {
    getByLabel(label) {
      assert.equal(label, '导出格式 1')
      return mockControl
    },
  }
  let activeMode = 'figma'
  const mockPage = {
    getByRole(role, opts) {
      assert.equal(role, 'listbox')
      assert.equal(opts.name, '导出格式 1')
      return mockListbox
    },
    locator(selector) {
      if (selector === '.ui-mode-switch') {
        return {
          getByRole(_role, opts) {
            return {
              async isVisible() { return true },
              async click() { activeMode = opts.name.toLowerCase(); clicks.push(`layout:${activeMode}`) },
            }
          },
        }
      }
      return { selector }
    },
  }
  const mockExpect = target => ({
    async toHaveAttribute(attr, expected) {
      assert.equal(attr, 'data-value')
      assert.equal(currentValue, expected)
    },
    async toBeVisible() {
      assert.equal(target.selector, `.editor-shell[data-ui-mode="${activeMode}"]`)
    },
  })

  await ensureEditorLayout(mockPage, mockExpect, 'sketch')
  assert.equal(activeMode, 'sketch')
  await selectNodeExportFormat(mockPage, mockPanel, mockExpect, 'png')
  assert.deepEqual(clicks, ['layout:sketch', 'trigger', 'option:png'])

  // Already-selected PNG value does not needlessly reopen the listbox.
  clicks.length = 0
  await selectNodeExportFormat(mockPage, mockPanel, mockExpect, 'png')
  assert.deepEqual(clicks, [])
})

const previewExpect = target => ({
  async toBeVisible({ timeout } = {}) {
    await target.waitFor({ state: 'visible', timeout })
  },
})

function figmaPreviewPanel({ outputSize, previewSize = [outputSize.width, outputSize.height], open = false, missing = false, caption = `${outputSize.width} × ${outputSize.height}` }) {
  const clicks = []
  const state = { open }
  const checkEntry = async () => {
    if (missing) throw new Error('Figma live preview entry is missing')
  }
  const summary = { async waitFor() { await checkEntry() } }
  const image = {
    async waitFor() { await checkEntry(); if (!state.open) throw new Error('Figma live preview image is hidden') },
    async evaluate(fn) {
      await checkEntry()
      return fn({ complete: true, naturalWidth: previewSize[0], naturalHeight: previewSize[1] })
    },
  }
  const captionLocator = {
    async waitFor() { await checkEntry() },
    async textContent() { return caption },
  }
  const details = {
    locator(selector) {
      if (selector === 'summary') return summary
      if (selector === '[data-testid="node-export-live-preview-img"]') return image
      if (selector === '.node-export-live-preview-box > span.muted') return captionLocator
      throw new Error(`Unexpected Figma preview selector: ${selector}`)
    },
    async evaluate(fn) { return fn({ hasAttribute: name => name === 'open' && state.open }) },
  }
  const panel = {
    async getAttribute(name) { assert.equal(name, 'data-ui-mode'); return 'figma' },
    locator(selector) { assert.equal(selector, 'details.node-export-live-preview'); return details },
  }
  const click = async (label, target) => {
    clicks.push(label)
    assert.equal(target, summary)
    state.open = true
  }
  return { panel, click, clicks, state }
}

function sketchPreviewPanel({ outputSize, previewSize = [outputSize.width, outputSize.height], missing = false }) {
  const clicks = []
  const state = { generated: false }
  const generate = {
    async waitFor() { if (missing) throw new Error('Sketch preview-and-export button is missing') },
  }
  const image = {
    async waitFor() {
      if (missing || !state.generated) throw new Error('Sketch layer export preview is missing')
    },
    async evaluate(fn) {
      return fn({ complete: true, naturalWidth: previewSize[0], naturalHeight: previewSize[1] })
    },
  }
  const panel = {
    async getAttribute(name) { assert.equal(name, 'data-ui-mode'); return 'sketch' },
    getByRole(role, options) {
      assert.equal(role, 'button')
      assert.equal(options.name, '预览并导出此图层')
      assert.equal(options.exact, true)
      return generate
    },
    getByAltText(text, options) {
      assert.equal(text, '图层导出预览 1')
      assert.equal(options.exact, true)
      return image
    },
  }
  const click = async (label, target) => {
    clicks.push(label)
    assert.equal(target, generate)
    state.generated = true
  }
  return { panel, click, clicks, state }
}

test('#5312 Figma layout verifies its live preview entry, output caption and preview pixels', async () => {
  const fixture = figmaPreviewPanel({ outputSize: { width: 140, height: 90 } })
  const result = await verifyNodeExportPreview(fixture.panel, previewExpect, {
    click: fixture.click,
    expectedSize: { width: 140, height: 90 },
  })
  assert.deepEqual(result, {
    layout: 'figma',
    previewSize: [140, 90],
    outputSize: [140, 90],
    caption: '140 × 90',
  })
  assert.deepEqual(fixture.clicks, ['open Figma layer live preview'])
  assert.equal(fixture.state.open, true)
})

test('#5312 Figma live preview reports output dimensions when the thumbnail is fitted', async () => {
  const fixture = figmaPreviewPanel({
    outputSize: { width: 480, height: 300 },
    previewSize: [240, 150],
    open: true,
  })
  const result = await verifyNodeExportPreview(fixture.panel, previewExpect, {
    click: fixture.click,
    expectedSize: { width: 480, height: 300 },
  })
  assert.deepEqual(result.previewSize, [240, 150])
  assert.deepEqual(result.outputSize, [480, 300])
  assert.equal(result.caption, '480 × 300')
  assert.deepEqual(fixture.clicks, [])
})

test('#5312 Sketch layout still verifies the preview-and-export button and resulting image pixels', async () => {
  const fixture = sketchPreviewPanel({ outputSize: { width: 120, height: 80 } })
  const result = await verifyNodeExportPreview(fixture.panel, previewExpect, {
    click: fixture.click,
    expectedSize: { width: 120, height: 80 },
  })
  assert.deepEqual(result, {
    layout: 'sketch',
    previewSize: [120, 80],
    outputSize: [120, 80],
  })
  assert.deepEqual(fixture.clicks, ['generate Sketch layer preview'])
  assert.equal(fixture.state.generated, true)
})

test('#5312 preview verification fails closed for missing layout entries and mismatched dimensions', async () => {
  const click = async () => {}
  await assert.rejects(
    verifyNodeExportPreview({ async getAttribute() { return null } }, previewExpect, {
      click,
      expectedSize: { width: 10, height: 10 },
    }),
    /data-ui-mode|layout must be/,
  )
  await assert.rejects(
    verifyNodeExportPreview({ async getAttribute() { return 'legacy' } }, previewExpect, {
      click,
      expectedSize: { width: 10, height: 10 },
    }),
    /layout must be/,
  )
  await assert.rejects(
    verifyNodeExportPreview(figmaPreviewPanel({ outputSize: { width: 140, height: 90 }, missing: true }).panel, previewExpect, {
      click,
      expectedSize: { width: 140, height: 90 },
    }),
    /Figma live preview entry is missing/,
  )
  await assert.rejects(
    verifyNodeExportPreview(sketchPreviewPanel({ outputSize: { width: 120, height: 80 }, missing: true }).panel, previewExpect, {
      click,
      expectedSize: { width: 120, height: 80 },
    }),
    /Sketch preview-and-export button is missing/,
  )
  const captionMismatch = figmaPreviewPanel({
    outputSize: { width: 140, height: 90 },
    caption: '141 × 90',
    open: true,
  })
  await assert.rejects(
    verifyNodeExportPreview(captionMismatch.panel, previewExpect, {
      click: captionMismatch.click,
      expectedSize: { width: 140, height: 90 },
    }),
    /caption must report the actual output dimensions/,
  )
  const pixelMismatch = sketchPreviewPanel({
    outputSize: { width: 120, height: 80 },
    previewSize: [119, 80],
  })
  await assert.rejects(
    verifyNodeExportPreview(pixelMismatch.panel, previewExpect, {
      click: pixelMismatch.click,
      expectedSize: { width: 120, height: 80 },
    }),
    /must match the expected output dimensions/,
  )
  await assert.rejects(
    verifyNodeExportPreview(sketchPreviewPanel({ outputSize: { width: 120, height: 80 } }).panel, previewExpect, {
      click,
      expectedSize: { width: 0, height: 80 },
    }),
    /positive integers/,
  )
})

test('#5312 source contract keeps Figma live preview and Sketch export button entries separate', async () => {
  const script = await readFile(new URL('../scripts/check-canvas-interaction.mjs', import.meta.url), 'utf8')
  const helper = await readFile(new URL('../scripts/lib/export-panel-controls.mjs', import.meta.url), 'utf8')
  const panel = await readFile(new URL('../../design-client/src/NodeExportPanel.tsx', import.meta.url), 'utf8')
  assert.match(script, /verifyNodeExportPreview\(/)
  assert.equal(script.includes('预览并导出此图层'), false, 'check-canvas-interaction must branch through the layout-aware helper')
  const previewCall = script.indexOf('verifyNodeExportPreview(')
  const clipboardFollowUp = script.indexOf("await click('rectangle selection before PNG copy'")
  assert.ok(clipboardFollowUp > previewCall, 'The PNG clipboard and paste checks must still run after layer preview verification')
  assert.match(helper, /data-ui-mode/)
  assert.match(helper, /details\.node-export-live-preview/)
  assert.match(helper, /data-testid="node-export-live-preview-img"/)
  assert.match(helper, /预览并导出此图层/)
  assert.match(helper, /图层导出预览 1/)
  assert.match(panel, /!figmaMode && !!node\.exportSettings\?\.length && <button[^>]*>.*tr\('预览并导出此图层'\).*<\/button>/)
  assert.match(panel, /data-testid="node-export-live-preview-img"/)
})
