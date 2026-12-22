// Real Electron/WebGPU acceptance. Private fixtures and screenshots stay in
// the caller's output directory; the normal desktop profile is never opened.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { electronAppDirectory, electronLaunchArgs, normalizeElectronAppPath } from './lib/electron-app-path.mjs'
import { assertCurrentDesktopBuild } from './build-inputs.mjs'
import { acceptExactCpuFallback, acceptStrictHostCpu, assertNativeZoomFrame, describeAcceptedZoomFrame, exactFrameTimeoutMs, summarizeMotionTrace, waitForNativeZoomFrame, wheelZoomStepDelta, zoomReplayTargets } from './lib/high-zoom-contract.mjs'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'

const desktop = electronAppDirectory(import.meta.url)
const cliArgs = process.argv.slice(2)
const option = name => cliArgs.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3)
const revisit = cliArgs.includes('--zoom-revisit')
const traceImages = cliArgs.includes('--trace-image-uploads')
const zoomReplay = cliArgs.includes('--zoom-replay') || revisit
const editAfterZoom = cliArgs.includes('--edit-after-zoom')
const acceptCpuFallback = acceptExactCpuFallback(cliArgs)
const acceptStrictCpu = acceptStrictHostCpu(cliArgs)
const detailTimeoutMs = exactFrameTimeoutMs(acceptCpuFallback, acceptStrictCpu)
if (cliArgs.includes('--help')) {
  console.log('node scripts/check-high-zoom-sketch.mjs --fixture=/absolute/file.sketch [--output=/absolute/directory] [--application=/absolute/app] [--layer-name=exact-layer-name] [--zoom-replay] [--edit-after-zoom] [--measure-motion] [--motion-only] [--accept-cpu-fallback] [--accept-strict-cpu]')
  console.log('--zoom-replay checks 32→1/2/3/4/5 readiness; --edit-after-zoom additionally requires --layer-name and checks X edit + undo at each low zoom. DOM publication and screenshots are not an independent pixel oracle.')
  console.log('--zoom-revisit alternates 1×, 32× and 2× to exercise warm camera returns. --trace-image-uploads enables bounded worker samples during this run.')
  process.exit(0)
}
assert.ok(!editAfterZoom || (zoomReplay && option('layer-name')), '--edit-after-zoom requires --zoom-replay and --layer-name')
assert.ok(!cliArgs.includes('--motion-only') || (cliArgs.includes('--measure-motion') && !zoomReplay && !editAfterZoom), '--motion-only requires --measure-motion and cannot skip requested zoom/edit replay')
const fixture = option('fixture')
assert.ok(fixture && path.isAbsolute(fixture), '--fixture requires an absolute .sketch path')
const output = option('output') || await mkdtemp(path.join(tmpdir(), 'futureox-high-zoom-'))
await mkdir(output, { recursive: true })
const application = normalizeElectronAppPath(option('application') || desktop)
const requireClient = createRequire(path.join(application, '../design-client/package.json'))
const electron = createRequire(path.join(application, 'package.json'))('electron')
const { _electron } = requireClient('playwright')
const report = { status: 'running', scope: 'Real Electron input and published renderer readiness contracts; screenshots retained for separate pixel review', pixelAcceptance: 'not-run', overallVisualAcceptance: 'incomplete-without-independent-pixel-oracle', profile: { zoomReplay, editAfterZoom, revisit, traceImages }, fixture: path.basename(fixture), steps: [], errors: [] }
const save = () => writeFile(path.join(output, 'result.json'), JSON.stringify(report, null, 2))
const scratch = await createTestScratch('srcab-')
let app, child
try {
  await assertCurrentDesktopBuild(application)
  app = await _electron.launch({
    executablePath: electron,
    args: electronLaunchArgs(application, ['--desktop-isolated-profile']), cwd: application, env: scratch.environment(traceImages ? { ...process.env, CORE_RENDER_DIAGNOSTICS: 'detail' } : process.env), chromiumSandbox: true, timeout: 45000,
  })
  child = app.process()
  if (traceImages) {
    const { observeUploads } = await import('./lib/zoom-upload-samples.mjs')
    report.uploadSamples = observeUploads(child.stdout)
  }
  const page = await app.firstWindow({ timeout: 20000 })
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith('design-app:'))
    window.setIgnoreMouseEvents(true)
    window.showInactive()
    window.webContents.setBackgroundThrottling(false)
  })
  page.on('pageerror', error => report.errors.push(String(error)))
  await page.locator('.app-shell[data-editor-ready="true"]').waitFor({ timeout: 45000 })
  await page.locator('input[type=file][accept*=".fd"]').setInputFiles(fixture)
  const name = path.basename(fixture).replace(/\.sketch$/i, '')
  await page.waitForFunction(name => document.querySelector('input[aria-label="文档名称"]')?.value === name,
    name, { timeout: 45000 })
  const compatibility = page.getByRole('button', { name: '关闭导入提示' })
  if (await compatibility.count()) await compatibility.click()
  const state = () => page.evaluate(() => ({
    dpr: devicePixelRatio,
    status: [...document.querySelectorAll('.kernel-status')].map(node => node.textContent),
    tiles: [...document.querySelectorAll('.kernel-tiles')].map(node => ({ ...node.dataset })),
    presentation: [...document.querySelectorAll('.kernel-presentation')].map(node => ({ ...node.dataset })),
    compositor: [...document.querySelectorAll('.kernel-compositor')].map(node => ({ ...node.dataset })),
  }))
  const settle = async (label, zoom, afterRevision, { zoomTolerance = 0 } = {}) => {
    const { current, ms } = await waitForNativeZoomFrame(page, { zoom, zoomTolerance, afterRevision, timeoutMs: detailTimeoutMs, acceptCpuFallback, acceptStrictCpu })
    const summary = describeAcceptedZoomFrame(current)
    const step = { label, milliseconds: ms, ...(summary ? { presentationBackend: summary.presentationBackend, fallbackPhase: summary.fallbackPhase, fallbackReason: summary.fallbackReason } : {}), state: current }
    report.steps.push(step)
    await page.screenshot({ path: path.join(output, `${label}.png`) })
    await save()
    assertNativeZoomFrame(current, { zoom, zoomTolerance, afterRevision, acceptCpuFallback, acceptStrictCpu })
    console.log(JSON.stringify({ label, milliseconds: step.milliseconds, presentationBackend: summary?.presentationBackend, status: current.status }))
    return current
  }
  await settle('initial')
  if (option('layer-name')) {
    const layer = option('layer-name')
    await page.getByRole('button', { name: '搜索图层', exact: true }).click()
    const search = page.getByRole('textbox', { name: '搜索图层', exact: true })
    await search.fill(layer)
    const results = page.getByRole('listbox', { name: '查找结果', exact: true })
    await results.getByRole('option').filter({ has: page.getByText(layer, { exact: true }) }).first().click()
    await search.press('Escape')
    await page.getByLabel('缩放与视图设置').click()
    await page.getByRole('button', { name: /^适合选择/ }).click()
    await settle('selection-fit')
  }
  if (process.argv.includes('--measure-motion')) {
    await page.evaluate(() => {
      window.__zoomTrace = []; window.__zoomRecording = true
      // Compute consecutive rAF frame intervals starting from the 2nd callback
      // so the first sample never compares a vsync timestamp against an earlier
      // performance.now() call (#5049).
      let previous = null
      const tick = now => {
        if (!window.__zoomRecording) return
        if (previous !== null) {
          const tile = document.querySelector('.kernel-tiles'), frame = document.querySelector('.kernel-presentation')
          window.__zoomTrace.push({ milliseconds: now - previous, zoom: Number(tile?.dataset.requestedCameraZoom),
            cameraLag: Math.abs(Number(frame?.dataset.requestedCameraX) - Number(frame?.dataset.visualCameraX)) })
        }
        previous = now; requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
    const box = await page.getByTestId('canvas').boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.keyboard.down('Control')
    const snapshotInitial = await state()
    const initial = Number(snapshotInitial.presentation[0]?.requestedCameraZoom ?? snapshotInitial.tiles[0]?.requestedCameraZoom)
    // Max zoom is 256×, not 32×; send exact wheel steps to 32× without an extra -1 overshoot (#5049).
    const delta = wheelZoomStepDelta(initial, 32, 60)
    for (let i = 0; i < 60; i++) { await page.mouse.wheel(0, delta); await new Promise(resolve => setTimeout(resolve, 16)) }
    await page.keyboard.up('Control')
    const trace = await page.evaluate(() => { window.__zoomRecording = false; return window.__zoomTrace })
    const summary = summarizeMotionTrace(trace)
    report.motion = { kind: 'main-thread-rAF-during-real-wheel-input', ...summary }
    console.log(JSON.stringify({ motion: { ...report.motion, trace: undefined } }))
    if (process.argv.includes('--motion-only')) { report.status = 'diagnostic-only'; await save(); }
    // Verify wheel-motion convergence at its continuous float endpoint separately from
    // the exact 3200% spinbutton frame check in the replay loop below (#5049).
    else await settle('motion-settled-3200', 32, undefined, { zoomTolerance: 0.05 })
  }
  if (!cliArgs.includes('--motion-only')) {
    const renderedRevision = snapshot => {
      const gpuRevs = (snapshot.tiles ?? []).filter(tile => tile.detailReady === 'true' && tile.previewActive === 'false' && tile.renderer === 'webgpu').map(tile => Number(tile.revision))
      if (gpuRevs.length) return Math.max(...gpuRevs)
      const cpuRevs = (snapshot.reference ?? []).filter(ref => ref.detailReady === 'true' && ref.renderer === 'cpu').map(ref => Number(ref.revision))
      assert.ok(cpuRevs.length, 'Expected a ready GPU or exact CPU revision')
      return Math.max(...cpuRevs)
    }
    const editAndUndo = async (zoom, before) => {
      const x = page.getByLabel('X', { exact: true })
      assert.equal(await x.count(), 1, 'Select one editable layer with a unique X inspector before replay')
      const oldX = Number(await x.inputValue())
      assert.ok(Number.isFinite(oldX), 'Selected layer X is not numeric')
      const nextX = oldX + 1
      assert.notEqual(nextX, oldX, 'Selected layer X cannot represent a unit edit')
      await x.fill(String(nextX)); await x.press('Enter')
      await page.waitForFunction(value => Number(document.querySelector('input[aria-label="X"]')?.value) === value, nextX, { timeout: 15000 })
      const edited = await settle(`edit-after-zoom-${zoom}`, zoom, renderedRevision(before))
      assert.equal(Number(await x.inputValue()), nextX, 'Inspector edit was lost after rendering')
      await page.getByTestId('canvas').focus(); await page.keyboard.press('Meta+z')
      await page.waitForFunction(value => Number(document.querySelector('input[aria-label="X"]')?.value) === value, oldX, { timeout: 15000 })
      await settle(`undo-after-zoom-${zoom}`, zoom, renderedRevision(edited))
      assert.equal(Number(await x.inputValue()), oldX, 'Undo did not restore the edited value')
    }
    const targets = revisit ? [1, 32, 2, 32, 1, 32, 2, 32, 1, 32, 2, 32, 1] : zoomReplayTargets(zoomReplay)
    for (const [index, zoom] of targets.entries()) {
      const percent = zoom * 100
      const menu = page.getByLabel('缩放与视图设置')
      const field = page.getByRole('spinbutton', { name: '缩放比例', exact: true })
      if (!await field.isVisible()) await menu.click()
      await field.fill(String(percent)); await field.press('Enter')
      if (await field.isVisible()) await menu.click()
      await page.waitForFunction(percent => document.querySelector('[data-testid="zoom-readout"]')?.textContent === `${percent}%`,
        percent, { timeout: 15000 })
      const settled = await settle(`zoom-${percent}${zoomReplay ? `-step-${index}` : ''}`, zoom)
      if (editAfterZoom && zoom <= 5) await editAndUndo(zoom, settled)
    }
  }
  // Let the final 250 ms diagnostic batch arrive outside the measured steps.
  if (traceImages) await new Promise(resolve => setTimeout(resolve, 300))
  assert.equal(report.errors.length, 0, report.errors.join('\n'))
  report.status = process.argv.includes('--motion-only') ? 'diagnostic-only' : 'readiness-contracts-passed'
} catch (error) {
  report.status = 'failed'; report.error = String(error); process.exitCode = 1
  console.error(error)
} finally {
  try {
    await save()
    console.log(`HIGH_ZOOM_REPORT ${output}`)
  } finally {
    await closeTestElectron(scratch, app, child)
  }
}
