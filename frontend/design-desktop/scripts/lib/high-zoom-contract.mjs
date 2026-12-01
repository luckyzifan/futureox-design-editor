import assert from 'node:assert/strict'
// DOM-published renderer/ownership contract, NOT pixel or physical-frame proof.
const finite = value => value !== undefined && value !== '' && Number.isFinite(Number(value))
export function assertNativeZoomFrame(current, { zoom, afterRevision } = {}) {
  assert.ok(current && Number.isFinite(current.dpr) && current.dpr > 0, 'Valid display pixel ratio is required')
  assert.ok(Array.isArray(current.status) && current.status.every(text => !/Error|超限|超过|失败/.test(text)), 'Renderer reported an error')
  assert.ok(Array.isArray(current.presentation) && current.presentation.length > 0, 'Presentation is absent')
  const presenter = current.presentation.find(frame => frame.presentationReady === 'true' && frame.presentationBackend === 'gpu' &&
    frame.previewActive === 'false' && frame.displayedDocument && frame.displayedDocument === frame.requestedDocument &&
    finite(frame.displayedEpoch) && frame.displayedEpoch === frame.requestedEpoch &&
    ['X', 'Y', 'Zoom'].every(axis => finite(frame[`camera${axis}`]) && Number(frame[`camera${axis}`]) === Number(frame[`requestedCamera${axis}`])) &&
    Number(frame.pixelRatio) === current.dpr && (!zoom || Number(frame.requestedCameraZoom) === zoom))
  assert.ok(presenter, 'Matching ready GPU presentation did not finish')
  assert.ok(Array.isArray(current.tiles) && current.tiles.some(tile => tile.detailReady === 'true' && tile.previewActive === 'false' &&
    tile.renderer === 'webgpu' && finite(tile.samplingScale) && finite(tile.requestedCameraZoom) &&
    Number(tile.samplingScale) >= Number(tile.requestedCameraZoom) * current.dpr * .999 &&
    Number(tile.requestedCameraZoom) === Number(presenter.requestedCameraZoom) &&
    finite(tile.revision) && finite(tile.requestedRevision) && Number(tile.revision) === Number(tile.requestedRevision) &&
    (afterRevision === undefined || Number(tile.revision) > afterRevision) &&
    (!zoom || Number(tile.requestedCameraZoom) === zoom)), 'Native-density WebGPU frame did not finish at the requested revision')
  assert.ok(Array.isArray(current.compositor) && current.compositor.length > 0, 'GPU compositor is absent')
  assert.ok(current.compositor.every(canvas => finite(canvas.missingTextureCount) && Number(canvas.missingTextureCount) === 0), 'GPU compositor has missing textures or missing diagnostics')
  return current
}
export function zoomReplayTargets(enabled) {
  return enabled ? [8, 32, 1, 32, 2, 32, 3, 32, 4, 32, 5] : [8, 32]
}
// Self-contained browser waiter for page.evaluate (no outer module closures).
export function observeNativeZoomFrameInDom(options = {}, env = globalThis) {
  const { zoom, afterRevision, timeoutMs = 60000 } = options
  const { document, MutationObserver, requestAnimationFrame, cancelAnimationFrame, setTimeout, clearTimeout, performance } = env
  const started = performance.now()
  const isFiniteValue = value => value !== undefined && value !== '' && Number.isFinite(Number(value))
  const snapshot = () => ({
    dpr: env.devicePixelRatio,
    status: [...document.querySelectorAll('.kernel-status')].map(node => node.textContent ?? ''),
    tiles: [...document.querySelectorAll('.kernel-tiles')].map(node => ({ ...node.dataset })),
    presentation: [...document.querySelectorAll('.kernel-presentation')].map(node => ({ ...node.dataset })),
    compositor: [...document.querySelectorAll('.kernel-compositor')].map(node => ({ ...node.dataset })),
  })
  const hasError = current => Array.isArray(current.status) && current.status.some(text => /Error|超限|超过|失败/.test(text))
  const matches = current => {
    if (!current || !Number.isFinite(current.dpr) || current.dpr <= 0 || hasError(current)) return false
    if (!Array.isArray(current.presentation) || current.presentation.length === 0) return false
    const presenter = current.presentation.find(frame => frame.presentationReady === 'true' && frame.presentationBackend === 'gpu' &&
      frame.previewActive === 'false' && frame.displayedDocument && frame.displayedDocument === frame.requestedDocument &&
      isFiniteValue(frame.displayedEpoch) && frame.displayedEpoch === frame.requestedEpoch &&
      ['X', 'Y', 'Zoom'].every(axis => isFiniteValue(frame[`camera${axis}`]) && Number(frame[`camera${axis}`]) === Number(frame[`requestedCamera${axis}`])) &&
      Number(frame.pixelRatio) === current.dpr && (!zoom || Number(frame.requestedCameraZoom) === zoom))
    if (!presenter) return false
    if (!Array.isArray(current.tiles) || !current.tiles.some(tile => tile.detailReady === 'true' && tile.previewActive === 'false' &&
      tile.renderer === 'webgpu' && isFiniteValue(tile.samplingScale) && isFiniteValue(tile.requestedCameraZoom) &&
      Number(tile.samplingScale) >= Number(tile.requestedCameraZoom) * current.dpr * .999 &&
      Number(tile.requestedCameraZoom) === Number(presenter.requestedCameraZoom) &&
      isFiniteValue(tile.revision) && isFiniteValue(tile.requestedRevision) && Number(tile.revision) === Number(tile.requestedRevision) &&
      (afterRevision === undefined || Number(tile.revision) > afterRevision) &&
      (!zoom || Number(tile.requestedCameraZoom) === zoom))) return false
    if (!Array.isArray(current.compositor) || current.compositor.length === 0) return false
    return current.compositor.every(canvas => isFiniteValue(canvas.missingTextureCount) && Number(canvas.missingTextureCount) === 0)
  }
  const initial = snapshot()
  if (hasError(initial) || matches(initial) || timeoutMs <= 0)
    return Promise.resolve({ current: initial, inPageMs: Math.max(0, performance.now() - started) })
  return new Promise(resolve => {
    let settled = false, rafId = 0, timerId, observer
    const finish = current => {
      if (settled) return
      settled = true
      observer?.disconnect()
      if (rafId) cancelAnimationFrame(rafId)
      clearTimeout(timerId)
      resolve({ current, inPageMs: Math.max(0, performance.now() - started) })
    }
    const check = () => {
      if (settled) return
      const current = snapshot()
      if (hasError(current) || matches(current) || performance.now() - started >= timeoutMs) finish(current)
    }
    if (typeof MutationObserver === 'function' && document.body) {
      observer = new MutationObserver(check)
      observer.observe(document.body, { attributes: true, subtree: true, childList: true, characterData: true })
    }
    const tick = () => {
      check()
      if (!settled) rafId = requestAnimationFrame(tick)
    }
    rafId = requestAnimationFrame(tick)
    timerId = setTimeout(() => finish(snapshot()), timeoutMs)
  })
}
export async function waitForNativeZoomFrame(page, { zoom, afterRevision, timeoutMs = 60000 } = {}) {
  const started = performance.now()
  const { current, inPageMs } = await page.evaluate(observeNativeZoomFrameInDom, { zoom, afterRevision, timeoutMs })
  return { current, ms: Math.round(performance.now() - started), inPageMs: Number(inPageMs.toFixed(2)) }
}
