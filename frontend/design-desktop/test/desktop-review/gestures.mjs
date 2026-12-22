import assert from 'node:assert/strict'
import { certifiedPixels, exactFrame, importLocal } from './window.mjs'

export const layer = (page, name) => page.locator('[data-layer-id]').filter({
  has: page.getByText(name, { exact: true }),
}).first()

async function settleTreeScroll(tree) {
  await tree.evaluate(() => new Promise(resolve => {
    const frame = typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame
      : (cb => setTimeout(cb, 0))
    frame(() => frame(resolve))
  }))
}

async function readMountedTreeRows(tree) {
  return tree.evaluate(element => {
    const treeRect = element.getBoundingClientRect()
    const rows = []
    for (const row of element.querySelectorAll('[role="treeitem"][data-layer-id]')) {
      const id = row.getAttribute('data-layer-id')
      if (!id) continue
      const label = row.getAttribute('aria-label') ?? row.querySelector('.layer-name')?.textContent?.trim() ?? ''
      const level = Number(row.getAttribute('aria-level') ?? '0')
      const expanded = row.getAttribute('aria-expanded')
      const transform = row.style.transform || getComputedStyle(row).transform || ''
      const match3d = /translate3d\(\s*[^,]+,\s*([+-]?\d+(?:\.\d+)?)px/.exec(transform)
      const match2d = /translateY\(\s*([+-]?\d+(?:\.\d+)?)px/.exec(transform)
      const y = match3d
        ? Number(match3d[1])
        : match2d
          ? Number(match2d[1])
          : row.getBoundingClientRect().top - treeRect.top + element.scrollTop
      rows.push({ id, label, level, expanded, y })
    }
    rows.sort((a, b) => a.y - b.y)
    return {
      scrollTop: element.scrollTop,
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
      rows,
    }
  })
}

/** Scroll the real virtualized layer tree until a row matching `name` at
 * `expectedLevel` inside the active branch (`afterTop`) mounts in DOM (#5165).
 * Enforces strict subtree boundaries so namesake layers in other branches never match. */
export async function scrollToLayerInTree(page, name, options = {}) {
  const { level = null, afterTop = -1, nth = 0, timeoutMs = 25_000 } = options
  const tree = page.getByRole('tree').first()
  await tree.waitFor({ state: 'visible', timeout: timeoutMs })
  const deadline = Date.now() + timeoutMs
  let lastError = null

  while (Date.now() < deadline) {
    const startScroll = afterTop >= 0 ? Math.max(0, Math.floor(afterTop)) : 0
    await tree.evaluate((element, top) => {
      element.scrollTop = top
      element.dispatchEvent(new Event('scroll'))
    }, startScroll)
    await settleTreeScroll(tree)

    const matchedIds = new Set()
    let leftSubtree = false

    while (Date.now() < deadline) {
      const snapshot = await readMountedTreeRows(tree)
      for (const row of snapshot.rows) {
        if (afterTop >= 0 && row.y <= afterTop + 0.5) continue
        if (afterTop >= 0 && level !== null && row.level > 0 && row.level < level) {
          leftSubtree = true
          break
        }
        const levelMatches = level === null || row.level === level
        if (levelMatches && row.label === name && !matchedIds.has(row.id)) {
          matchedIds.add(row.id)
          if (matchedIds.size - 1 === nth) {
            await tree.evaluate((element, targetY) => {
              const view = element.clientHeight || 300
              const next = Math.max(0, Math.min(Math.max(0, element.scrollHeight - view), targetY - Math.floor(view / 3)))
              element.scrollTop = next
              element.dispatchEvent(new Event('scroll'))
            }, row.y)
            await settleTreeScroll(tree)
            const locator = page.locator(`[data-layer-id="${row.id.replace(/["\\]/g, '\\$&')}"]`).first()
            await locator.waitFor({ state: 'visible', timeout: Math.max(1000, deadline - Date.now()) })
            return { ...row, locator }
          }
        }
      }
      if (leftSubtree) break

      const maxScroll = Math.max(0, snapshot.scrollHeight - snapshot.clientHeight)
      if (snapshot.scrollTop >= maxScroll - 1) break
      const step = Math.max(80, Math.floor((snapshot.clientHeight || 240) * 0.65))
      const nextScroll = Math.min(maxScroll, snapshot.scrollTop + step)
      if (nextScroll <= snapshot.scrollTop) break
      await tree.evaluate((element, top) => {
        element.scrollTop = top
        element.dispatchEvent(new Event('scroll'))
      }, nextScroll)
      await settleTreeScroll(tree)
    }

    lastError = `LAYER_TREE_ROW_NOT_FOUND:${name}:level=${level ?? 'any'}:nth=${nth}`
    await page.waitForTimeout(50)
  }

  throw new Error(lastError ?? `LAYER_TREE_ROW_NOT_FOUND:${name}`)
}

export async function expand(page, ...ancestors) {
  let branch = null
  for (let index = 0; index < ancestors.length; index++) {
    const name = ancestors[index]
    const expectedLevel = branch ? branch.level + 1 : 1
    const found = await scrollToLayerInTree(page, name, {
      level: expectedLevel,
      afterTop: branch ? branch.y : -1,
    })
    if (await found.locator.getAttribute('aria-expanded') === 'false') {
      await found.locator.locator('.disclosure').click()
      await found.locator.waitFor({ state: 'visible' })
      const deadline = Date.now() + 10_000
      while (Date.now() < deadline && await found.locator.getAttribute('aria-expanded') !== 'true') {
        await page.waitForTimeout(16)
      }
      assert.equal(await found.locator.getAttribute('aria-expanded'), 'true', `LAYER_EXPAND_FAILED:${name}`)
    }
    branch = { id: found.id, level: found.level, y: found.y }
  }
  return branch
}

export async function findLayer(page, name, branch = null, nth = 0, timeoutMs = 25_000) {
  const found = await scrollToLayerInTree(page, name, {
    level: branch ? branch.level + 1 : null,
    afterTop: branch ? branch.y : -1,
    nth,
    timeoutMs,
  })
  return found.locator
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
    const descriptor = Object.getOwnPropertyDescriptor(Worker.prototype, 'onmessage')
    if (!descriptor?.set || !descriptor.configurable) throw Error('NATIVE_POSE_OBSERVER_UNAVAILABLE')
    Object.defineProperty(Worker.prototype, 'onmessage', {
      ...descriptor,
      set(handler) {
        descriptor.set.call(this, typeof handler === 'function' ? function (event) {
          const trace = window.desktopReviewGesture
          const key = inputKey(event.data?.presentation?.input)
          const pose = key && trace?.requests.get(key)
          if (pose && trace.releaseAt === null) trace.acceptPose(pose)
          return handler.call(this, event)
        } : handler)
      },
    })
    const send = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (message, ...options) {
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
    element.addEventListener('pointerdown', restore, true)
    element.addEventListener('pointerup', () => {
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
  return { release, undo, outlineUndo, movingFrames: poses.length, firstMove, heldMs: releaseAt - downAt,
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
  out.metrics[label + '-first-motion'] = { kind: 'latency', samples: samples.map(x => x.firstMove ?? x.heldMs) }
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
      await expect(layer(page, '117')).toHaveAttribute('aria-expanded', 'false')
    }
    const branch = await expand(page, ...ancestors)
    const leaf = await findLayer(page, name, branch)
    await leaf.click()
    await expect(leaf).toHaveAttribute('aria-selected', 'true')
    await exactFrame(page)
    const expected = await picked(page)
    assert.equal(expected?.name, name, 'FIXTURE_LAYER_UNAVAILABLE')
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
  await page.getByRole('button', { name: /^打开大型 JSON \/ Sketch/ }).click()
  const material = page.locator('.source-page-entry').filter({ has: page.getByText('111-2', { exact: true }) }).first()
  await material.dblclick({ timeout: 40_000 })
  await expect(layer(page, '111-2')).toBeVisible({ timeout: 30_000 })
  await dismissImportNotice(page)
  const branch = await expand(page, '111-2', '编组 14备份 6', '编组 13')
  const leaf = await findLayer(page, '椭圆形', branch, 1)
  const canvas = page.getByTestId('canvas').first()
  await observeGestures(canvas)
  await leaf.click()
  const expected = await picked(page)
  assert.ok(expected?.name === '椭圆形' && Math.abs(expected.width - 54.65625) < .02 && expected.height === 33, 'FIXTURE_LAYER_UNAVAILABLE')
  await canvas.focus()
  await page.keyboard.press('Shift+2')
  await zoomTo(page, 50)
  await page.keyboard.press('Escape')
  assert.equal(await picked(page), undefined, 'COLD_SELECTION_ALREADY_WARM')
  const started = performance.now()
  await zoomTo(page, 200)
  const zoomMs = performance.now() - started
  const reference = await certifiedPixels(canvas, page, 2)
  window.note?.('zoom-200')
  await leaf.click()
  const { committed, restored, sample } = await drag(window, canvas, {
    expected, percent: 200, hotspot: [.105, .6], delta: [-66, 62], reverse, immediate: true,
  })
  assert.deepEqual(restored, reference, 'UNDO_PIXEL_MISMATCH')
  const out = { frames: { before: reference, committed, restored },
    metrics: { 'zoom-200': { kind: 'view', samples: [zoomMs] } }, observations: {} }
  addMetrics(out, 'deep-ellipse', [sample])
  return out
}
