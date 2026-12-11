// Run with Bun. The same generated FD is opened through each built app's
// file input. Only initial selection and the view fit are programmatic. Pointer
// events, edits and rendering use the real Electron window and its isolated
// workspace. Threshold gates and variant plans live in drag-benchmark-gates.mjs
// (pure, unit-tested); this driver only executes them against the real app.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import {
  DRAG_BENCHMARK_USAGE, UsageError, buildDragScenario, collectRoundGaps, evaluateDragGates, normalizeDisplayHz,
  parseBenchmarkArgs, rafSummary, releaseSamples, renderVariantPlaybook, selectDisplayTier, STRICT_EXIT, summarizeDragRun,
  thresholdsExitCode,
} from './drag-benchmark-gates.mjs'
import { assertNativeZoomFrame, waitForNativeZoomFrame } from '../../design-desktop/scripts/lib/high-zoom-contract.mjs'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'

let checkout, count, variant, thresholdsMode, forcedHz, jsonOut, observation, plan
try {
  const args = parseBenchmarkArgs(process.argv.slice(2))
  if (args.help) {
    console.log(`${DRAG_BENCHMARK_USAGE}\n\nVariants:\n${renderVariantPlaybook()}`)
    process.exit(0)
  }
  ({ checkout, count, variant, thresholdsMode, forcedHz, jsonOut, observation } = args)
  plan = buildDragScenario(args)
} catch (error) {
  if (error instanceof UsageError) console.error(`ERROR: ${error.message}\n\n${DRAG_BENCHMARK_USAGE}`)
  else console.error(error?.stack ?? String(error))
  process.exit(2)
}
// Heavy imports stay behind argument validation so usage/typo paths stay
// hermetic under plain Node without desktop dependencies.
const { _electron } = await import('@playwright/test')
const { blank, node, defaultLayout } = await import('../src/model.ts')
const { initializePicking } = await import('../src/kernel/picking.ts')
const { encodeDocumentBinary } = await import('../src/kernel/binfmt.ts')
const { buildInputs } = await import('../../design-desktop/scripts/build-inputs.mjs')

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
const frameIds = [], markIds = [], fillerIds = []
for (let b = 0; b < plan.frames; b++) {
  const frame = add(doc.pages[0], node('frame', b * plan.frameStride, 0, plan.frame.width, plan.frame.height))
  const group = add(frame, node('group', plan.group.x, plan.group.y, plan.group.width, plan.group.height))
  const reparentTarget = plan.postcondition === 'reparent-chain' && b === 0
  // A normal drag keeps group membership. Give the cross-frame target a
  // frame parent and keep its world position, while the group holds the fillers.
  const markX = plan.mark.x + (reparentTarget ? plan.group.x : 0)
  const markY = plan.mark.y + (reparentTarget ? plan.group.y : 0)
  const mark = add(reparentTarget ? frame : group, node('rectangle', markX, markY, plan.mark.width, plan.mark.height))
  mark.fills[0].color = plan.mark.fill
  frameIds.push(frame.id); markIds.push(mark.id)
  for (let i = 1; i < plan.leavesPerFrame; i++)
    fillerIds.push(add(group, node(i % 3 ? 'rectangle' : 'ellipse', i % 40 * 32, 300 + Math.floor(i / 40) * 28, 25, 20)).id)
}
let layoutFrameId, dragChildId
if (plan.layout) {
  const layoutFrame = add(doc.pages[0], node('frame', plan.layout.x, plan.layout.y, plan.layout.width, plan.layout.height))
  layoutFrame.name = 'Auto layout dragout'
  const pad = plan.layout.child.padding, gap = plan.layout.child.gap
  layoutFrame.layout = { ...defaultLayout(), mode: 'vertical', gap, padding: [pad, pad, pad, pad] }
  for (let c = 0; c < plan.layout.children; c++) {
    const child = add(layoutFrame, node('rectangle', pad, pad + c * (plan.layout.child.height + gap),
      plan.layout.child.width, plan.layout.child.height))
    child.fills[0].color = plan.layout.child.fill
    if (c === plan.dragChildIndexOfLayout) dragChildId = child.id
  }
  layoutFrameId = layoutFrame.id
}
// Programmatic initial selection; everything after it is real input.
const target = markIds[0]
const selectionIds = plan.selectionCount === 0 ? [] : [target, ...fillerIds.slice(0, plan.selectionCount - 1)]
const probeId = plan.postcondition === 'view-pan' ? null
  : plan.postcondition === 'layout-exit' ? dragChildId : target
// The view fit runs on a different selection than the gesture itself when the
// variant needs a frame (not its child) to fill the viewport first.
const fitSelectionIds = plan.fixedFitCount ? [target, ...fillerIds.slice(0, plan.fixedFitCount - 1)]
  : plan.fit === 'layout-frame' ? [layoutFrameId]
  : plan.fit === 'frame-pair' ? frameIds.slice(0, 2)
  : plan.fit === 'first-frame' ? [frameIds[0]] : selectionIds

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
  const host = await app.evaluate(({ app, BrowserWindow, screen }) => {
    const w = BrowserWindow.getAllWindows()[0]
    w.setContentSize(1280, 820)
    w.setIgnoreMouseEvents(true)
    w.showInactive()
    w.webContents.setBackgroundThrottling(false)
    return { size: w.getContentSize(), electron: process.versions.electron, webgpu: app.getGPUFeatureStatus().webgpu,
      displayFrequency: screen.getPrimaryDisplay().displayFrequency }
  })
  assert.equal(host.webgpu, 'enabled')
  await page.locator('.app-shell[data-editor-ready="true"]').waitFor()
  await page.locator('.local-home').getByRole('button', { name: 'Figma', exact: true }).click()
  await page.locator('input[type=file][accept*=".fd"]').setInputFiles(fixture)
  const canvas = page.getByTestId('canvas')
  await page.getByTestId('layer-' + doc.pages[0].children[0]).waitFor({ timeout: 90000 })
  const ready = async (phase, afterRevision) => {
    const { current } = await waitForNativeZoomFrame(page, { afterRevision, timeoutMs: 60000 })
    try {
      assertNativeZoomFrame(current, { afterRevision })
    } catch (error) {
      const tiles = current.tiles.map(({ detailReady, renderer, samplingScale, requestedCameraZoom, revision, requestedRevision }) =>
        ({ detailReady, renderer, samplingScale, requestedCameraZoom, revision, requestedRevision }))
      throw new Error(`${phase}: ${error.message} ${JSON.stringify({ afterRevision, tiles })}`, { cause: error })
    }
    return Number(current.tiles.find(t => t.detailReady === 'true').revision)
  }
  await canvas.evaluate((el, config) => {
    let fiber = el[Object.keys(el).find(k => k.startsWith('__reactFiber$'))]
    while (fiber && !fiber.memoizedProps?.editor) fiber = fiber.return
    const editor = fiber.memoizedProps.editor
    editor.select(config.select)
    window.selectIds = ids => editor.select(ids)
    window.selectionPositions = () => editor.state.selection.map(id => editor.state.doc.nodes[id].transform[4])
    window.probeState = () => {
      const nodes = editor.state.doc.nodes
      const parents = new Map()
      for (const entry of Object.values(nodes)) for (const child of entry.children ?? []) parents.set(child, entry.id)
      for (const pageEntry of editor.state.doc.pages) for (const child of pageEntry.children) parents.set(child, pageEntry.id)
      const chainOf = at => {
        const chain = []
        while (at && nodes[at]) { chain.push(at); at = parents.get(at) }
        return chain
      }
      const node = config.id ? nodes[config.id] : undefined
      return { transform: node?.transform, width: node?.width, height: node?.height, absolute: !!node?.sizing?.absolute,
        chain: config.id ? chainOf(config.id) : [], selection: [...editor.state.selection],
        schema: editor.state.doc.schemaVersion, view: editor.effectiveView(), nodeCount: Object.keys(nodes).length }
    }
  }, { select: fitSelectionIds, id: probeId })
  await page.getByLabel('缩放与视图设置').click()
  await page.getByRole('button', { name: plan.fit === 'all' ? /适合全部/ : /适合选择/ }).click()
  let revision = await ready('fit')
  if (plan.fixedFitCount) await page.evaluate(ids => window.selectIds(ids), selectionIds)
  if (plan.postcondition === 'layout-exit') await page.evaluate(id => window.selectIds([id]), dragChildId)
  if (plan.fit === 'frame-pair' || plan.fit === 'first-frame') await page.evaluate(id => window.selectIds([id]), target)
  if (plan.focusCanvas) await canvas.focus()
  const grabTargetBox = async () => plan.grab === 'canvas-center' ? await canvas.boundingBox()
    : plan.grab === 'selection-member' ? await page.locator(`[data-testid="canvas-selection-member"][data-node-id="${target}"]`).boundingBox()
    : plan.grab === 'resize-handle-2' ? await page.getByTestId('resize-2').boundingBox()
    : await page.getByTestId('canvas-selection-outline').boundingBox()
  const rows = []
  for (const round of plan.rounds) {
    const box = await grabTargetBox()
    assert.ok(box?.width > plan.minGrabPx && box.height > plan.minGrabPx, 'Gesture target is not visible')
    const [gx, gy] = [box.x + box.width / 2, box.y + box.height / 2]
    const before = await page.evaluate(() => window.probeState())
    const positions = plan.selectionCount > 1 ? await page.evaluate(() => window.selectionPositions()) : undefined
    const moveX = round.dxDoc ? round.dxDoc * before.view.zoom : round.dxScreen
    const moveY = round.dyDoc ? round.dyDoc * before.view.zoom : round.dyScreen
    await page.mouse.move(gx, gy)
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
    if (plan.modifierKey) await page.keyboard.down(plan.modifierKey)
    if (plan.holdKey) await page.keyboard.down(plan.holdKey)
    await page.mouse.down()
    for (let i = 1; i <= plan.steps; i++) await page.mouse.move(gx + moveX * i / plan.steps, gy + moveY * i / plan.steps)
    const released = performance.now()
    await page.mouse.up()
    if (plan.modifierKey) await page.keyboard.up(plan.modifierKey)
    if (plan.holdKey) await page.keyboard.up(plan.holdKey)
    const probe = await page.evaluate(() => window.endProbe())
    assert.ok(probe.visible && probe.gaps.length > 1, 'No visible frame callbacks')
    if (plan.postcondition === 'view-pan') {
      // Panning changes the requested camera while retaining the document revision.
      await page.waitForFunction(previous => {
        const surface = document.querySelector('.kernel-presentation')
        if (!surface) return false
        const x = Number(surface.dataset.requestedCameraX)
        const y = Number(surface.dataset.requestedCameraY)
        return Number.isFinite(x) && Number.isFinite(y) && (x !== previous.x || y !== previous.y)
      }, before.view)
      revision = await ready(`release ${rows.length + 1}`)
    } else revision = await ready(`release ${rows.length + 1}`, revision)
    const releaseMs = performance.now() - released
    const after = await page.evaluate(() => window.probeState())
    assert.equal(after.schema, 38)
    // One deterministic postcondition family per variant (see playbook).
    if (plan.postcondition === 'move-delta') {
      assert.ok((after.transform[4] - before.transform[4]) * moveX > 0)
      assert.equal(after.selection.length, plan.selectionCount)
      assert.ok(after.selection.includes(target))
      if (positions) {
        assert.deepEqual(after.selection, selectionIds)
        const moved = await page.evaluate(() => window.selectionPositions())
        assert.ok(moved.every((x, i) => (x - positions[i]) * moveX > 0), 'A selected sibling did not move')
      }
    } else if (plan.postcondition === 'duplicate-count') {
      assert.equal(after.nodeCount, before.nodeCount + 1)
      assert.deepEqual(after.transform, before.transform)
      assert.equal(after.selection.length, 1)
      assert.ok(!before.selection.includes(after.selection[0]))
    } else if (plan.postcondition === 'reparent-chain') {
      assert.deepEqual(after.selection, [target])
      assert.ok(moveX > 0 ? after.chain.includes(frameIds[1]) : after.chain.includes(frameIds[0]),
        `Cross-frame drop failed in round ${rows.length + 1}: ${JSON.stringify({
          zoom: before.view.zoom, destination: [gx + moveX, gy + moveY],
          before: before.transform, after: after.transform, chain: after.chain,
        })}`)
    } else if (plan.postcondition === 'layout-exit') {
      const exited = !after.chain.includes(layoutFrameId) || after.absolute
      assert.equal(exited, moveX < 0,
        `Layout exit state did not follow the drag direction: ${after.chain.join(' < ')} absolute=${after.absolute}`)
    } else if (plan.postcondition === 'resize-axes') {
      assert.equal(Math.sign(after.width - before.width), Math.sign(moveX))
      assert.equal(Math.sign(after.height - before.height), Math.sign(moveY))
    } else if (plan.postcondition === 'view-pan') {
      assert.deepEqual(after.selection, [])
      assert.ok(after.view.x !== before.view.x || after.view.y !== before.view.y, 'Pan did not move the camera')
      if (variant === 'hand-pan-forward') assert.ok(after.view.x > before.view.x && after.view.zoom === before.view.zoom)
    }
    const pixels = await canvas.locator('canvas.kernel-compositor:visible').evaluate(async el => {
      const ctx = new OffscreenCanvas(el.width, el.height).getContext('2d')
      ctx.drawImage(el, 0, 0)
      const rgba = ctx.getImageData(0, 0, el.width, el.height).data
      if (!rgba.some((v, i) => i % 4 === 0 && v !== rgba[i + 2])) throw Error('Missing colored target')
      return [...new Uint8Array(await crypto.subtle.digest('SHA-256', rgba))]
        .map(n => n.toString(16).padStart(2, '0')).join('')
    })
    rows.push({ dx: moveX, dy: moveY, warmup: !rows.length, revision, after, ...probe, releaseMs, pixels })
  }
  assert.deepEqual(errors, [])
  const displayHz = normalizeDisplayHz(host.displayFrequency)
  const { tierHz, notes } = selectDisplayTier({ displayHz, forcedHz })
  const raf = rafSummary(collectRoundGaps(rows))
  const releases = releaseSamples(rows)
  const gates = thresholdsMode === 'off' ? null : evaluateDragGates({
    variant, count, tierHz, raf, releases, firstReleaseMs: rows[0].releaseMs,
  })
  const summary = summarizeDragRun({ variant, count, nodesTotal: plan.nodesTotal, displayHz, tierHz, thresholdsMode, rows, raf, releases, gates, notes })
  console.log(JSON.stringify({ count, host, observation, manifest: hash(manifest), fixture: hash(bytes), rows,
    variant, displayHz, tierHz, summary }))
  if (jsonOut) {
    await mkdir(path.dirname(jsonOut), { recursive: true })
    const report = { schema: 1, benchmark: 'nested-drag', generatedAt: new Date().toISOString(),
      manifest: hash(manifest), fixture: hash(bytes),
      renderExperiments: JSON.parse(manifest).renderExperiments ?? [],
      environment: { electron: host.electron, webgpu: host.webgpu, size: host.size, dpr: rows.at(-1)?.dpr }, ...summary }
    await writeFile(jsonOut, `${JSON.stringify(report, null, 2)}\n`)
  }
  for (const note of notes) console.error(`DRAG_GATE_NOTE ${note}`)
  if (gates) {
    console.error(`DRAG_GATE ${variant} count=${count} tier=${tierHz}Hz verdict=${gates.verdict} asserted=${gates.asserted} not_asserted=${gates.notAsserted}`)
    const exitCode = thresholdsExitCode(thresholdsMode, gates)
    if (exitCode === STRICT_EXIT.FAIL) {
      console.error(`DRAG_GATE_STRICT FAIL ${gates.checks.filter(check => check.result === 'FAIL')
        .map(check => `${check.metric} actual=${check.actual} target=${check.comparator} ${check.target}`).join('; ')}`)
    } else if (exitCode === STRICT_EXIT.NOT_ASSERTED) {
      console.error(`DRAG_GATE_STRICT NOT_ASSERTED: this run checked no published threshold, so it cannot pass as a gate (${gates.notAsserted} checks without a target)`)
    }
    if (exitCode) process.exitCode = exitCode
  }
} finally { await closeTestElectron(scratch, app, child) }
