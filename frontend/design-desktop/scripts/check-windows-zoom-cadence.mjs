// Opt-in Windows hardware test for individual wheels or 240 Hz bursts.
// The Viz feedback clock is distinct from frame readiness.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import { assertCurrentDesktopBuild } from './build-inputs.mjs'
import { electronAppDirectory, electronLaunchArgs } from './lib/electron-app-path.mjs'
import { assertNativeZoomFrame, describeAcceptedZoomFrame, waitForNativeZoomFrame } from './lib/high-zoom-contract.mjs'
import { nativeEnvironment } from './lib/windows-native-gpu.mjs'
import { withContinuousGpu } from './lib/windows-gpu-continuity.mjs'
import { activeWindows, refreshGaps, samplePower } from './lib/windows-zoom-samples.mjs'
import { startWheelClock } from './lib/windows-wheel-clock.mjs'

const desktop = electronAppDirectory(import.meta.url)
const electron = createRequire(path.join(desktop, 'package.json'))('electron')
const { _electron } = createRequire(path.resolve(desktop, '../design-client/package.json'))('@playwright/test')
const preference = process.env.FUTUREOX_TEST_GPU_PREFERENCE
const keepModifier = process.env.FUTUREOX_TEST_HOLD_CTRL === '1'
const burst = process.argv.includes('--continuous')
const groups = 16
if (burst) assert.ok(keepModifier, 'Continuous test requires held Ctrl')
assert.equal(process.platform, 'win32')
assert.ok(['discrete', 'integrated'].includes(preference))
await assertCurrentDesktopBuild(desktop)

function timings(values) {
  assert.ok(values.length > 1)
  const ordered = [...values].sort((a, b) => a - b)
  const n = ordered.length
  return { count: n, medianMs: (ordered[(n - 1) >> 1] + ordered[n >> 1]) / 2,
    p95Ms: ordered[Math.ceil(n * 0.95) - 1], p99Ms: ordered[Math.ceil(n * 0.99) - 1], maxMs: ordered[n - 1] }
}

async function measurePresentation(app, root, hz) {
  const file = path.join(root, 'presentation.json')
  await app.evaluate(({ contentTracing }, dest) => contentTracing.stopRecording(dest), file)
  assert.ok((await stat(file)).size <= 64 * 1024 ** 2, 'Unexpected trace size')
  const events = JSON.parse(await readFile(file, 'utf8')).traceEvents
  const frames = events.filter(e => e.name === 'Display::FrameDisplayed' && Number.isFinite(e.ts))
  assert.ok(frames.length > 24 && new Set(frames.map(e => e.pid)).size === 1)
  const times = [...new Set(frames.map(e => e.ts))].sort((a, b) => a - b)
  const gaps = times.slice(1).map((ts, i) => (ts - times[i]) / 1000)
  const wheels = events.filter(e => e.name === 'FutureoxWheel' && e.ph === 'I').map(e => e.ts).sort((a,b) => a-b)
  if (burst) {
    const marks = name => events.filter(e => e.name === name && e.ph === 'I').map(e => e.ts).sort((a,b) => a-b)
    const starts = marks('WindowsZoomStart')
    assert.equal(starts.length, groups)
    const active = activeWindows(times, wheels, starts, marks('WindowsZoomEnd'))
    return { presented: timings(active.gaps), refreshGaps: refreshGaps(active.gaps, hz),
      firstWheelFeedback: timings(active.firstFeedback),
      finalWheelFeedback: timings(active.feedback),
      dense: active.dense, delivered: active.delivered, groups }
  }
  assert.equal(wheels.length, 24)
  // Same trace clock. The first Viz feedback after delivery can belong
  // to an already queued frame. It does not prove which pixels changed.
  const feedback = wheels.map((ts, i) => {
    const next = times.find(t => t > ts && t < (wheels[i + 1] ?? Infinity))
    assert.ok(next, 'No Viz presentation feedback during a wheel interval')
    return (next - ts) / 1000
  })
  // Retain idle gaps between ticks. Do not report this as continuous FPS.
  return { presented: timings(gaps), firstFeedback: timings(feedback) }
}

const scratch = await createTestScratch('win-refresh-')
let app, child, priorError, clock
try {
  const env = scratch.environment({ ...nativeEnvironment(process.env),
    CORE_RENDER_DIAGNOSTICS: '1', CORE_GPU_PREFERENCE: preference })
  for (const key of Object.keys(env)) {
    if (/^(VITE_DESIGN_|ELECTRON_RUN_AS_NODE$|NODE_OPTIONS$)/i.test(key)) delete env[key]
  }
  app = await _electron.launch({ executablePath: electron,
    args: electronLaunchArgs(desktop, ['--desktop-isolated-profile']),
    cwd: desktop, env, chromiumSandbox: true, timeout: 45000 })
  child = app.process()
  const page = await app.firstWindow({ timeout: 45000 })
  let errors = 0
  page.on('pageerror', () => errors++)
  const display = await app.evaluate(({ BrowserWindow, screen, powerMonitor }) => {
    const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('design-app:'))
    if (win.isMaximized()) win.unmaximize()
    win.setContentSize(1280, 820)
    win.webContents.setBackgroundThrottling(false)
    const d = screen.getDisplayMatching(win.getBounds())
    return { hz: d.displayFrequency, dpr: d.scaleFactor, battery: powerMonitor.isOnBatteryPower() }
  })
  await page.locator('.app-shell[data-editor-ready="true"]').waitFor({ timeout: 45000 })
  const host = await page.evaluate(async () => {
    const bridge = window.coreDesktop
    return { platform: bridge.platform, preference: bridge.renderPolicy.gpuAdapterPreference,
      hz: bridge.displayFrequencyHz, power: (await bridge.powerState()).state }
  })
  assert.equal(host.preference, preference)
  await page.bringToFront()
  await page.getByRole('button', { name: /^(新建设计|New design)$/i }).first().click({ timeout: 60000 })
  const canvas = page.getByTestId('canvas').first()
  await canvas.locator('.kernel-presentation[data-presentation-ready="true"]').first().waitFor({ state: 'attached', timeout: 60000 })
  const box = await canvas.boundingBox()
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  await canvas.focus()
  await page.keyboard.press('r')
  await page.mouse.move(x - 100, y - 50)
  await page.mouse.down()
  await page.mouse.move(x + 100, y + 50, { steps: 6 })
  await page.mouse.up()
  await page.waitForFunction(() => Number(document.querySelector('[data-testid="canvas"]')?.dataset.documentNodes) > 0)
  await page.keyboard.press('v')
  await page.mouse.click(x - 130, y)
  const initial = await waitForNativeZoomFrame(page, { timeoutMs: 180000 })
  assertNativeZoomFrame(initial.current)
  let previous = Number(initial.current.presentation.find(f => f.presentationReady === 'true').cameraZoom)
  await page.mouse.move(x, y)
  async function wheel(delta, hold = keepModifier, continuous = false) {
    if (continuous) await page.evaluate(() => performance.mark('WindowsZoomStart'))
    const start = performance.now()
    if (!hold) await page.keyboard.down('Control')
    try {
      if (continuous) {
        await clock.burst(() => page.mouse.wheel(0, delta))
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      } else await page.mouse.wheel(0, delta)
    } finally {
      if (!hold) await page.keyboard.up('Control')
    }
    const changed = await page.waitForFunction(pr => Array.from(document.querySelectorAll('.kernel-presentation'))
      .map(el => Number(el.dataset.requestedCameraZoom))
      .find(z => z > 0 && Math.abs(z - pr) > 1e-7), previous, { timeout: 8000 })
    const requested = await changed.jsonValue()
    await changed.dispose()
    // A burst can coalesce wheels across several RAFs. A requested zoom
    // sampled during that transition may never become a displayed frame.
    // Wait for the final camera to agree with the full-resolution GPU
    // tiles, then verify that this burst moved it in the expected direction.
    const check = { zoom: continuous ? undefined : requested, zoomTolerance: 1e-6, timeoutMs: 45000 }
    const { current } = await waitForNativeZoomFrame(page, check)
    assertNativeZoomFrame(current, check)
    const settled = Number(current.presentation.find(f =>
      f.presentationReady === 'true' && f.previewActive === 'false')?.cameraZoom)
    assert.ok((settled - previous) * delta < 0, 'Wheel did not move the settled camera')
    if (continuous) assertNativeZoomFrame(current, { zoom: settled })
    previous = settled
    const detail = describeAcceptedZoomFrame(current)
    assert.ok(detail.presentationBackend === 'gpu' && detail.fallbackPhase === 'none' && !detail.fallbackReason)
    const elapsed = Math.round(performance.now() - start)
    if (continuous) await page.evaluate(() => performance.mark('WindowsZoomEnd'))
    return elapsed
  }
  // The release fast path may remove the tile diagnostics immediately.
  // Use the same held warm-up for both trials and verify its adapter
  // before releasing Control or starting the measurement.
  await page.keyboard.down('Control')
  await wheel(-65, true)
  const adapters = await page.evaluate(() => [...new Set([...document.querySelectorAll('[data-gpu-adapter]')]
    .map(el => el.dataset.gpuAdapter).filter(Boolean))])
  assert.ok(adapters.length && adapters.every(a => !/software|swiftshader|warp/i.test(a)))
  if (!keepModifier) await page.keyboard.up('Control')
  await page.evaluate(() => window.addEventListener('wheel', () => performance.mark('FutureoxWheel'),
    { passive: true, capture: true }))
  if (burst) clock = await startWheelClock()
  await app.evaluate(({ contentTracing }) => contentTracing.startRecording({
    included_categories: ['viz', 'benchmark', 'blink.user_timing'], record_mode: 'record-continuously', trace_buffer_size_in_kb: 12288,
  }))
  const { elapsed, ...observations } = await withContinuousGpu(app, async () => {
    const elapsed = []
    const stop = process.argv.includes('--power') ? samplePower(preference === 'discrete') : undefined
    let power
    try {
      if (burst) {
        for (let i = 0; i < groups; i++) elapsed.push(await wheel(i % 2 ? 5 : -5, true, true))
      } else {
        for (let i = 0; i < 24; i++) elapsed.push(await wheel(Math.floor(i / 4) % 2 ? 34 : -34))
      }
    } finally {
      power = await stop?.()
    }
    return { elapsed, power, injection: clock && timings(clock.gaps), ...await measurePresentation(app, scratch.root, display.hz) }
  })
  if (keepModifier) await page.keyboard.up('Control')
  assert.equal(errors, 0)
  console.log(JSON.stringify({ preference, keepModifier, adapters, display, host, exact: timings(elapsed), ...observations }))
} catch (error) {
  priorError = error
  throw error
} finally {
  await clock?.stop()
  // Only dismiss the unsaved rectangle in the isolated test window.
  const page = app?.windows()[0]
  const discard = page?.locator('[data-desktop-dialog] [aria-labelledby="desktop-unsaved-title"]')
    .getByRole('button', { name: /^(不保存|Don[’']t save)$/i })
  const closing = closeTestElectron(scratch, app, child, { priorError })
  const answer = discard?.click({ timeout: 15000 }).catch(error => {
    if (!page.isClosed() && !priorError) throw error
  })
  const [closed, answered] = await Promise.allSettled([closing, answer])
  if (closed.status === 'rejected') throw closed.reason
  if (answered.status === 'rejected') throw answered.reason
}
