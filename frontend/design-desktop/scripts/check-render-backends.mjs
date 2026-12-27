// Exercise both production paths on one host, with independent cold profiles.
// A software WebGPU adapter or an automatic fallback cannot satisfy either run.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import { assertCurrentDesktopBuild } from './build-inputs.mjs'
import { checkByteBox } from './lib/check-byte-box.mjs'
import { electronAppDirectory, electronLaunchArgs } from './lib/electron-app-path.mjs'
import { assertNativeZoomFrame, describeAcceptedZoomFrame, waitForNativeZoomFrame } from './lib/high-zoom-contract.mjs'

const desktop = electronAppDirectory(import.meta.url)
const electron = createRequire(import.meta.url)('electron')
const { _electron } = createRequire(path.resolve(desktop, '../design-client/package.json'))('@playwright/test')
const interaction = process.argv.includes('--windows-interaction')
const repeatPan = process.argv.includes('--repeat-pan')
if (repeatPan && !interaction) throw Error('--repeat-pan requires --windows-interaction')
if (interaction && process.platform !== 'win32') throw Error('Windows desktop required')
const samplers = process.argv.includes('--check-windows-samplers')
const area = process.argv.includes('--check-windows-area')
const preference = interaction || (process.platform === 'win32' && (samplers || area))
  ? process.env.FUTUREOX_TEST_GPU_PREFERENCE : undefined
if (preference !== undefined && !['discrete', 'integrated'].includes(preference))
  throw Error('Windows test requires a discrete or integrated GPU preference')
const fixture = path.resolve(desktop, interaction
  ? '../../testing/fixtures/user-regression-20261109/117.sketch'
  : '../../testing/fixtures/design/fig-interop-v106.fig')
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(CORE_|VITE_DESIGN_|FUTUREOX_ACCEPTANCE_PROFILE|ELECTRON_RUN_AS_NODE|NODE_OPTIONS|LD_PRELOAD|DYLD_)/i.test(key)))

async function check(backend) {
  const cpu = backend === 'cpu'
  const scratch = await createTestScratch('desktop-render-backend-')
  let app, child, priorError
  try {
    const flags = ['--desktop-isolated-profile']
    if (cpu) flags.push('--core-cpu-only')
    app = await _electron.launch({
      executablePath: electron, args: electronLaunchArgs(desktop, flags), cwd: desktop,
      env: scratch.environment({ ...env, CORE_RENDER_DIAGNOSTICS: '1',
        ...(preference && { CORE_GPU_PREFERENCE: preference }) }), chromiumSandbox: true, timeout: 45000,
    })
    child = app.process()
    const page = await app.firstWindow({ timeout: 45000 })
    let errors = 0
    page.on('pageerror', () => { errors++ })
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('design-app:'))
      win.setContentSize(1280, 820)
      win.webContents.setBackgroundThrottling(false)
    })
    await page.locator('.app-shell[data-editor-ready="true"]').waitFor({ timeout: 45000 })
    const policy = await page.evaluate(() => {
      const { renderPolicy, gpuColdStartHoldMs } = window.coreDesktop
      return { cpuOnly: renderPolicy.cpuOnly, workers: renderPolicy.cpuTileWorkers, hold: gpuColdStartHoldMs }
    })
    assert.equal(policy.cpuOnly, cpu)
    assert.ok(Number.isInteger(policy.workers) && policy.workers >= 1 && policy.workers <= 8)
    if (cpu) assert.equal(policy.hold, undefined)
    const timing = interaction && !cpu ? await import('./lib/windows-interaction.mjs') : undefined
    const opened = performance.now()
    await page.locator('input[type=file][accept*=".fd"]').setInputFiles(fixture)
    await page.waitForFunction(() => Number(document.querySelector('[data-testid="canvas"]')?.dataset.documentNodes) > 0,
      undefined, { timeout: 60000 })
    const first = timing ? await timing.firstEditorPicture(page) : undefined
    const firstPictureMs = Math.round(performance.now() - opened)
    const options = { acceptStrictCpu: cpu, timeoutMs: 180000 }
    const { current } = await waitForNativeZoomFrame(page, options)
    const readyMs = Math.round(performance.now() - opened)
    assertNativeZoomFrame(current, options)
    const frame = describeAcceptedZoomFrame(current)
    assert.equal(frame?.presentationBackend, backend)
    assert.equal(frame.fallbackPhase, 'none')
    assert.equal(frame.fallbackReason, '')
    let adapter
    if (cpu) {
      const nonempty = await page.locator('canvas.kernel-surface[data-frame-visible="true"]').first().evaluate(canvas => {
        const { width, height } = canvas
        const ctx = new OffscreenCanvas(width, height).getContext('2d')
        ctx.drawImage(canvas, 0, 0)
        return ctx.getImageData(0, 0, width, height).data.some(value => value !== 0)
      })
      assert.ok(nonempty, 'The CPU bitmap was empty')
    } else {
      adapter = await page.evaluate(async preference => {
        const device = await navigator.gpu?.requestAdapter(preference
          ? { powerPreference: preference === 'integrated' ? 'low-power' : 'high-performance' } : undefined)
        if (!device) return null
        const { vendor, architecture, isFallbackAdapter } = device.info
        return { vendor, architecture, isFallbackAdapter }
      }, preference)
      assert.equal(adapter?.isFallbackAdapter, false, 'Hardware WebGPU is required')
      if (preference) {
        const expected = process.env.FUTUREOX_TEST_GPU_VENDOR
        assert.ok(adapter.vendor, 'Expected a hardware vendor for Windows readback')
        if (expected) assert.equal(adapter.vendor.toLowerCase(), expected.toLowerCase(), 'Unexpected test GPU')
      }
      if (interaction && preference) {
        // A second requestAdapter alone does not prove which GPU drew the frame.
        const active = await page.locator('[data-testid="canvas"] .kernel-presentation[data-presentation-backend="gpu"] [data-gpu-adapter]')
          .first().getAttribute('data-gpu-adapter', { timeout: 5000 })
        assert.ok(adapter.vendor && active?.toLowerCase().includes(adapter.vendor.toLowerCase()), 'Unexpected canvas GPU vendor')
        console.log('Windows canvas GPU', { preference, active })
      }
      if (timing) {
        const initial = await timing.measureWindowsPan(page)
        console.log('Windows interaction', { first, firstPictureMs, readyMs, ...initial })
        if (repeatPan) {
          const pans = [initial]
          for (let i = 1; i < 5; i++) pans.push(await timing.measureWindowsPan(page))
          console.log('Windows repeated pan', JSON.stringify({ first, firstPictureMs, readyMs, pans }))
        }
      }
      // The small sampler fixture can present without tile adapter metadata.
      // Verify each actual readback device independently of the canvas.
      const probe = preference && {
        powerPreference: preference === 'integrated' ? 'low-power' : 'high-performance',
        vendor: adapter.vendor, architecture: adapter.architecture,
      }
      if (area || samplers) {
        const { checkWindowsArea } = await import('./lib/check-windows-area.mjs')
        console.log('Windows area readback', await checkWindowsArea(page, probe))
      }
      if (samplers) {
        const { checkWindowsSamplers } = await import('./lib/check-windows-samplers.mjs')
        console.log('Windows managed sampler readback', await checkWindowsSamplers(page, probe))
      }
      if (process.argv.includes('--check-byte-box')) console.log('Byte box readback', await checkByteBox(page, probe))
    }
    assert.equal(errors, 0)
    console.log(JSON.stringify({ backend, dpr: current.dpr, policy, adapter, frame }))
  } catch (error) {
    priorError = error
    throw error
  } finally {
    await closeTestElectron(scratch, app, child, { priorError })
  }
}

await assertCurrentDesktopBuild(desktop)
if (!interaction) await check('cpu')
await check('gpu')
