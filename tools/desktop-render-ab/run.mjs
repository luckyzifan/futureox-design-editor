// One visible Electron process, one original file copied to a disposable profile.
// Only counters, timings, input/output digests and numeric camera metadata leave it.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { loadavg } from 'node:os'
import { createReadStream } from 'node:fs'
import { copyFile, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { samplePixels } from '../../frontend/design-desktop/test/desktop-review/window.mjs'
import { createTestScratch, closeTestElectron } from '../../scripts/lib/test-scratch.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const dir = join(root, '.local/ab')
const { _electron } = createRequire(join(root, 'frontend/design-client/package.json'))('@playwright/test')
const executablePath = createRequire(join(root, 'frontend/design-desktop/package.json'))('electron')
const [mode, bit, key, run] = process.argv.slice(2)
const cpu = mode === 'cpu'
assert(['cpu', 'gpu'].includes(mode) && ['0', '1'].includes(bit) && /^[a-z0-9-]{1,32}$/.test(run ?? ''))
const samples = new Map([
  ['art', 'test.sketch'], ['icons', '117.sketch'], ['dense', '01有料素材 (Copy).fig'],
  ['art-low', 'test.sketch'],
])
assert(samples.has(key))
const sample = samples.get(key)
const material = sample === 'test.sketch'
const folder = join(root, 'testing/fixtures/user-regression-20261109')
const fixture = join(folder, sample)
const manifest = JSON.parse(await readFile(join(folder, 'manifest.json'), 'utf8'))
const expected = manifest.files.find(f => f.file === sample).sha256
async function digest(file) {
  const hash = createHash('sha256')
  for await (const bytes of createReadStream(file)) hash.update(bytes)
  return hash.digest('hex')
}
const host = join(dir, 'app' + (cpu ? '0' : bit))
const stamp = JSON.parse(await readFile(join(host, 'staged.json'), 'utf8'))
assert.equal(stamp.bit, cpu ? '0' : bit)
const assets = join(host, 'dist/renderer/assets')
const workers = (await readdir(assets)).filter(name => /^render-worker-.*\.js$/.test(name))
assert.equal(workers.length, 1)
const [workerName] = workers
const suffix = process.platform === 'win32' ? '.exe' : ''
for (const [file, sha] of [[fixture, expected], [join(assets, workerName), stamp.worker],
  [join(host, 'dist/renderer/kernel/design_kernel_bg.wasm'), stamp.wasm],
  [join(host, 'dist/bin/design-prepare' + suffix), stamp['design-prepare']],
  [join(host, 'dist/sidecar/futureox-design-desktop-backend' + suffix), stamp['futureox-design-desktop-backend']]])
  assert.equal(await digest(file), sha)
const output = join(dir, 'results', [run, mode, bit, key].join('-') + '.json')
await mkdir(join(dir, 'results'), { recursive: true })
const record = { started: Date.now(), load: +loadavg()[0].toFixed(2), mode, bit, key, stamp, fixtureSha: expected, inputBytes: (await stat(fixture)).size, phases: [] }
const scratch = await createTestScratch('render-ab-')
const profile = join(scratch.root, 'profile')
const input = join(scratch.root, 'sample' + extname(fixture))
const counters = { replies: 0, batches: 0, serialWorkers: 0, eligible: 0, suppressed: 0, tiled: 0, linear: 0 }
let app, child, page, canvas, stage = 'startup', errors = 0
const limit = 180000

// The readiness condition includes the submitted camera, the published document and
// epoch, the exact frame revision, density and the actual displayed backing store.
function settled({ cpu, target, after }) {
  if (document.visibilityState !== 'visible') return false
  if (document.querySelector('.kernel-status.error,.local-home-error')) return { failed: true }
  const presentation = document.querySelector('.kernel-presentation')?.dataset
  if (!presentation || presentation.presentationReady !== 'true' || presentation.previewActive !== 'false' ||
      presentation.presentationBackend !== (cpu ? 'cpu' : 'gpu') ||
      !presentation.displayedDocument || presentation.displayedDocument !== presentation.requestedDocument ||
      !presentation.displayedEpoch || presentation.displayedEpoch !== presentation.requestedEpoch ||
      Number(presentation.pixelRatio) !== devicePixelRatio) return false
  const camera = ['X', 'Y', 'Zoom'].map(axis => Number(presentation['camera' + axis]))
  if (!camera.every((value, i) => Number.isFinite(value) &&
      value === Number(presentation[['requestedCameraX', 'requestedCameraY', 'requestedCameraZoom'][i]]) &&
      (!target || value === target[i]))) return false
  const frame = document.querySelector(cpu ? '.kernel-reference' : '.kernel-tiles')?.dataset
  if (!frame || frame.detailReady !== 'true' || !frame.revision || frame.revision !== frame.requestedRevision ||
      frame.renderer !== (cpu ? 'cpu' : 'webgpu')) return false
  if (after !== undefined && Number(frame.revision) <= after) return false
  const surface = document.querySelector(cpu ? 'canvas.kernel-surface[data-frame-visible="true"]' : 'canvas.kernel-compositor')
  if (!surface || !surface.width || !surface.height || !surface.getClientRects().length ||
      getComputedStyle(surface).visibility !== 'visible') return false
  if (cpu) {
    if (frame.referenceHeld !== 'latest' || Number(frame.pixelRatio) !== devicePixelRatio ||
        Number(frame.bitmapWidth) !== surface.width || Number(frame.bitmapHeight) !== surface.height ||
        Math.abs(surface.width - Number(frame.frameWidth) * Number(frame.renderScale)) > 1 ||
        Math.abs(surface.height - Number(frame.frameHeight) * Number(frame.renderScale)) > 1 ||
        !['X', 'Y', 'Zoom'].every((axis, i) => Number(frame['camera' + axis]) === camera[i])) return false
  } else if (frame.previewActive !== 'false' || Number(surface.dataset.missingTextureCount) !== 0 ||
      Number(frame.requestedCameraZoom) !== camera[2] || !(Number(frame.samplingScale) >= camera[2] * devicePixelRatio * .999)) return false
  return { camera, revision: Number(frame.revision), width: surface.width, height: surface.height, time: performance.now() }
}

async function waitFrame(target, after) {
  const handle = await page.waitForFunction(settled, { cpu, target, after }, { timeout: limit, polling: 'raf' })
  const result = await handle.jsonValue()
  await handle.dispose()
  assert(!result.failed)
  return result
}

async function pixels() {
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
  const { hash, width, height } = await samplePixels(canvas,
    cpu ? '.kernel-surface[data-frame-visible="true"]' : '.kernel-compositor', !cpu)
  return { sha: hash, bytes: width * height * 4 }
}

async function gpuStats() {
  const values = await Promise.all(page.workers().map(w => w.evaluate(() => globalThis.__vertexAB ?? null).catch(() => null)))
  const active = values.filter(Boolean)
  if (cpu) return null
  assert.equal(active.length, 1)
  assert.equal(active[0].build, Number(bit))
  return active[0]
}

// Keep document and node identifiers inside the renderer.
function editorAction(element, { action, zoom }) {
  let fiber = element[Object.keys(element).find(k => k.startsWith('__reactFiber$'))]
  while (fiber && !fiber.memoizedProps?.editor) fiber = fiber.return
  const editor = fiber?.memoizedProps.editor
  if (!editor) throw Error('No editor')
  const { doc, page } = editor.state
  const current = doc.pages.find(p => p.id === page)
  const bounds = element.getBoundingClientRect()
  const root = current.children.map(id => doc.nodes[id]).find(n => n && n.visible !== false &&
    !n.locked && n.width > 40 && n.height > 40 && n.children.length > 0)
  if (action === 'describe') return { nodes: Object.keys(doc.nodes).length, pages: doc.pages.length,
    managed: !!doc.colorManagement, analytic: doc.rasterProfile === 'analytic', hasRoot: !!root }
  if (action === 'select' || action === 'verify') {
    if (!root) throw Error('No editable root')
    if (action === 'select') editor.select([root.id])
    return { x: root.transform[4], y: root.transform[5], version: editor.state.version,
      selected: editor.state.selection.length === 1 && editor.state.selection[0] === root.id }
  }
  if (action === 'camera') {
    // Same command entry point as fit/typed zoom. Whole CSS-pixel origins give
    // the native exact-bucket path a chance to run. No document mutation.
    if (!root) throw Error('No editable root')
    const center = [root.transform[4] + Math.min(256, root.width / 2),
      root.transform[5] + Math.min(192, root.height / 2)]
    const target = [Math.round(bounds.width / 2 - center[0] * zoom),
      Math.round(bounds.height / 2 - center[1] * zoom), zoom]
    const start = performance.now()
    editor.setViewFromCommand({ x: target[0], y: target[1], zoom })
    return { target, start }
  }
}

async function inspect(name, frame, timing = {}) {
  const proof = await pixels()
  const current = await page.evaluate(settled, { cpu, target: frame.camera })
  assert(current && current.revision === frame.revision && current.width === frame.width && current.height === frame.height)
  assert.equal(proof.bytes, 4 * frame.width * frame.height)
  const gpu = await gpuStats()
  const { time, ...view } = frame
  const row = { name, ...view, ...proof, ...timing, gpu, cpu: { ...counters } }
  record.phases.push(row)
  console.log(key, mode, bit, name, Math.round(timing.ms ?? 0), gpu?.frames ?? counters.batches)
  return row
}

async function camera(name, zoom) {
  stage = name
  const { target, start } = await canvas.evaluate(editorAction, { action: 'camera', zoom })
  const frame = await waitFrame(target)
  return inspect(name, frame, { ms: frame.time - start })
}

async function pan(name, from, direction) {
  stage = name
  const box = await canvas.boundingBox()
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  const dx = 96 * direction, dy = 64 * direction
  await canvas.focus()
  await page.keyboard.down('Space')
  await page.mouse.move(x, y)
  const start = await page.evaluate(() => {
    const r = globalThis.__abPan = { times: [], done: false, up: 0 }
    addEventListener('pointerup', () => { r.up = performance.now(); r.done = true }, { capture: true, once: true })
    const tick = t => { if (!r.done && r.times.length < 4096) { r.times.push(t); requestAnimationFrame(tick) } }
    requestAnimationFrame(tick)
    return performance.now()
  })
  try {
    await page.mouse.down()
    await page.mouse.move(x + dx, y + dy, { steps: 16 })
    await page.mouse.up()
  } finally { await page.keyboard.up('Space') }
  const [cx, cy, z] = from.camera
  const frame = await waitFrame([cx + dx, cy + dy, z])
  const { intervals, up } = await page.evaluate(() => {
    const r = globalThis.__abPan
    r.done = true
    return { intervals: r.times.slice(1).map((t, i) => t - r.times[i]), up: r.up }
  })
  assert(up >= start && up <= frame.time && intervals.length < 4095)
  return inspect(name, frame, { ms: frame.time - start, releaseMs: frame.time - up, intervals })
}

try {
  await mkdir(profile, { mode: 0o700 })
  await copyFile(fixture, input)
  assert.equal(await digest(input), expected)
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
    !/^(CORE_|VITE_|CPU_SCANLINE_|NODE_OPTIONS|ELECTRON_|FUTUREOX_ACCEPTANCE_PROFILE|LD_PRELOAD|DYLD_)/.test(k)))
  env.CORE_TILE_SERIAL_SCANLINES = cpu ? bit : '0'
  // The trusted application still rejects the fixed test budget if it exceeds
  // available memory. Never override that rejection via child-only grants.
  env.CORE_DOCUMENT_MEMORY_BYTES = String(768 * 1024 * 1024)
  env.CORE_GPU_WORKING_BUDGET_MIB = '1024'
  app = await _electron.launch({ executablePath, args: [host, '--desktop-acceptance-profile=' + profile, ...(cpu ? ['--core-cpu-only'] : [])],
    cwd: host, env: scratch.environment(env), chromiumSandbox: true, timeout: 90000 })
  child = app.process()
  let partial = ''
  child.stdout.on('data', bytes => {
    const lines = (partial + bytes.toString('ascii')).split('\n')
    partial = lines.pop().slice(-128)
    for (const line of lines) {
      if (!/^FUTUREOX_AB_CPU(?: [0-9]{1,12}){6}$/.test(line)) continue
      counters.replies++
      const values = line.split(' ').slice(1).map(Number)
      for (const [i, k] of ['batches', 'serialWorkers', 'eligible', 'suppressed', 'tiled', 'linear'].entries()) counters[k] += values[i]
    }
  })
  page = await app.firstWindow({ timeout: 90000 })
  page.on('pageerror', () => { errors++ })
  record.window = await app.evaluate(({ BrowserWindow, app }) => {
    const window = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('design-app:')) ?? BrowserWindow.getAllWindows()[0]
    window.setContentSize(1280, 820)
    window.setIgnoreMouseEvents(true)
    window.webContents.setBackgroundThrottling(false)
    window.showInactive()
    return { size: window.getContentSize(), visible: window.isVisible() && !window.isMinimized(),
      electron: process.versions.electron, webgpu: app.getGPUFeatureStatus().webgpu }
  })
  assert(record.window.visible)
  await page.locator('.app-shell[data-editor-ready=true]').waitFor({ timeout: 90000 })
  const launch = await page.evaluate(() => ({ dpr: devicePixelRatio, cpuOnly: window.coreDesktop.renderPolicy.cpuOnly,
    memoryBytes: window.coreDesktop.documentCapacity.memoryBytes, budget: window.coreDesktop.renderPolicy.gpuWorkingBudgetMiB }))
  assert.equal(launch.cpuOnly, cpu)
  assert.equal(launch.memoryBytes, 768 * 1024 * 1024)
  assert.deepEqual(record.window.size, [1280, 820])
  if (!cpu) {
    assert.equal(launch.budget, 1024)
    assert.equal(record.window.webgpu, 'enabled')
    const hardware = await page.evaluate(async () => {
      const adapter = await navigator.gpu?.requestAdapter()
      return !!adapter && adapter.info?.isFallbackAdapter === false &&
        !/swiftshader|software/i.test(adapter.info.vendor)
    })
    assert(hardware)
    record.window.hardware = true
  }
  Object.assign(record.window, launch)
  stage = 'import'
  await page.bringToFront()
  await page.locator('.local-home').getByRole('button', { name: 'Figma', exact: true }).click()
  const opened = performance.now()
  await page.locator('input[type=file][accept*=".fd"]').setInputFiles(input, { timeout: limit })
  await page.waitForFunction(() => !document.querySelector('.local-home') || !!document.querySelector('.local-home-error'),
    null, { timeout: limit })
  assert.equal(await page.locator('.local-home-error').count(), 0)
  const notice = page.getByRole('button', { name: '关闭导入提示', exact: true })
  if (await notice.isVisible()) await notice.click()
  if (material) {
    stage = 'open-material'
    const entries = page.locator('.source-page-entry')
    await entries.first().waitFor({ timeout: limit })
    // Never substitute a cheaper material if the approved case fails.
    await page.waitForFunction(() => document.querySelectorAll('.source-page-entry').length === 43, null, { timeout: limit })
    await entries.nth(2).dblclick({ timeout: limit })
    await page.locator('.kernel-presentation').first().waitFor({ state: 'attached', timeout: limit })
    if (await notice.isVisible()) await notice.click()
  }
  canvas = page.getByTestId('canvas')
  stage = 'first-frame'
  const initial = await waitFrame()
  record.openMs = performance.now() - opened
  record.document = await canvas.evaluate(editorAction, { action: 'describe' })
  assert(record.document.nodes > 0 && record.document.hasRoot)
  await inspect('open', initial)
  const start = await camera('warm', 1)
  const forward = await pan('pan', start, 1)
  const reverse = await pan('reverse', forward, -1)
  assert.equal(reverse.sha, start.sha)
  // A separately named workload for the same board. Never retry a failed
  // 200% frame at a lower zoom inside a trial.
  await camera('out', key === 'art-low' ? .25 : .5)
  await camera('in', key === 'art-low' ? .5 : 2)
  const end = await camera('return', 1)
  assert.equal(end.sha, start.sha)
  assert.notEqual(forward.sha, start.sha)
  stage = 'selection'
  const before = await canvas.evaluate(editorAction, { action: 'select' })
  assert(before.selected)
  await canvas.focus()
  const selected = await waitFrame(end.camera)
  stage = 'nudge'
  const movedAt = await page.evaluate(() => performance.now())
  await page.keyboard.press('ArrowRight')
  const moved = await waitFrame(end.camera, selected.revision)
  const delta = await canvas.evaluate(editorAction, { action: 'verify' })
  assert(delta.version > before.version && delta.x > before.x && delta.y === before.y)
  const movedPixels = await inspect(stage, moved, { ms: moved.time - movedAt })
  assert.notEqual(movedPixels.sha, end.sha)
  stage = 'undo'
  const undoAt = await page.evaluate(() => performance.now())
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z')
  const restored = await waitFrame(end.camera, moved.revision)
  const state = await canvas.evaluate(editorAction, { action: 'verify' })
  assert.equal(state.x, before.x)
  assert.equal(state.y, before.y)
  const undo = await inspect(stage, restored, { ms: restored.time - undoAt })
  assert.equal(undo.sha, end.sha)
  assert(await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('design-app:'))
    return !!w && w.isVisible() && !w.isMinimized()
  }))
  assert.equal(errors, 0)
  if (cpu) {
    assert(counters.replies > 0)
    assert.equal(counters.suppressed, bit === '1' ? counters.eligible : 0)
    assert.equal(counters.serialWorkers > 0, bit === '1' && counters.batches > 0)
  } else {
    assert.equal(end.gpu.armed > 0, bit === '1')
  }
  // Drain the isolated workspace after the last timed checkpoint. This file
  // is an imported working copy; no save command targets the original.
  stage = 'workspace-drain'
  if (!material) {
    const drained = await page.waitForFunction(() => {
      if (document.querySelector('.save-status.error')) return 'error'
      const label = document.querySelector('.save-status-label')?.textContent ?? ''
      return /已保存到本机|Saved locally|已自动保存到工作副本|Saved to working copy/i.test(label) && 'saved'
    }, null, { timeout: limit })
    assert.equal(await drained.jsonValue(), 'saved')
    await drained.dispose()
    await page.evaluate(() => window.coreDesktop.workspace.list().then(() => true))
  }
  assert.equal(await page.locator('.save-status.error').count(), 0)
  record.ok = true
} catch (error) {
  record.failedStage = stage
  record.failure = await page?.evaluate(() => {
    const text = [...document.querySelectorAll('.kernel-status.error,.local-home-error,[role=alert]')]
      .map(el => el.textContent).join(' ')
    return /超时|timeout/i.test(text) ? 'deadline' : /内存|预算|超限|超过|budget/i.test(text) ? 'capacity' :
      /设备|device lost/i.test(text) ? 'device' : text ? 'other' : 'none'
  }).catch(() => 'unavailable')
  record.reason = error.name === 'TimeoutError' ? 'timeout' : error.name === 'AssertionError' ? 'contract' : 'runtime'
  console.error('Trial failed', mode, bit, key, stage, record.reason)
  process.exitCode = 1
} finally {
  try {
    await closeTestElectron(scratch, app, child, { closeTimeoutMs: 45000 })
    assert.equal(child?.exitCode, 0)
  }
  catch {
    record.closeFailed = true
    record.ok = false
    process.exitCode = 1
  }
  record.unchanged = await digest(fixture) === expected
  assert(record.unchanged)
  record.errors = errors
  record.ended = Date.now()
  await writeFile(output, JSON.stringify(record, null, 2), { flag: 'wx', mode: 0o600 })
}
