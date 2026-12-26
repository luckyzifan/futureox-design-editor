import assert from 'node:assert/strict'
import { certifiedPixels, exactFrame, importLocal } from './window.mjs'
import { LAYER_TREE_SELECTOR, layerTreeIO, resolveVirtualLayer } from './virtual-layers.mjs'

export const layer = (page, name) => page.locator('[data-layer-id]').filter({
  has: page.getByText(name, { exact: true }),
}).first()

function layerRowFor(page, row) {
  // data-testid is set by Layers.tsx to layer-<node id>; Playwright matches it
  // as an exact attribute value without interpolating document ids into CSS.
  return page.getByTestId(`layer-${row.id}`)
}

async function waitForExpanded(page, id, expanded) {
  await page.waitForFunction(({ selector, id, expanded }) => {
    const tree = document.querySelector(selector)
    if (!tree) return false
    return [...tree.querySelectorAll('[role="treeitem"][data-layer-id]')].some(row =>
      row.getAttribute('data-layer-id') === id && row.getAttribute('aria-expanded') === String(expanded))
  }, { selector: LAYER_TREE_SELECTOR, id, expanded })
}

async function resolveLayerRow(page, name, options = {}, io = layerTreeIO(page)) {
  const row = await resolveVirtualLayer(io, name, options)
  const locator = layerRowFor(page, row)
  await locator.waitFor({ state: 'visible' })
  return { ...row, locator }
}

// Scroll the real virtual layer tree to a row, verifying its flattened-tree
// hierarchy and keeping it mounted for the caller's click/assertions.
export async function revealLayer(page, name, options = {}) {
  return (await resolveLayerRow(page, name, options)).locator
}

// Expand each ancestor in order. The path must start at a root row (level 1);
// each row's aria-level and parent/child subtree ordering are verified while
// scrolling, and the final resolved ancestor is returned for leaf lookup.
export async function expand(page, ...ancestors) {
  const io = layerTreeIO(page)
  let parent
  for (const [index, name] of ancestors.entries()) {
    const row = await resolveLayerRow(page, name, {
      level: index + 1,
      ...(parent ? { after: parent } : {}),
    }, io)
    if (row.expanded === 'false') {
      await row.locator.locator('.disclosure').click()
      await waitForExpanded(page, row.id, true)
      row.expanded = 'true'
    } else if (row.expanded !== 'true') {
      throw Error('LAYER_ROW_NOT_EXPANDABLE')
    }
    parent = row
  }
  return parent
}

export async function dismissImportNotice(page) {
  const notice = page.getByRole('button', { name: '关闭导入提示' }).first()
  if (await notice.isVisible()) await notice.click()
}

export async function zoomTo(page, percent, timeoutMs = 25_000) {
  const menu = page.getByLabel('缩放与视图设置').first()
  await menu.click()
  const preset = page.getByRole('button', { name: `缩放到 ${percent}%`, exact: true })
  if (await preset.isVisible()) await preset.click()
  else {
    const field = page.getByRole('spinbutton', { name: '缩放比例', exact: true })
    await field.fill(String(percent))
    await field.press('Enter')
    if (await field.isVisible()) await menu.click()
  }
  await exactFrame(page, { zoom: percent / 100, timeoutMs })
}

async function observePoseReceipts(page) {
  await page.evaluate(() => {
    // A moved native pose carries the input receipt of the matching request.
    // Retain only small transforms for the active gesture, never document data.
    const inputKey = input => input?.sequence > 0 ? JSON.stringify([input.owner ?? null, input.sequence]) : null
    // The application may have brought up its worker before the first import.
    // Subscribe at the first send so previously installed onmessage handlers
    // and newly created workers are observed in exactly the same way.
    const watched = new WeakSet()
    function receive(event) {
      const trace = window.desktopReviewGesture
      const frame = event.data?.presentation
      if (trace?.releaseAt !== null || !frame || frame.coverageDeferred || frame.error) return
      const key = inputKey(frame.input)
      const pose = key && trace.requests.get(key)
      if (pose && frame.presented) trace.acceptPose(pose)
    }
    const send = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (message, ...options) {
      if (!watched.has(this)) {
        watched.add(this)
        this.addEventListener('message', receive)
      }
      const trace = window.desktopReviewGesture
      if (trace?.releaseAt === null && message?.command === 'interaction-pose') {
        const transforms = Object.values(message.transforms ?? {})
        const key = inputKey(message.input)
        if (key && transforms.length === 1 && transforms[0].length === 6 && trace.requests.size < 128)
          trace.requests.set(key, JSON.stringify(transforms[0]))
      }
      return send.call(this, message, ...options)
    }
  })
}

// Observe accepted product frames and pointer events. Selection and transforms
// are supplied exclusively by the desktop through its ordinary UI.
async function observeGestures(canvas) {
  await canvas.evaluate(element => {
    let owner = element[Object.keys(element).find(key => key.startsWith('__reactFiber$'))]
    while (owner && !owner.memoizedProps?.editor) owner = owner.return
    const editor = owner?.memoizedProps?.editor
    if (!editor) throw Error('EDITOR_OBSERVER_UNAVAILABLE')
    const outlinePosition = () => {
      const outline = element.querySelector('[data-testid=canvas-selection-outline]')
      if (!outline) return null
      const { x, y } = outline.getBoundingClientRect()
      return [x, y]
    }
    const trace = { requests: new Map(), releaseAt: undefined }
    window.desktopReviewGesture = trace
    trace.acceptPose = pose => {
      if (pose === trace.original || trace.poses.includes(pose) || trace.poses.length >= 128) return
      trace.poses.push(pose)
      trace.firstMove ??= performance.now() - trace.downAt
    }
    const selection = () => editor.state.doc.nodes[editor.state.selection[0]]
    trace.selection = () => {
      const node = selection()
      return node && { name: node.name, transform: node.transform, width: node.width, height: node.height }
    }
    const restore = () => {
      trace.release = null
      trace.undo = null
      trace.outlineUndo = null
      trace.outlineAtStart = outlinePosition()
      trace.poses = []
      trace.requests.clear()
      trace.firstMove = null
      trace.downAt = performance.now()
      trace.releaseAt = null
      trace.undoAt = null
      trace.selected = selection()?.id
      trace.original = JSON.stringify(selection()?.transform)
    }
    // A captured pointer can finish over a different surface. Match at the
    // window in capture phase, before a canvas handler can consume pointerup.
    window.addEventListener('pointerdown', event => {
      if (!event.isPrimary || !event.composedPath().includes(element)) return
      trace.pointerId = event.pointerId
      restore()
    }, true)
    window.addEventListener('pointerup', event => {
      if (trace.releaseAt !== null || trace.pointerId !== event.pointerId) return
      trace.releaseAt = performance.now()
      trace.releaseVersion = editor.state.version
    }, true)
    window.addEventListener('keydown', event => {
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.code === 'KeyZ') {
        trace.undoAt = performance.now()
        trace.undoVersion = editor.state.version
        const start = trace.undoAt
        const sample = () => {
          if (trace.undoAt !== start) return
          const elapsed = performance.now() - start
          const previous = trace.outlineAtStart
          const current = outlinePosition()
          if (previous && current && Math.hypot(previous[0] - current[0], previous[1] - current[1]) <= 1)
            trace.outlineUndo = elapsed
          else if (elapsed < 1200) requestAnimationFrame(sample)
        }
        requestAnimationFrame(sample)
      }
    }, true)
    const observe = editor.observeCanvasPresentation
    editor.observeCanvasPresentation = function (frame) {
      const now = performance.now()
      if (frame?.computeBackend === 'webgpu' && trace.selected) {
        if (trace.releaseAt === null && frame.interactionDocument) {
          const pose = JSON.stringify(frame.interactionDocument.nodes[trace.selected]?.transform)
          if (pose) trace.acceptPose(pose)
        }
        const view = this.state.view
        const exact = frame.document === this.state.doc && !frame.preview && !frame.interactionDocument
          && !this.interactionActive && frame.pageId === this.state.page && frame.epoch === this.sessionGeneration
          && frame.view.x === view.x && frame.view.y === view.y && frame.view.zoom === view.zoom
          && Number(frame.pixelRatio) === devicePixelRatio
        if (exact && trace.releaseAt !== null && this.state.version > trace.releaseVersion) trace.release ??= now - trace.releaseAt
        if (exact && trace.undoAt !== null && this.state.version > trace.undoVersion) trace.undo ??= now - trace.undoAt
      }
      return observe.call(this, frame)
    }
  })
}

const picked = page => page.evaluate(() => window.desktopReviewGesture.selection())
const timing = page => page.evaluate(() => {
  const { release, undo, outlineUndo, poses, firstMove, undoAt, releaseAt, downAt } = window.desktopReviewGesture
  if (!Number.isFinite(downAt) || !Number.isFinite(releaseAt) || releaseAt < downAt)
    throw Error('GESTURE_RELEASE_NOT_OBSERVED')
  return { release, undo, outlineUndo, poseRequests: window.desktopReviewGesture.requests.size,
    movingFrames: poses.length, firstMove, heldMs: releaseAt - downAt,
    undoDelay: undoAt === null ? null : undoAt - releaseAt }
})
const undoKey = process.platform === 'darwin' ? 'Meta+z' : 'Control+z'

async function drag({ page, expect }, canvas, options) {
  const { expected, percent, hotspot = [.42, .49], delta, reverse = false, immediate = false, quickUndo = false } = options
  const outline = canvas.getByTestId('canvas-selection-outline').first()
  const box = await outline.boundingBox()
  assert.ok(box?.width > 2 && box?.height > 2, 'SELECTION_OUTLINE_UNAVAILABLE')
  assert.deepEqual(await picked(page), expected, 'UNEXPECTED_SELECTED_LAYER')
  const x = box.x + box.width * hotspot[0]
  const y = box.y + box.height * hotspot[1]
  await page.mouse.move(x, y)
  if (!immediate) await page.waitForTimeout(40)
  await page.mouse.down()
  if (!immediate) await page.waitForTimeout(40)
  for (let i = 1; i <= 20; i++) {
    const fraction = reverse ? (i <= 5 ? -i / 15 : -1 / 3 + (i - 5) * 4 / 45) : i / 20
    await page.mouse.move(x + delta[0] * fraction, y + delta[1] * fraction)
    await page.waitForTimeout(6)
  }
  await page.mouse.up()
  const moved = await picked(page)
  assert.equal(moved?.name, expected.name, 'DRAG_MOVED_DIFFERENT_LAYER')
  assert.notDeepEqual(moved.transform, expected.transform, 'DRAG_DID_NOT_MOVE_LAYER')
  let committed
  if (quickUndo) await page.waitForTimeout(46)
  else {
    await expect.poll(async () => (await timing(page)).release, { timeout: 18_000 }).not.toBeNull()
    await page.mouse.move(2, 2)
    committed = await certifiedPixels(canvas, page, percent && percent / 100)
  }
  await page.keyboard.press(undoKey)
  assert.deepEqual(await picked(page), expected, 'UNDO_DID_NOT_RESTORE_LAYER')
  if (quickUndo) await expect.poll(async () => (await timing(page)).outlineUndo, { timeout: 1400 }).not.toBeNull()
  await expect.poll(async () => (await timing(page)).undo, { timeout: 18_000 }).not.toBeNull()
  await page.mouse.move(2, 2)
  const restored = await certifiedPixels(canvas, page, percent && percent / 100)
  return { committed, restored, sample: await timing(page) }
}

function addMetrics(out, label, samples, quickUndo = false) {
  if (!quickUndo) out.metrics[label + '-release'] = { kind: 'latency', samples: samples.map(x => x.release) }
  if (quickUndo) out.metrics[label + '-outline'] = { kind: 'latency', samples: samples.map(x => x.outlineUndo) }
  out.metrics[label + '-undo'] = { kind: 'latency', samples: samples.map(x => x.undo) }
  out.metrics[label + '-motion'] = { kind: 'frames', samples: samples.map(x => x.movingFrames) }
  // A missing pose receipt has no measurable onset. Keep the raw gesture
  // duration independent so a long hold cannot look like an accepted pose.
  out.metrics[label + '-first-motion'] = { kind: 'latency', samples: samples.map(x => x.firstMove) }
  out.metrics[label + '-held'] = { kind: 'latency', samples: samples.map(x => x.heldMs) }
  out.observations[label] = samples
}

export async function deep117(window, fixture, repeats, quickUndo = false) {
  const { page, expect } = window
  await observePoseReceipts(page)
  const { canvas, start } = await importLocal(window, fixture, '117.sketch')
  await expect(layer(page, '117')).toBeVisible({ timeout: 25_000 })
  await dismissImportNotice(page)
  await canvas.focus()
  await page.keyboard.press('Shift+1')
  await exactFrame(page)
  const openedMs = performance.now() - start
  const out = { frames: { open: await certifiedPixels(canvas, page) },
    metrics: { 'first-sharp': { kind: 'startup', samples: [openedMs] } }, observations: {} }
  window.note?.('first-sharp')
  await observeGestures(canvas)
  for (const [kind, name, ancestors, hotspot] of [
    ['vector', '椭圆 39', ['117', '组合 36', '组合 18'], [.42, .49]],
    ['text', '87,859', ['117', '组合 49'], [.52, .49]],
  ]) {
    if (quickUndo && kind === 'text') continue
    if (kind === 'text') {
      await canvas.focus()
      await page.keyboard.press('Escape')
      await expect.poll(() => picked(page)).toBeUndefined()
      await page.getByRole('button', { name: '折叠全部图层', exact: true }).first().click()
      const collapsed = await revealLayer(page, '117', { level: 1 })
      await expect(collapsed).toHaveAttribute('aria-expanded', 'false')
    }
    const parent = await expand(page, ...ancestors)
    const leaf = await revealLayer(page, name, { level: ancestors.length + 1, after: parent })
    await leaf.click()
    await expect(leaf).toHaveAttribute('aria-selected', 'true')
    await exactFrame(page)
    const expected = await picked(page)
    assert.ok(expected?.name === name && expected.width > 0 && expected.height > 0 &&
      Array.isArray(expected.transform) && expected.transform.length === 6 &&
      expected.transform.every(Number.isFinite), 'FIXTURE_LAYER_UNAVAILABLE')
    const reference = await certifiedPixels(canvas, page)
    const samples = []
    for (let i = 0; i < repeats; i++) {
      const { committed, restored, sample } = await drag(window, canvas, {
        expected, hotspot, delta: [[64, 52], [-66, 61], [90, -67]][i % 3], quickUndo,
      })
      assert.deepEqual(restored, reference, 'UNDO_PIXEL_MISMATCH')
      if (committed) out.frames[`${kind}-release-${i}`] = committed
      out.frames[`${kind}-undo-${i}`] = restored
      samples.push(sample)
    }
    addMetrics(out, kind, samples, quickUndo)
    window.note?.(`deep-${kind}`)
  }
  return out
}

export async function cold111(window, fixture, reverse) {
  const { page, app, expect } = window
  await observePoseReceipts(page)
  const file = await window.staged(fixture, '111.sketch')
  await page.locator('.local-home').getByRole('button', { name: 'Figma', exact: true }).click()
  await page.getByTestId('home-new-design').click()
  await page.locator('button[aria-label="文件菜单"],button[aria-label="更多工作区操作"],.editor-header button.brand').first().click()
  // Stub the chooser only. File indexing and material opening use desktop IPC.
  await app.evaluate(({ dialog }, source) => {
    const original = dialog.showOpenDialog
    dialog.showOpenDialog = async () => {
      dialog.showOpenDialog = original
      return { canceled: false, filePaths: [source] }
    }
  }, file)
  await page.getByRole('menuitem', { name: /^打开大型 JSON \/ Sketch/ }).click()
  const material = page.locator('.source-page-entry').filter({ has: page.getByText('111-2', { exact: true }) }).first()
  await material.dblclick({ timeout: 40_000 })
  await expect(layer(page, '111-2')).toBeVisible({ timeout: 30_000 })
  await dismissImportNotice(page)
  const parent = await expand(page, '111-2', '编组 14备份 6', '编组 13')
  const leafOptions = { nth: 1, level: 4, after: parent }
  let leaf = await revealLayer(page, '椭圆形', leafOptions)
  const canvas = page.getByTestId('canvas').first()
  await observeGestures(canvas)
  await leaf.click()
  await expect(leaf).toHaveAttribute('aria-selected', 'true')
  const expected = await picked(page)
  assert.ok(expected?.name === '椭圆形' && Math.abs(expected.width - 54.65625) < .02 && expected.height === 33 &&
    Array.isArray(expected.transform) && expected.transform.length === 6 &&
    expected.transform.every(Number.isFinite), 'FIXTURE_LAYER_UNAVAILABLE')
  await canvas.focus()
  await page.keyboard.press('Shift+2')
  await zoomTo(page, 50)
  // The zoom field can retain keyboard focus until the next layout tick.
  await canvas.focus()
  await page.keyboard.press('Escape')
  await expect.poll(() => picked(page), { message: 'COLD_SELECTION_ALREADY_WARM' }).toBeUndefined()
  const started = performance.now()
  await zoomTo(page, 200)
  const zoomMs = performance.now() - started
  const reference = await certifiedPixels(canvas, page, 2)
  window.note?.('zoom-200')
  leaf = await revealLayer(page, '椭圆形', leafOptions)
  await leaf.click()
  await expect(leaf).toHaveAttribute('aria-selected', 'true')
  const { committed, restored, sample } = await drag(window, canvas, {
    expected, percent: 200, hotspot: [.105, .6], delta: [-66, 62], reverse, immediate: true,
  })
  assert.deepEqual(restored, reference, 'UNDO_PIXEL_MISMATCH')
  const out = { frames: { before: reference, committed, restored },
    metrics: { 'zoom-200': { kind: 'view', samples: [zoomMs] } }, observations: {} }
  addMetrics(out, 'deep-ellipse', [sample])
  return out
}
