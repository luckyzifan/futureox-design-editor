// Local-only acceptance run. Launch the tested editor in a scratch profile.
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { createInterface } from 'node:readline'
import { writeFile, readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { setTimeout as pause } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { createTestScratch, closeTestElectron } from '../../scripts/lib/test-scratch.mjs'
import { waitForNativeZoomFrame, assertNativeZoomFrame } from '../../frontend/design-desktop/scripts/lib/high-zoom-contract.mjs'

import { collectFrameWindows } from './frame-windows.mjs'

const require = createRequire(new URL('../../frontend/design-client/package.json', import.meta.url))
const { _electron } = require('@playwright/test')
const [meterPath, binary, filename, mode, input, inputHash, expectedFrame, ...extra] = process.argv.slice(2)
assert.ok(!mode || mode === '--sustained' || mode === '--matrix' || mode === '--check-pan-release', 'unknown measurement mode')
const sustained = mode === '--sustained' || mode === '--matrix'
const panProbe = mode === '--check-pan-release' ? await import('./pan-release.mjs') : undefined
assert.ok(meterPath && binary && filename, 'Expected METER PACKAGED_EXECUTABLE NEW_RESULT_JSON')
assert.ok(extra.length === 0 && (input === undefined || /\.(sketch|fig)$/i.test(input)), 'expected a local Sketch or FIG file')
assert.ok(input === undefined ? inputHash === undefined : /^[a-f0-9]{64}$/.test(inputHash ?? ''), 'pin the input digest')
assert.ok(expectedFrame === undefined || /^[a-f0-9]{64}$/.test(expectedFrame), 'invalid expected frame digest')
const fixture = input ? resolve(input) : fileURLToPath(new URL('../../testing/fixtures/user-regression-20261109/117.sketch', import.meta.url))
const digest = async () => createHash('sha256').update(await readFile(fixture)).digest('hex')
const sha = await digest()
assert.equal(sha, inputHash ?? 'd494693eadf269e7fa29e4cc56e893f5890c02f4d96f4561065c851818a85d70')
const launchArgs = ['--desktop-isolated-profile']
if (process.env.FUTUREOX_METER_DEV === '1') {
  const desktop = fileURLToPath(new URL('../../frontend/design-desktop/', import.meta.url))
  const { assertCurrentDesktopBuild } = await import('../../frontend/design-desktop/scripts/build-inputs.mjs')
  await assertCurrentDesktopBuild(desktop, { expectedProfile: 'desktop-dev', expectedPlatform: 'darwin', expectedArch: process.arch })
  launchArgs.unshift(desktop)
}
const scratch = await createTestScratch('meter-')
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
  !/^(CORE_|VITE_DESIGN_|ELECTRON_RUN_AS_NODE|NODE_OPTIONS|LD_PRELOAD|DYLD_)/.test(k)))
let app, child, meter
const percentile = (series, p) => series.slice().sort((a, b) => a - b)[Math.ceil(series.length * p) - 1]
const result = { fixtureSha256: sha, trials: [] }
try {
  const diagnostics = process.env.FUTUREOX_METER_SUBMITS === '1'
  if (diagnostics) env.CORE_RENDER_DIAGNOSTICS = 'detail'
  app = await _electron.launch({ executablePath: resolve(binary), args: launchArgs,
    env: scratch.environment(env), chromiumSandbox: true, timeout: 45000 })
  child = app.process()
  const page = await app.firstWindow()
  const epoch = Date.now()
  if (diagnostics) result.windows = collectFrameWindows(page, epoch)
  let pageErrors = 0
  page.on('pageerror', () => pageErrors++)
  result.screen = await app.evaluate(({ BrowserWindow, screen, app }) => {
    const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('design-app:'))
    win.setContentSize(1280, 820)
    win.setIgnoreMouseEvents(true)
    win.showInactive()
    win.webContents.setBackgroundThrottling(false)
    const display = screen.getDisplayMatching(win.getBounds())
    return { refresh: display.displayFrequency, dpr: display.scaleFactor, webgpu: app.getGPUFeatureStatus().webgpu,
      electron: process.versions.electron, chromium: process.versions.chrome, size: win.getContentSize() }
  })
  await page.locator('.app-shell[data-editor-ready="true"]').waitFor({ timeout: 45000 })
  if (panProbe) await panProbe.installPanDelay(page)
  const canvas = page.getByTestId('canvas')
  const openStart = performance.now()
  await page.locator('input[type=file][accept*=".fd"]').setInputFiles(fixture)
  await page.waitForFunction(() => !document.querySelector('.local-home'), null, { timeout: 90000 })
  const ready = async () => {
    const { current } = await waitForNativeZoomFrame(page, { timeoutMs: 90000 })
    assertNativeZoomFrame(current)
    return current.presentation.find(p => p.presentationReady === 'true' && p.presentationBackend === 'gpu')
  }
  const pixels = async () => canvas.locator('canvas.kernel-compositor:visible').first().evaluate(async el => {
    const { width, height } = el
    const ctx = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })
    ctx.drawImage(el, 0, 0)
    const bytes = ctx.getImageData(0, 0, width, height).data
    let dark = 0, ink = 0, edges = 0
    for (let i = 0; i < bytes.length; i += 4)
      if (bytes[i + 3] >= 250 && Math.max(bytes[i], bytes[i + 1], bytes[i + 2]) < 100) dark++
    for (let i = 4; i < bytes.length; i += 4) {
      if (bytes[i + 3] >= 200 && Math.min(bytes[i], bytes[i + 1], bytes[i + 2]) < 226) ink++
      if (Math.abs(bytes[i] - bytes[i - 4]) + Math.abs(bytes[i + 1] - bytes[i - 3]) + Math.abs(bytes[i + 2] - bytes[i - 2]) > 22) edges++
    }
    return { width, height, dark, ink, edges, hash: new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)).toHex() }
  })
  const first = await ready()
  result.openMs = performance.now() - openStart
  const close = page.getByRole('button', { name: '关闭导入提示', exact: true })
  if (await close.isVisible()) await close.click()
  await pause(450)
  result.open = await pixels()
  if (expectedFrame) assert.equal(result.open.hash, expectedFrame, 'unexpected opening pixels')
  if (input && !fixture.endsWith("/117.sketch")) assert.ok(result.open.ink > 1500 && result.open.edges > 300, 'missing external artwork')
  else assert.ok(result.open.dark > result.open.width * result.open.height * 0.05, 'missing artwork')
  result.gpu = await page.evaluate(async () => {
    const a = await navigator.gpu.requestAdapter()
    if (!a || a.info.isFallbackAdapter) throw Error('Hardware WebGPU required')
    return { vendor: a.info.vendor, architecture: a.info.architecture }
  })
  const bounds = await canvas.boundingBox()
  const x = Math.round(bounds.x + bounds.width / 2), y = Math.round(bounds.y + bounds.height / 2)
  const cdp = await page.context().newCDPSession(page)
  await canvas.focus()
  await page.mouse.move(x, y)
  if (panProbe) {
    await pause(400)
    result.panRelease = await panProbe.checkPanRelease({ page, canvas, cdp, x, y, ready, pixels, open: result.open })
    assert.equal(pageErrors, 0)
  } else await measure()

  async function measure() {
    meter = spawn(resolve(meterPath), [String(child.pid)], { stdio: ['pipe', 'pipe', 'inherit'] })
    meter.stdin.on("error", () => {})
    const reader = createInterface({ input: meter.stdout })[Symbol.asyncIterator]()
    const receive = async () => {
      let timeout
      try {
        const { done, value } = await Promise.race([reader.next(), new Promise((_, reject) => {
          timeout = setTimeout(() => reject(Error('window capture timeout')), 15000)
        })])
        if (done) throw Error('window meter exited ' + meter.exitCode)
        return value
      } finally { clearTimeout(timeout) }
    }
    assert.equal(await receive(), 'ready')
    async function capture(fn) {
      const before = performance.now()
      meter.stdin.write('begin\n')
      assert.equal(await receive(), 'begin')
      const after = performance.now()
      const dispatch = await fn()
      meter.stdin.write('end\n')
      const result = JSON.parse(await receive())
      // SCStream uses the mach display timestamp relative to the meter's
      // begin, which lies between our write and its echoed acknowledgement.
      // Bound the first input-to-window change without assuming shared clocks.
      const delta = result.changedMs[0]
      if (Number.isFinite(dispatch) && Number.isFinite(delta) && delta >= dispatch - before) {
        result.firstInputToChangeMs = [delta - (dispatch - before), delta - (dispatch - after)]
      }
      return result
    }
    await pause(600)
    result.idle = await capture(() => pause(700))
    assert.ok(result.idle.changedMs.length <= 2, 'unstable idle viewport')
    const gestures = sustained ? ['pan', 'zoom', 'pan', 'zoom', 'pan', 'zoom'] : ['pan', 'zoom', 'pan', 'zoom']
    for (const kind of gestures) {
      const warmup = sustained && result.trials.length < 2
      const count = sustained && !warmup ? (mode === '--matrix' ? 480 : 960) : 240
      const pan = kind === 'pan'
      await canvas.focus()
      await page.mouse.move(x, y)
      await page.keyboard.down(pan ? 'Space' : 'Control')
      if (pan) await page.mouse.down()
      await pause(150)
      await page.evaluate(() => {
        const intervals = []
        let minProjectedX = Infinity, maxProjectedX = -Infinity
        let prior, stop = false, minZoom = Infinity, maxZoom = 0, minX = Infinity, maxX = -Infinity, changes = 0, last
        const sample = t => {
          if (stop) return
          if (prior) intervals.push(t - prior)
          prior = t
          const p = document.querySelector('.kernel-presentation')?.dataset
          if (p) {
            const zoom = Number(p.requestedCameraZoom), pos = Number(p.visualCameraX ?? p.cameraX)
            if (isFinite(zoom)) { minZoom = Math.min(zoom, minZoom); maxZoom = Math.max(zoom, maxZoom) }
            if (isFinite(pos)) { minX = Math.min(pos, minX); maxX = Math.max(pos, maxX) }
            // A held presentation ACK can lag behind same-zoom CSS movement.
            const pose = document.querySelector('canvas.kernel-compositor[data-projected-camera]')?.dataset.projectedCamera
            const tx = pose && JSON.parse(pose).x
            if (Number.isFinite(tx)) {
              minProjectedX = Math.min(tx, minProjectedX)
              maxProjectedX = Math.max(tx, maxProjectedX)
            }
            const key = pos + '/' + zoom
            if (last && last !== key) changes++
            last = key
          }
          requestAnimationFrame(sample)
        }
        requestAnimationFrame(sample)
        window.finishTrial = () => { stop = true; return { intervals, changes, minZoom, maxZoom, minX, maxX, minProjectedX, maxProjectedX } }
      })
      const begin = Date.now() - epoch
      const run = await capture(async () => {
        const start = performance.now()
        const ops = []
        let firstDispatch
        for (let i = 1; i <= count; ++i) {
          const delay = start + (i - 1) * 1000 / 120 - performance.now()
          if (delay > 0) await pause(delay)
          const step = (i - 1) % 240 + 1, n = Math.min(step, 240 - step)
          const params = pan ? { type: 'mouseMoved', button: 'left', buttons: 1, x: x + n, y: y + Math.round(n / 3) }
            : { type: 'mouseWheel', modifiers: 2, deltaX: 0, deltaY: step <= 120 ? -3 : 3, x, y }
          if (i === 1) firstDispatch = performance.now()
          ops.push(cdp.send('Input.dispatchMouseEvent', params))
        }
        await Promise.all(ops)
        return firstDispatch
      })
      const release = performance.now()
      if (pan) await page.mouse.up()
      await page.keyboard.up(pan ? 'Space' : 'Control')
      const camera = await page.evaluate(() => window.finishTrial())
      const settled = await ready()
      const settleMs = performance.now() - release
      const frame = await pixels()
      const intervals = run.changedMs.slice(1).map((t, i) => t - run.changedMs[i])
      const trial = { kind, warmup, begin, ...run, fps: 1000 * run.changedMs.length / run.durationMs, p95Ms: percentile(intervals, .95),
        stalls: intervals.filter(t => t > 33.34).length, settleMs, camera, frame,
        finalZoom: Number(settled.cameraZoom), initialZoom: Number(first.cameraZoom) }
      result.trials.push(trial)
      console.log(JSON.stringify({ ...trial, changedMs: run.changedMs.length, camera: { ...camera, intervals: camera.intervals.length } }))
      assert.ok(run.changedMs.length > 3 && (pan ? Math.max(camera.maxX - camera.minX, camera.maxProjectedX - camera.minProjectedX) > 30 : camera.maxZoom / camera.minZoom > 1.5))
      assert.equal(pageErrors, 0)
      assert.deepEqual(frame, result.open, 'round trip changed compositor pixels')
      await pause(400)
      assert.deepEqual(await pixels(), result.open, 'late round trip changed compositor pixels')
    }
  }
  if (diagnostics) {
    await pause(900)
    assert.ok(result.windows.length > 0, 'missing worker submission diagnostics')
  }
  assert.equal(await digest(), sha)
  await writeFile(filename, JSON.stringify(result, null, 2), { flag: 'wx' })
} finally {
  meter?.stdin.writable && meter.stdin.end('quit\n')
  await closeTestElectron(scratch, app, child)
}
