import assert from 'node:assert/strict'
// DOM-published renderer/ownership contract, NOT pixel or physical-frame proof.
// Callers hash the displayed bitmap. The default contract stays native-density
// WebGPU. acceptCpuFallback additionally accepts a committed exact CPU fallback
// (presentation backend cpu, fallback phase cpu) with the same document, camera,
// DPR, size, and revision checks. It never relaxes a GPU presenter.
const finite = value => value !== undefined && value !== '' && Number.isFinite(Number(value))
const zoomMatches = (actual, expected, tolerance = 0) => {
  if (!expected) return true
  if (!finite(actual)) return false
  const value = Number(actual)
  return tolerance > 0 ? Math.abs(value - expected) <= tolerance : value === expected
}
const cameraSettled = frame => ['X', 'Y', 'Zoom'].every(axis => finite(frame[`camera${axis}`]) && Number(frame[`camera${axis}`]) === Number(frame[`requestedCamera${axis}`]))
const sameCamera = (frame, presenter) => ['X', 'Y', 'Zoom'].every(axis => finite(frame[`camera${axis}`]) && Number(frame[`camera${axis}`]) === Number(presenter[`camera${axis}`]))
function gpuPresenter(current, zoom, zoomTolerance = 0) {
  return current.presentation.find(frame => frame.presentationReady === 'true' && frame.presentationBackend === 'gpu' &&
    frame.previewActive === 'false' && frame.displayedDocument && frame.displayedDocument === frame.requestedDocument &&
    finite(frame.displayedEpoch) && frame.displayedEpoch === frame.requestedEpoch &&
    cameraSettled(frame) &&
    Number(frame.pixelRatio) === current.dpr && zoomMatches(frame.requestedCameraZoom, zoom, zoomTolerance))
}
function gpuTilesReady(current, presenter, zoom, afterRevision, zoomTolerance = 0) {
  return Array.isArray(current.tiles) && current.tiles.some(tile => tile.detailReady === 'true' && tile.previewActive === 'false' &&
    tile.renderer === 'webgpu' && finite(tile.samplingScale) && finite(tile.requestedCameraZoom) &&
    Number(tile.samplingScale) >= Number(tile.requestedCameraZoom) * current.dpr * .999 &&
    Number(tile.requestedCameraZoom) === Number(presenter.requestedCameraZoom) &&
    finite(tile.revision) && finite(tile.requestedRevision) && Number(tile.revision) === Number(tile.requestedRevision) &&
    (afterRevision === undefined || Number(tile.revision) > afterRevision) &&
    zoomMatches(tile.requestedCameraZoom, zoom, zoomTolerance))
}
function exactBitmap(width, height, scale, bitmapWidth, bitmapHeight) {
  const w = Number(width), h = Number(height), s = Number(scale), bw = Number(bitmapWidth), bh = Number(bitmapHeight)
  return w > 0 && h > 0 && s > 0 && bw >= 1 && bh >= 1 && Math.abs(bw - w * s) < 1.001 && Math.abs(bh - h * s) < 1.001
}
function cpuPresenter(current, zoom, acceptStrictCpu = false, zoomTolerance = 0) {
  return current.presentation.find(frame => frame.presentationReady === 'true' && frame.presentationBackend === 'cpu' &&
    (frame.fallbackPhase === 'cpu' && typeof frame.fallbackReason === 'string' && frame.fallbackReason.length > 0 ||
      acceptStrictCpu === true && (frame.fallbackPhase === 'none' || !frame.fallbackPhase) && !frame.fallbackReason) &&
    frame.previewActive === 'false' && frame.displayedDocument && frame.displayedDocument === frame.requestedDocument &&
    finite(frame.displayedEpoch) && frame.displayedEpoch === frame.requestedEpoch &&
    cameraSettled(frame) &&
    Number(frame.pixelRatio) === current.dpr && zoomMatches(frame.requestedCameraZoom, zoom, zoomTolerance))
}
function cpuFrameReady(current, presenter, zoom, afterRevision, zoomTolerance = 0) {
  const reference = Array.isArray(current.reference) && current.reference.find(frame => frame.detailReady === 'true' &&
    frame.referenceHeld === 'latest' && frame.renderer === 'cpu' &&
    finite(frame.revision) && finite(frame.requestedRevision) && Number(frame.revision) === Number(frame.requestedRevision) &&
    (afterRevision === undefined || Number(frame.revision) > afterRevision) &&
    Number(frame.pixelRatio) === current.dpr && sameCamera(frame, presenter) &&
    exactBitmap(frame.frameWidth, frame.frameHeight, frame.renderScale, frame.bitmapWidth, frame.bitmapHeight) &&
    zoomMatches(frame.cameraZoom, zoom, zoomTolerance))
  return !!reference && Array.isArray(current.cpuSurface) && current.cpuSurface.some(canvas => canvas.frameVisible === 'true' &&
    canvas.renderer === 'cpu' && Number(canvas.bitmapWidth) === Number(reference.bitmapWidth) &&
    Number(canvas.bitmapHeight) === Number(reference.bitmapHeight) && sameCamera(canvas, presenter))
}
// The documented Windows cold-start handoff can commit after the first GPU
// programs compile (measured 74–155 s). The strict GPU wait stays 60 s.
export function exactFrameTimeoutMs(acceptCpuFallback, acceptStrictCpu = false) {
  return acceptCpuFallback === true || acceptStrictCpu === true ? 180_000 : 60_000
}
export function acceptExactCpuFallback(args, env = process.env) {
  const value = env.FUTUREOX_ACCEPT_CPU_FALLBACK
  if (value !== undefined && value !== '' && value !== '0' && value !== '1')
    throw new TypeError('FUTUREOX_ACCEPT_CPU_FALLBACK must be 1 or unset')
  return args.includes('--accept-cpu-fallback') || value === '1'
}
export function acceptStrictHostCpu(args, env = process.env) {
  const value = env.FUTUREOX_ACCEPT_STRICT_CPU
  if (value !== undefined && value !== '' && value !== '0' && value !== '1')
    throw new TypeError('FUTUREOX_ACCEPT_STRICT_CPU must be 1 or unset')
  return args.includes('--accept-strict-cpu') || value === '1'
}
export function describeAcceptedZoomFrame(current) {
  const presenter = Array.isArray(current?.presentation)
    ? current.presentation.find(frame => frame.presentationReady === 'true' && frame.previewActive === 'false')
    : undefined
  if (!presenter) return undefined
  if (presenter.presentationBackend === 'cpu') {
    const reference = Array.isArray(current.reference)
      ? current.reference.find(frame => frame.detailReady === 'true' && frame.renderer === 'cpu')
      : undefined
    return {
      presentationBackend: 'cpu',
      fallbackPhase: presenter.fallbackPhase || 'none',
      fallbackReason: presenter.fallbackReason || '',
      ...(reference ? {
        revision: Number(reference.revision),
        density: Number(reference.renderScale),
        frameWidth: Number(reference.frameWidth),
        frameHeight: Number(reference.frameHeight),
        bitmapWidth: Number(reference.bitmapWidth),
        bitmapHeight: Number(reference.bitmapHeight),
      } : {}),
    }
  }
  const tile = Array.isArray(current.tiles)
    ? current.tiles.find(item => item.detailReady === 'true' && item.renderer === 'webgpu')
    : undefined
  return {
    presentationBackend: presenter.presentationBackend || 'gpu',
    fallbackPhase: presenter.fallbackPhase || 'none',
    fallbackReason: presenter.fallbackReason || '',
    ...(tile ? { revision: Number(tile.revision), density: Number(tile.samplingScale) } : {}),
  }
}
export function wheelZoomStepDelta(initialZoom, targetZoom, steps = 60, coefficient = 0.003) {
  assert.ok(Number.isFinite(initialZoom) && initialZoom > 0, 'initialZoom must be positive')
  assert.ok(Number.isFinite(targetZoom) && targetZoom > 0, 'targetZoom must be positive')
  assert.ok(Number.isInteger(steps) && steps > 0, 'steps must be a positive integer')
  return -Math.log(targetZoom / initialZoom) / coefficient / steps
}
export function summarizeMotionTrace(trace) {
  assert.ok(Array.isArray(trace), 'motion trace must be an array')
  const times = trace.map(frame => frame.milliseconds)
  assert.ok(times.every(value => Number.isFinite(value) && value >= 0), 'rAF frame intervals must be non-negative')
  const sorted = [...times].sort((a, b) => a - b)
  return {
    frames: sorted.length,
    p50: sorted.length ? sorted[Math.floor(sorted.length * 0.5)] : null,
    p95: sorted.length ? sorted[Math.floor(sorted.length * 0.95)] : null,
    max: sorted.length ? sorted.at(-1) : null,
    over33ms: sorted.filter(value => value > 33.5).length,
    trace,
  }
}
export function assertNativeZoomFrame(current, { zoom, zoomTolerance = 0, afterRevision, acceptCpuFallback = false, acceptStrictCpu = false } = {}) {
  assert.ok(current && Number.isFinite(current.dpr) && current.dpr > 0, 'Valid display pixel ratio is required')
  assert.ok(Array.isArray(current.status) && current.status.every(text => !/Error|超限|超过|失败/.test(text)), 'Renderer reported an error')
  assert.ok(Array.isArray(current.presentation) && current.presentation.length > 0, 'Presentation is absent')
  const presenter = gpuPresenter(current, zoom, zoomTolerance)
  if (presenter) {
    assert.ok(gpuTilesReady(current, presenter, zoom, afterRevision, zoomTolerance), 'Native-density WebGPU frame did not finish at the requested revision')
    assert.ok(Array.isArray(current.compositor) && current.compositor.length > 0, 'GPU compositor is absent')
    assert.ok(current.compositor.every(canvas => finite(canvas.missingTextureCount) && Number(canvas.missingTextureCount) === 0), 'GPU compositor has missing textures or missing diagnostics')
    return current
  }
  if (acceptCpuFallback === true || acceptStrictCpu === true) {
    const cpu = cpuPresenter(current, zoom, acceptStrictCpu === true, zoomTolerance)
    if (cpu && (acceptCpuFallback === true || cpu.fallbackPhase !== 'cpu')) {
      assert.ok(cpuFrameReady(current, cpu, zoom, afterRevision, zoomTolerance), 'Matching ready exact CPU fallback did not finish')
      return current
    }
    assert.fail('Matching ready exact CPU fallback did not finish')
  }
  assert.ok(presenter, 'Matching ready GPU presentation did not finish')
  return current
}
export function zoomReplayTargets(enabled) {
  return enabled ? [8, 32, 1, 32, 2, 32, 3, 32, 4, 32, 5] : [8, 32]
}
// Self-contained browser waiter for page.evaluate (no outer module closures).
export function observeNativeZoomFrameInDom(options = {}, env = globalThis) {
  const { zoom, zoomTolerance = 0, afterRevision, timeoutMs = 60000, acceptCpuFallback = false, acceptStrictCpu = false } = options
  const cpuFallback = acceptCpuFallback === true
  const strictCpu = acceptStrictCpu === true
  const allowCpu = cpuFallback || strictCpu
  const { document, MutationObserver, requestAnimationFrame, cancelAnimationFrame, setTimeout, clearTimeout, performance } = env
  const started = performance.now()
  const isFiniteValue = value => value !== undefined && value !== '' && Number.isFinite(Number(value))
  const matchesZoom = value => {
    if (!zoom) return true
    if (!isFiniteValue(value)) return false
    const numeric = Number(value)
    return zoomTolerance > 0 ? Math.abs(numeric - zoom) <= zoomTolerance : numeric === zoom
  }
  const snapshot = () => ({
    dpr: env.devicePixelRatio,
    status: [...document.querySelectorAll('.kernel-status')].map(node => node.textContent ?? ''),
    tiles: [...document.querySelectorAll('.kernel-tiles')].map(node => ({ ...node.dataset })),
    presentation: [...document.querySelectorAll('.kernel-presentation')].map(node => ({ ...node.dataset })),
    compositor: [...document.querySelectorAll('.kernel-compositor')].map(node => ({ ...node.dataset })),
    ...(allowCpu ? {
      reference: [...document.querySelectorAll('.kernel-reference')].map(node => ({ ...node.dataset })),
      cpuSurface: [...document.querySelectorAll('canvas.kernel-surface')].map(node => ({
        ...node.dataset,
        bitmapWidth: String(node.width),
        bitmapHeight: String(node.height),
      })),
    } : {}),
  })
  const hasError = current => Array.isArray(current.status) && current.status.some(text => /Error|超限|超过|失败/.test(text))
  const settled = frame => ['X', 'Y', 'Zoom'].every(axis => isFiniteValue(frame[`camera${axis}`]) && Number(frame[`camera${axis}`]) === Number(frame[`requestedCamera${axis}`]))
  const matchesCamera = (frame, presenter) => ['X', 'Y', 'Zoom'].every(axis => isFiniteValue(frame[`camera${axis}`]) && Number(frame[`camera${axis}`]) === Number(presenter[`camera${axis}`]))
  const bitmapMatches = (width, height, scale, bitmapWidth, bitmapHeight) => {
    const w = Number(width), h = Number(height), s = Number(scale), bw = Number(bitmapWidth), bh = Number(bitmapHeight)
    return w > 0 && h > 0 && s > 0 && bw >= 1 && bh >= 1 && Math.abs(bw - w * s) < 1.001 && Math.abs(bh - h * s) < 1.001
  }
  const matches = current => {
    if (!current || !Number.isFinite(current.dpr) || current.dpr <= 0 || hasError(current)) return false
    if (!Array.isArray(current.presentation) || current.presentation.length === 0) return false
    const presenter = current.presentation.find(frame => frame.presentationReady === 'true' && frame.presentationBackend === 'gpu' &&
      frame.previewActive === 'false' && frame.displayedDocument && frame.displayedDocument === frame.requestedDocument &&
      isFiniteValue(frame.displayedEpoch) && frame.displayedEpoch === frame.requestedEpoch &&
      settled(frame) &&
      Number(frame.pixelRatio) === current.dpr && matchesZoom(frame.requestedCameraZoom))
    if (presenter) {
      if (!Array.isArray(current.tiles) || !current.tiles.some(tile => tile.detailReady === 'true' && tile.previewActive === 'false' &&
        tile.renderer === 'webgpu' && isFiniteValue(tile.samplingScale) && isFiniteValue(tile.requestedCameraZoom) &&
        Number(tile.samplingScale) >= Number(tile.requestedCameraZoom) * current.dpr * .999 &&
        Number(tile.requestedCameraZoom) === Number(presenter.requestedCameraZoom) &&
        isFiniteValue(tile.revision) && isFiniteValue(tile.requestedRevision) && Number(tile.revision) === Number(tile.requestedRevision) &&
        (afterRevision === undefined || Number(tile.revision) > afterRevision) &&
        matchesZoom(tile.requestedCameraZoom))) return false
      if (!Array.isArray(current.compositor) || current.compositor.length === 0) return false
      return current.compositor.every(canvas => isFiniteValue(canvas.missingTextureCount) && Number(canvas.missingTextureCount) === 0)
    }
    if (!allowCpu) return false
    const cpu = current.presentation.find(frame => frame.presentationReady === 'true' && frame.presentationBackend === 'cpu' &&
      (cpuFallback && frame.fallbackPhase === 'cpu' && typeof frame.fallbackReason === 'string' && frame.fallbackReason.length > 0 ||
        strictCpu && (frame.fallbackPhase === 'none' || !frame.fallbackPhase) && !frame.fallbackReason) &&
      frame.previewActive === 'false' && frame.displayedDocument && frame.displayedDocument === frame.requestedDocument &&
      isFiniteValue(frame.displayedEpoch) && frame.displayedEpoch === frame.requestedEpoch &&
      settled(frame) &&
      Number(frame.pixelRatio) === current.dpr && matchesZoom(frame.requestedCameraZoom))
    if (!cpu) return false
    const reference = Array.isArray(current.reference) && current.reference.find(frame => frame.detailReady === 'true' &&
      frame.referenceHeld === 'latest' && frame.renderer === 'cpu' &&
      isFiniteValue(frame.revision) && isFiniteValue(frame.requestedRevision) && Number(frame.revision) === Number(frame.requestedRevision) &&
      (afterRevision === undefined || Number(frame.revision) > afterRevision) &&
      Number(frame.pixelRatio) === current.dpr && matchesCamera(frame, cpu) &&
      bitmapMatches(frame.frameWidth, frame.frameHeight, frame.renderScale, frame.bitmapWidth, frame.bitmapHeight) &&
      matchesZoom(frame.cameraZoom))
    return !!reference && Array.isArray(current.cpuSurface) && current.cpuSurface.some(canvas => canvas.frameVisible === 'true' &&
      canvas.renderer === 'cpu' && Number(canvas.bitmapWidth) === Number(reference.bitmapWidth) &&
      Number(canvas.bitmapHeight) === Number(reference.bitmapHeight) && matchesCamera(canvas, cpu))
  }
  const initial = snapshot()
  if (hasError(initial) || matches(initial) || timeoutMs <= 0)
    return Promise.resolve({ current: initial, inPageMs: Math.max(0, performance.now() - started) })
  return new Promise(resolve => {
    let settledFrame = false, rafId = 0, timerId, observer
    const finish = current => {
      if (settledFrame) return
      settledFrame = true
      observer?.disconnect()
      if (rafId) cancelAnimationFrame(rafId)
      clearTimeout(timerId)
      resolve({ current, inPageMs: Math.max(0, performance.now() - started) })
    }
    const check = () => {
      if (settledFrame) return
      const current = snapshot()
      if (hasError(current) || matches(current) || performance.now() - started >= timeoutMs) finish(current)
    }
    if (typeof MutationObserver === 'function' && document.body) {
      observer = new MutationObserver(check)
      observer.observe(document.body, { attributes: true, subtree: true, childList: true, characterData: true })
    }
    const tick = () => {
      check()
      if (!settledFrame) rafId = requestAnimationFrame(tick)
    }
    rafId = requestAnimationFrame(tick)
    timerId = setTimeout(() => finish(snapshot()), timeoutMs)
  })
}
export async function waitForNativeZoomFrame(page, { zoom, zoomTolerance = 0, afterRevision, timeoutMs = 60000, acceptCpuFallback = false, acceptStrictCpu = false } = {}) {
  const started = performance.now()
  const { current, inPageMs } = await page.evaluate(observeNativeZoomFrameInDom, { zoom, zoomTolerance, afterRevision, timeoutMs, acceptCpuFallback, acceptStrictCpu })
  return { current, ms: Math.round(performance.now() - started), inPageMs: Number(inPageMs.toFixed(2)) }
}
