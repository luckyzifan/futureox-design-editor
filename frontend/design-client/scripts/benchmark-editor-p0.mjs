import { observeOpen, exerciseSubtree } from './benchmark-editor-trace.mjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

// node benchmark-editor-p0.mjs <checkout> <absolute fixture> <new result.json> [open|zoom|edit|kernel|cold|instance|mapped|group]
// Use independent processes in ABBA order. Keep measurements (including
// camera state and fingerprints) private. Share only the comparator output.
const [repo, file, output, mode = 'edit'] = process.argv.slice(2)
assert(
  repo &&
    file &&
    path.isAbsolute(file) &&
    /\.(fig|sketch)$/i.test(file) &&
    output &&
    path.isAbsolute(output) &&
    /\.json$/i.test(output) &&
    ['open', 'zoom', 'edit', 'kernel', 'cold', 'instance', 'mapped', 'group'].includes(mode),
  'Supply a checkout, an absolute design file, a new absolute .json output and the measurement mode',
)
const desktop = path.resolve(repo, 'frontend/design-desktop')
const cli = (p) => import(pathToFileURL(path.join(desktop, 'scripts', p)).href)
const { assertCurrentDesktopBuild } = await cli('build-inputs.mjs')
const { waitForNativeZoomFrame, assertNativeZoomFrame, describeAcceptedZoomFrame } =
  await cli('lib/high-zoom-contract.mjs')
const { createTestScratch, closeTestElectron } = await import(pathToFileURL(path.resolve(repo, 'scripts/lib/test-scratch.mjs')).href)
const { _electron } = createRequire(path.join(desktop, '../design-client/package.json'))('@playwright/test')
const electron = createRequire(path.join(desktop, 'package.json'))('electron')
const sha = async (f) =>
  createHash('sha256')
    .update(await readFile(f))
    .digest('hex')
const build = await assertCurrentDesktopBuild(desktop)
const input = await sha(file)
const result = {
  input,
  profile: build.profile,
  wasm: await sha(path.join(desktop, 'dist/renderer/kernel/design_kernel_bg.wasm')),
  steps: [],
}
await writeFile(output, JSON.stringify(result), { flag: 'wx', mode: 0o600 })
const scratch = await createTestScratch('perf-editor-')
const mark = async (data) => {
  result.steps.push(data)
  console.log(JSON.stringify(data))
  await writeFile(output, JSON.stringify(result, null, 2))
}
let app, page, child
try {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !/^(CORE_|VITE_DESIGN_|ELECTRON_RUN_AS_NODE|NODE_OPTIONS|LD_PRELOAD|DYLD_)/.test(key),
    ),
  )
  app = await _electron.launch({
    executablePath: electron,
    args: [desktop, '--desktop-isolated-profile'],
    cwd: desktop,
    env: scratch.environment(env),
    chromiumSandbox: true,
    timeout: 60000,
  })
  child = app.process()
  page = await app.firstWindow({ timeout: 60000 })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  result.host = await app.evaluate(({ BrowserWindow, screen, powerMonitor }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().startsWith('design-app:'))
    w.setContentSize(1280, 820)
    w.setIgnoreMouseEvents(true)
    w.showInactive()
    w.webContents.setBackgroundThrottling(false)
    const display = screen.getDisplayMatching(w.getBounds())
    return {
      size: w.getContentSize(),
      electron: process.versions.electron,
      hz: display.displayFrequency,
      dpr: display.scaleFactor,
      battery: powerMonitor.isOnBatteryPower(),
    }
  })
  await page.locator('.app-shell[data-editor-ready="true"]').waitFor({ timeout: 60000 })
  result.gpu = await page.evaluate(async () => {
    const a = await navigator.gpu.requestAdapter()
    return { fallback: a?.info.isFallbackAdapter, vendor: a?.info.vendor, architecture: a?.info.architecture }
  })
  assert.equal(result.gpu.fallback, false)
  const canvas = page.getByTestId('canvas')
  const startTrace = () =>
    page.evaluate(() => {
      const data = { frames: [], wheel: [], active: true }
      window.measureNav = data
      let prev = performance.now()
      const tick = () => {
        if (!data.active) return
        const now = performance.now()
        data.frames.push(now - prev)
        prev = now
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
      data.onWheel = () => data.wheel.push(performance.now())
      addEventListener('wheel', data.onWheel, true)
    })
  const stopTrace = () =>
    page.evaluate(() => {
      const d = window.measureNav
      d.active = false
      removeEventListener('wheel', d.onWheel, true)
      const a = d.frames.sort((a, b) => a - b)
      return {
        n: a.length,
        raf95: a[Math.floor(a.length * 0.95)],
        rafMax: a.at(-1),
        over25: a.filter((x) => x > 25).length,
        wheel: d.wheel.length,
        intervals: d.wheel.slice(1).map((v, i) => Math.round(v - d.wheel[i])),
      }
    })
  const ready = async (options) => {
    const { current } = await waitForNativeZoomFrame(page, { timeoutMs: 100000, ...options })
    assertNativeZoomFrame(current, options)
    return describeAcceptedZoomFrame(current)
  }
  // Read state outside the action-to-ready interval. Subtree selection and
  // property editing use the live editor. History is driven by the keyboard.
  const read = () =>
    canvas.evaluate((el) => {
      let f = el[Object.keys(el).find((x) => x.startsWith('__reactFiber$'))]
      while (f && !f.memoizedProps?.editor) f = f.return
      const e = f.memoizedProps.editor
      return {
        nodes: Object.keys(e.state.doc.nodes).length,
        pages: e.state.doc.pages.length,
        version: e.state.version,
        view: e.effectiveView(),
        selected: e.state.selection.length,
      }
    })
  const pixels = () =>
    page
      .locator('canvas.kernel-compositor:visible')
      .first()
      .evaluate(async (el) => {
        const copy = new OffscreenCanvas(el.width, el.height),
          ctx = copy.getContext('2d', { willReadFrequently: true, colorSpace: 'srgb' })
        ctx.drawImage(el, 0, 0)
        const data = ctx.getImageData(0, 0, copy.width, copy.height).data
        if (!data.some((c, i) => i % 4 !== 3 && c < 180)) throw Error('empty image')
        const hash = await crypto.subtle.digest('SHA-256', data)
        return Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, '0')).join('')
      })
  const field = page.locator('input[type=file][accept*=".fd"]').first()
  const finishOpen = ['cold','instance','mapped','group','edit'].includes(mode) ? await observeOpen(page) : undefined
  await startTrace()
  const begin = performance.now()
  await field.setInputFiles(file)
  await page.waitForFunction(
    () => !document.querySelector('.local-home') || document.querySelector('.local-home-error')?.textContent,
    null,
    { timeout: 120000 },
  )
  assert.deepEqual(await page.locator('.local-home-error').allTextContents(), [])
  const shell = performance.now() - begin
  const first = await ready()
  const open = performance.now() - begin
  const trace = await stopTrace()
  if (finishOpen) result.openTrace = await finishOpen()
  const notice = page.getByRole('button', { name: '关闭导入提示', exact: true })
  if (await notice.isVisible()) await notice.click()
  await delay(400)
  const state = await read()
  assert(state.nodes > 0)
  await ready({ zoom: state.view.zoom, zoomTolerance: 1e-6 })
  const initial = await pixels()
  await mark({ name: 'open', shell, open, ...first, ...trace, ...state, hash: initial })
  if (mode === 'instance' || mode === 'mapped' || mode === 'group') {
    await exerciseSubtree({canvas, page, mark, read, ready, pixels, group: mode === 'group', mapped: mode === 'mapped'})
  } else if (mode === 'kernel') {
    const { measureResidentKernel } = await import('./measure-resident-kernel.mjs')
    const serialized = await canvas.evaluate(el => {
      let f = el[Object.keys(el).find(key => key.startsWith('__reactFiber$'))]
      while (f && !f.memoizedProps?.editor) f = f.return
      return JSON.stringify(f.memoizedProps.editor.state.doc)
    })
    result.kernel = await measureResidentKernel(repo, serialized, result.wasm)
  } else if (mode !== 'open' && mode !== 'cold') {
    const box = await canvas.boundingBox()
    const x = box.x + box.width / 2,
      y = box.y + box.height / 2
    await page.mouse.move(x, y)
    const zoomHashes = new Map()
    for (let pass = 0; pass < 4; pass++) {
      await delay(280)
      await page.keyboard.down('Control')
      await startTrace()
      const up = pass % 2 === 0
      const count = 18
      for (let i = 0; i < count; i++) {
        await page.mouse.wheel(0, up ? -16 : 16)
        if (i !== count - 1) await delay(12)
      }
      const last = performance.now()
      await page.keyboard.up('Control')
      const events = await stopTrace()
      const zoom = state.view.zoom * (up ? Math.exp(16 * count * 0.003) : 1)
      const frame = await ready({ zoom, zoomTolerance: Math.max(zoom * 0.0005, 0.00001) })
      const settle = performance.now() - last
      const current = await read(),
        hash = await pixels()
      await mark({ name: 'zoom-' + pass, settle, ...frame, ...events, ...current, hash })
      assert.equal(events.wheel, count)
      if (zoomHashes.has(up)) assert.equal(hash, zoomHashes.get(up), 'Different pixels on the same camera revisit')
      zoomHashes.set(up, hash)
    }
    if (mode === 'edit') {
      await delay(420)
      await canvas.focus()
      await page.keyboard.press('Escape')
      await page.keyboard.press('r')
      await delay(250)
      await page.mouse.move(x - 50, y - 30)
      const drawAt = performance.now()
      await page.mouse.down()
      await page.mouse.move(x + 50, y + 30, { steps: 8 })
      const dragMs = performance.now() - drawAt
      await delay(140)
      let revision = result.steps.at(-1).revision
      const editHashes = new Map()
      const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
      for (const [name, action, delta] of [
        ['insert', () => page.mouse.up(), 1],
        ['delete', () => page.keyboard.press('Backspace'), 0],
        ['undo', () => page.keyboard.press(modifier + '+z'), 1],
        ['redo', () => page.keyboard.press(modifier + '+Shift+z'), 0],
      ]) {
        const start = performance.now()
        await action()
        const inputMs = performance.now() - start
        const frame = await ready({ afterRevision: revision })
        const settle = performance.now() - start
        const current = await read()
        const hash = await pixels()
        await mark({ name, settle, inputMs, ...(name === 'insert' && { dragMs }), ...frame, ...current, hash })
        assert.equal(current.nodes, state.nodes + delta)
        if (editHashes.has(delta)) assert.equal(hash, editHashes.get(delta), 'Undo/redo did not restore exact pixels')
        editHashes.set(delta, hash)
        revision = frame.revision
      }
    }
  }
  assert.equal(await sha(file), input)
  assert.deepEqual(errors, [])
  result.passed = true
} catch (e) {
  result.failed = String(e).slice(0, 650)
  console.error(e)
  process.exitCode = 1
} finally {
  try {
    await writeFile(output, JSON.stringify(result, null, 2))
  } finally {
    await closeTestElectron(scratch, app, child)
  }
}
