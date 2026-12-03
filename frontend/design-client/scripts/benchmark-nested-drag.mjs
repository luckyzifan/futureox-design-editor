// Run with Bun. The same generated FD is opened through each built app's
// file input. Only initial selection is programmatic. Pointer events, edits
// and rendering use the real Electron window and its isolated workspace.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { _electron } from '@playwright/test'
import { blank, node } from '../src/model.ts'
import { initializePicking } from '../src/kernel/picking.ts'
import { encodeDocumentBinary } from '../src/kernel/binfmt.ts'
import { buildInputs } from '../../design-desktop/scripts/build-inputs.mjs'
import { assertNativeZoomFrame, waitForNativeZoomFrame } from '../../design-desktop/scripts/lib/high-zoom-contract.mjs'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'

const [checkout, countArg, observation] = process.argv.slice(2)
assert.ok(!observation || observation === '--trace-json')
const count = Number(countArg)
assert.ok(checkout && [300, 3000, 20000].includes(count), 'Expected checkout and 300, 3000 or 20000 leaves')
const core = path.resolve(checkout), desktop = path.join(core, 'frontend/design-desktop')
const manifest = await readFile(path.join(desktop, 'dist/build-manifest.json'))
assert.deepEqual(JSON.parse(manifest).sources, await buildInputs(core), 'Desktop source changed after build')
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
await initializePicking({
  wasm: await readFile(new URL('../public/kernel/design_kernel_bg.wasm', import.meta.url)),
  font: await readFile(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)),
})

let serial = 0
const id = () => 'aaaaaaaa-aaaa-4aaa-8aaa-' + String(++serial).padStart(12, '0')
const doc = blank('Nested drag')
doc.schemaVersion = 38
doc.id = id()
doc.pages[0].id = id()
function add(parent, item) {
  item.id = id()
  for (const fill of item.fills) fill.id = id()
  parent.children.push(item.id)
  doc.nodes[item.id] = item
  return item
}
let target
for (let b = 0; b < 10; b++) {
  const frame = add(doc.pages[0], node('frame', b * 1500, 0, 1450, 1800))
  const group = add(frame, node('group', 40, 40, 1400, 1750))
  const mark = add(group, node('rectangle', 100, 100, 160, 128))
  mark.fills[0].color = '#157fbd'
  target ??= mark.id
  for (let i = 1; i < count / 10; i++)
    add(group, node(i % 3 ? 'rectangle' : 'ellipse', i % 40 * 32, 300 + Math.floor(i / 40) * 28, 25, 20))
}
const bytes = encodeDocumentBinary(doc)
const scratch = await createTestScratch('nested-drag-')
let app, child
try {
  const fixture = path.join(scratch.root, 'boards.fd')
  await writeFile(fixture, bytes)
  const electron = createRequire(path.join(desktop, 'package.json'))('electron')
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
    !/^(CORE_|VITE_DESIGN_|ELECTRON_RUN_AS_NODE|NODE_OPTIONS|LD_PRELOAD|DYLD_)/.test(k)))
  app = await _electron.launch({ executablePath: electron, args: [desktop, '--desktop-isolated-profile'],
    cwd: desktop, chromiumSandbox: true, env: scratch.environment(env), timeout: 45000 })
  child = app.process()
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', e => errors.push(String(e)))
  const host = await app.evaluate(({ app, BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]
    w.setContentSize(1280, 820)
    w.setIgnoreMouseEvents(true)
    w.showInactive()
    w.webContents.setBackgroundThrottling(false)
    return { size: w.getContentSize(), electron: process.versions.electron, webgpu: app.getGPUFeatureStatus().webgpu }
  })
  assert.equal(host.webgpu, 'enabled')
  await page.locator('.app-shell[data-editor-ready="true"]').waitFor()
  await page.locator('input[type=file][accept*=".fd"]').setInputFiles(fixture)
  const canvas = page.getByTestId('canvas')
  await page.getByTestId('layer-' + doc.pages[0].children[0]).waitFor({ timeout: 90000 })
  const ready = async afterRevision => {
    const { current } = await waitForNativeZoomFrame(page, { afterRevision, timeoutMs: 60000 })
    assertNativeZoomFrame(current, { afterRevision })
    return Number(current.tiles.find(t => t.detailReady === 'true').revision)
  }
  await ready()
  await canvas.evaluate((el, id) => {
    let fiber = el[Object.keys(el).find(k => k.startsWith('__reactFiber$'))]
    while (fiber && !fiber.memoizedProps?.editor) fiber = fiber.return
    const editor = fiber.memoizedProps.editor
    editor.select([id])
    window.probeState = () => ({ transform: editor.state.doc.nodes[id].transform,
      selection: editor.state.selection, schema: editor.state.doc.schemaVersion, view: editor.effectiveView() })
  }, target)
  await page.getByLabel('缩放与视图设置').click()
  await page.getByRole('button', { name: /适合选择/ }).click()
  let revision = await ready()
  const rows = []
  for (const dx of [40, -40, 40]) {
    const box = await page.getByTestId('canvas-selection-outline').boundingBox()
    assert.ok(box?.width > 40 && box.height > 40)
    const x = box.x + box.width / 2, y = box.y + box.height / 2
    const before = await page.evaluate(() => window.probeState())
    await page.mouse.move(x, y)
    await page.evaluate(trace => {
      if (document.hidden) throw Error('The measured window must be visible')
      // Optional diagnostic run, kept separate from the uninstrumented A/B.
      const original = JSON.stringify
      const wire = []
      if (trace) JSON.stringify = (...args) => {
        if (!args[0]?.nodes || !args[0]?.pages) return original(...args)
        const start = performance.now(), json = original(...args)
        wire.push({ ms: performance.now() - start, chars: json.length })
        return json
      }
      const marks = [performance.now()]
      let active = true
      let visible = true
      function tick() {
        if (!active) return
        visible &&= !document.hidden
        marks.push(performance.now())
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
      window.endProbe = () => {
        active = false
        if (trace) JSON.stringify = original
        marks.push(performance.now())
        const gaps = marks.slice(1).map((time, i) => time - marks[i])
        return { gaps, wire, visible, dpr: devicePixelRatio }
      }
    }, !!observation)
    await page.mouse.down()
    for (let i = 1; i <= 24; i++) await page.mouse.move(x + dx * i / 24, y)
    const released = performance.now()
    await page.mouse.up()
    const probe = await page.evaluate(() => window.endProbe())
    assert.ok(probe.visible && probe.gaps.length > 1, 'No visible frame callbacks')
    revision = await ready(revision)
    const releaseMs = performance.now() - released
    const after = await page.evaluate(() => window.probeState())
    assert.equal(after.schema, 38)
    assert.deepEqual(after.selection, [target])
    assert.ok((after.transform[4] - before.transform[4]) * dx > 0)
    const pixels = await canvas.locator('canvas.kernel-compositor:visible').evaluate(async el => {
      const ctx = new OffscreenCanvas(el.width, el.height).getContext('2d')
      ctx.drawImage(el, 0, 0)
      const rgba = ctx.getImageData(0, 0, el.width, el.height).data
      if (!rgba.some((v, i) => i % 4 === 0 && v !== rgba[i + 2])) throw Error('Missing colored target')
      return [...new Uint8Array(await crypto.subtle.digest('SHA-256', rgba))]
        .map(n => n.toString(16).padStart(2, '0')).join('')
    })
    rows.push({ dx, warmup: !rows.length, revision, after, ...probe, releaseMs, pixels })
  }
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ count, host, observation, manifest: hash(manifest), fixture: hash(bytes), rows }))
} finally { await closeTestElectron(scratch, app, child) }
