// Linux CPU Electron proof for the documented exact CPU fallback pixel gate.
// Windows GUI is not run. The launch disables the GPU process without
// --core-cpu-only, so the editor still attempts WebGPU and then takes the
// product's one-way exact CPU handoff. The default gate must reject that frame.
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import { assertCurrentDesktopBuild } from '../scripts/build-inputs.mjs'
import { assertNativeZoomFrame, waitForNativeZoomFrame } from '../scripts/lib/high-zoom-contract.mjs'

// Directory file URLs keep a trailing separator. On Windows that backslash
// escapes the quoted app path, so resolve the script file instead.
const desktop = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
await assertCurrentDesktopBuild(desktop)
const { _electron, expect } = createRequire(path.join(desktop, '../design-client/package.json'))('@playwright/test')
const electron = createRequire(path.join(desktop, 'package.json'))('electron')
const scratch = await createTestScratch('cpu-fallback-gate-')
const profile = path.join(scratch.root, 'profile')
const artifacts = process.env.FUTUREOX_TEST_RESULTS_DIR
  ? path.resolve(process.env.FUTUREOX_TEST_RESULTS_DIR)
  : path.join(scratch.root, 'artifacts')
await mkdir(profile, { mode: 0o700 })
await mkdir(artifacts, { recursive: true })
const evidence = {
  windowsGui: 'NOT_RUN',
  platform: process.platform,
  launch: ['--disable-gpu', '--disable-software-rasterizer', 'CORE_GPU_COLD_START_FALLBACK_MS=1000'],
  cpuOnly: false,
}
let app
let child
try {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(CORE_|VITE_DESIGN_|ELECTRON_RUN_AS_NODE|NODE_OPTIONS|LD_PRELOAD|DYLD_)/.test(key)))
  app = await _electron.launch({
    executablePath: electron,
    args: ['--disable-gpu', '--disable-software-rasterizer', desktop, `--desktop-acceptance-profile=${profile}`],
    cwd: desktop,
    env: scratch.environment({ ...env, CORE_GPU_COLD_START_FALLBACK_MS: '1000' }),
    chromiumSandbox: true,
    timeout: 45000,
  })
  child = app.process()
  const page = await app.firstWindow({ timeout: 45000 })
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(String(error)))
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(candidate => candidate.webContents.getURL().startsWith('design-app:'))
    if (!window) throw Error('The desktop document window is missing')
    window.setContentSize(1280, 820)
    window.showInactive()
    window.webContents.setBackgroundThrottling(false)
  })
  await expect(page.getByTestId('home-new-design')).toBeEnabled({ timeout: 90000 })
  await page.getByTestId('home-new-design').click()
  await expect(page.getByTestId('canvas')).toBeVisible({ timeout: 90000 })
  const { current, ms, inPageMs } = await waitForNativeZoomFrame(page, { acceptCpuFallback: true, timeoutMs: 90000 })
  evidence.waitMs = ms
  evidence.inPageMs = inPageMs
  evidence.pageErrors = pageErrors
  evidence.frame = current
  let rejected
  try { assertNativeZoomFrame(current) }
  catch (error) { rejected = error }
  assert.ok(rejected, `The default GPU gate accepted this frame: ${JSON.stringify(current?.presentation)}`)
  assert.match(String(rejected), /Matching ready GPU presentation did not finish/, JSON.stringify(current))
  assertNativeZoomFrame(current, { acceptCpuFallback: true })
  const presenter = current.presentation.find(frame => frame.presentationReady === 'true' && frame.previewActive === 'false')
  const reference = current.reference.find(frame => frame.detailReady === 'true' && frame.renderer === 'cpu')
  assert.equal(presenter.presentationBackend, 'cpu')
  assert.equal(presenter.fallbackPhase, 'cpu')
  assert.equal(typeof presenter.fallbackReason, 'string')
  assert.ok(presenter.fallbackReason.length > 0)
  assert.equal(presenter.displayedDocument, presenter.requestedDocument)
  assert.equal(Number(presenter.cameraX), Number(presenter.requestedCameraX))
  assert.equal(Number(presenter.cameraY), Number(presenter.requestedCameraY))
  assert.equal(Number(presenter.cameraZoom), Number(presenter.requestedCameraZoom))
  assert.equal(Number(presenter.pixelRatio), current.dpr)
  assert.equal(Number(reference.revision), Number(reference.requestedRevision))
  const pixels = await page.locator('canvas.kernel-surface[data-frame-visible="true"]').evaluate(async element => {
    const copy = new OffscreenCanvas(element.width, element.height)
    const context = copy.getContext('2d', { colorSpace: 'srgb', willReadFrequently: true })
    if (!context || !element.width || !element.height) throw Error('The exact CPU bitmap has no readable backing')
    context.drawImage(element, 0, 0)
    const rgba = context.getImageData(0, 0, element.width, element.height).data
    let nonzero = 0
    for (let index = 0; index < rgba.length; index += 4) if (rgba[index] || rgba[index + 1] || rgba[index + 2] || rgba[index + 3]) nonzero++
    const sha = new Uint8Array(await crypto.subtle.digest('SHA-256', rgba))
    return {
      width: element.width, height: element.height, bytes: rgba.length, nonzero,
      sha256: Array.from(sha, value => value.toString(16).padStart(2, '0')).join(''),
    }
  })
  assert.equal(pixels.width, Number(reference.bitmapWidth))
  assert.equal(pixels.height, Number(reference.bitmapHeight))
  assert.equal(pixels.bytes, pixels.width * pixels.height * 4)
  assert.ok(pixels.nonzero > 0, 'The exact CPU bitmap was empty')
  assert.match(pixels.sha256, /^[0-9a-f]{64}$/)
  evidence.presentationBackend = presenter.presentationBackend
  evidence.fallbackPhase = presenter.fallbackPhase
  evidence.fallbackReason = presenter.fallbackReason
  evidence.revision = Number(reference.revision)
  evidence.bitmap = pixels
  evidence.defaultGate = 'rejected'
  evidence.cpuGate = 'accepted'
  const shot = path.join(artifacts, 'cpu-fallback-pixel-gate.png')
  await page.screenshot({ path: shot, timeout: 45000 })
  evidence.screenshot = shot
  evidence.status = 'accepted'
  await writeFile(path.join(artifacts, 'cpu-fallback-pixel-gate.json'), JSON.stringify(evidence, null, 2))
  console.log(JSON.stringify({ status: 'accepted', presentationBackend: presenter.presentationBackend, fallbackPhase: presenter.fallbackPhase, fallbackReason: presenter.fallbackReason, revision: Number(reference.revision), bitmap: pixels, waitMs: ms }))
} catch (error) {
  evidence.status = 'failed'
  evidence.error = String(error)
  await writeFile(path.join(artifacts, 'cpu-fallback-pixel-gate.json'), JSON.stringify(evidence, null, 2))
  console.error(JSON.stringify({ status: 'failed', error: String(error), frame: evidence.frame?.presentation, reference: evidence.frame?.reference }))
  process.exitCode = 1
} finally {
  await closeTestElectron(scratch, app, child)
  await scratch.remove()
}
