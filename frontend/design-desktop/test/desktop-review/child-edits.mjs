import { describeAcceptedZoomFrame } from '../../scripts/lib/high-zoom-contract.mjs'
import assert from 'node:assert/strict'
import { dismissImportNotice, expand, revealLayer } from './gestures.mjs'
import { certifiedPixels, exactFrame, importLocal } from './window.mjs'

const undo = process.platform === 'darwin' ? 'Meta+z' : 'Control+z'
const targets = {
  turnover: [
    { path: ['117', 'Turnover:144,400.00'], verifySteps: true, leaf: true },
  ],
  printIcon: [
    { path: ['15_ToDo_Add_Task', 'Background', 'Products', 'Print', 'Print icon'], verifySteps: true },
  ],
  sketch117: [
    { path: ['117', '组合 36', '组合 18', '椭圆 39'], verifyPixels: process.platform === 'win32' },
    { path: ['117', '椭圆 7'], effect: 'background-blur', verifyPixels: process.platform === 'win32' },
    { path: ['117', 'Image'], effect: 'gaussian-blur', image: true },
    { path: ['117', '矩形 5'], effect: 'background-blur' },
    { path: ['117', '组合 49', '87,859'] },
  ],
  fig: [
    { path: ['21_404_Error', '404 error', 'Back to Home button', 'Button background'] },
    { path: ['21_404_Error', '404 error', 'Whooops, that page i'] },
    { path: ['21_404_Error', 'Background', 'Vector 01', 'Dots'] },
    { path: ['05_E-Commerce_Invoice', 'Header', 'Profile', 'Add image here', 'Mask group', '1'] },
  ],
  glass: [
    { path: ['Frame 1', 'Parent w Outer Border', 'Inner Border to mimic distorsion', 'Content Layer'],
      effect: 'background-blur', absolute: true },
  ],
}

// Like the gesture observer, read the actual editor without dispatching to it.
// Keep document identity, effect parameters and the original pose inside the page.
async function observe(canvas, target, id) {
  return canvas.evaluateHandle((element, { id, effect, image }) => {
    let fiber = element[Object.keys(element).find(key => key.startsWith('__reactFiber$'))]
    while (fiber && !fiber.memoizedProps?.editor) fiber = fiber.return
    const editor = fiber?.memoizedProps.editor
    const original = editor?.state.doc.nodes[id]
    if (!original || (effect && !original.effects.some(e => e.visible && e.kind === effect)) ||
      (image && !original.fills.some(f => f.visible && f.kind === 'image'))) throw Error('CHILD_FIXTURE_MISMATCH')
    const effects = JSON.stringify(original.effects)
    const parent = editor.parentMap(editor.state.doc).get(id)
    const pose = node => JSON.stringify([node.width, node.height, ...node.transform])
    const initial = pose(original)
    const poses = [initial]
    return (save = false) => {
      const { doc, selection, version } = editor.state
      const node = doc.nodes[id]
      if (selection.length !== 1 || selection[0] !== id || !node ||
        editor.parentMap(doc).get(id) !== parent) throw Error('CHILD_TARGET_CHANGED')
      if (JSON.stringify(node.effects) !== effects) throw Error('CHILD_EFFECT_CHANGED')
      if (save) poses.push(pose(node))
      return { version, active: editor.interactionActive, matrix: node.transform, width: node.width, height: node.height,
        restored: poses.lastIndexOf(pose(node)), zoom: editor.state.view.zoom }
    }
  }, { id, effect: target.effect, image: target.image })
}

async function gesturePoints(canvas, action) {
  return canvas.evaluate((element, action) => {
    const outline = element.querySelector('[data-testid=canvas-selection-outline]')?.getBoundingClientRect()
    if (!outline?.width || !outline.height) throw Error('CHILD_OUTLINE_UNAVAILABLE')
    const x = outline.x + outline.width / 2, y = outline.y + outline.height / 2
    const rect = element.getBoundingClientRect()
    const inside = ([u, v]) => u > rect.left && v > rect.top && u < rect.right && v < rect.bottom
    if (action === 'resize') {
      for (const handle of element.querySelectorAll('[data-testid^="resize-"]')) {
        const r = handle.getBoundingClientRect()
        const from = [r.x + r.width / 2, r.y + r.height / 2]
        if (!inside(from) || document.elementFromPoint(...from) !== handle) continue
        const to = [from[0] + (x - from[0]) * .15, from[1] + (y - from[1]) * .15]
        if (inside(to) && Math.hypot(to[0] - from[0], to[1] - from[1]) > 10) return { from, to }
      }
      throw Error('CHILD_RESIZE_HANDLE_UNAVAILABLE')
    }
    if (action === 'move') {
      const from = [x, y], to = [x + 36, y + 22]
      if (!inside(from) || !inside(to)) throw Error('CHILD_DRAG_OFFSCREEN')
      return { from, to }
    }
    // At high zoom the polygon is already projected. Its outer corner and
    // inner notch straddle a point inside the L-shaped rotation hit region.
    for (const handle of element.querySelectorAll('[data-testid^="rotate-corner-"]')) {
      const [outer, , , notch] = handle.points
      const p = new DOMPoint((outer.x + notch.x) / 2, (outer.y + notch.y) / 2).matrixTransform(handle.getScreenCTM())
      if (document.elementFromPoint(p.x, p.y) !== handle) continue
      for (const angle of [.22, -.22]) {
        const dx = p.x - x, dy = p.y - y
        const to = [x + dx * Math.cos(angle) - dy * Math.sin(angle), y + dx * Math.sin(angle) + dy * Math.cos(angle)]
        if (inside(to)) return { from: [p.x, p.y], to }
      }
    }
    throw Error('CHILD_ROTATION_HANDLE_UNAVAILABLE')
  }, action)
}

async function exercise({ page, expect, note }, canvas, target) {
  const parent = await expand(page, ...target.path.slice(0, -1))
  const row = await revealLayer(page, target.path.at(-1), { after: parent, level: target.path.length })
  await row.click()
  await expect(row).toHaveAttribute('aria-selected', 'true')
  const id = await row.getAttribute('data-layer-id')
  if (target.absolute) {
    // The glass layer is the only in-flow item. Switch it to free positioning
    // through the inspector before asking for a translation inside its parent.
    const checkbox = page.getByRole('checkbox', { name: '忽略自动布局' })
    await expect(checkbox).not.toBeChecked()
    await checkbox.check()
    await expect(checkbox).toBeChecked()
  }
  await canvas.focus()
  await page.keyboard.press('Shift+2')
  await exactFrame(page, { timeoutMs: 60_000 })
  const observer = await observe(canvas, target, id)
  const read = () => observer.evaluate(snapshot => snapshot())
  const original = await read()
  const before = await certifiedPixels(canvas, page, original.zoom)
  let revision
  const nextFrame = async () => {
    const { current } = await exactFrame(page, { zoom: original.zoom, afterRevision: revision, timeoutMs: 60_000 })
    revision = describeAcceptedZoomFrame(current).revision
    assert.ok(Number.isFinite(revision), 'CHILD_REVISION_MISSING')
  }
  await nextFrame()
  const releaseMs = []
  // Windows --full separates observing the edit from waiting for exact GPU
  // pixels. Preserve the original end-to-end clock and all undo checks.
  const phases = process.platform === 'win32' && process.argv.includes('--full') ? [] : undefined
  const completed = [before]
  try {
    const actions = ['move', 'rotate', 'move']
    if (target.withResize) actions.push('resize')
    for (const action of actions) {
      note(action)
      const prior = await read()
      const { from, to } = await gesturePoints(canvas, action)
      await page.mouse.move(...from)
      await page.mouse.down()
      try {
        await page.mouse.move(...to, { steps: 12 })
        assert.ok((await read()).active, 'CHILD_GESTURE_NOT_STARTED')
      } finally {
        await page.mouse.up()
      }
      const start = performance.now()
      await expect.poll(async () => {
        const state = await read()
        return !state.active && state.version > prior.version
      }, { timeout: 8000 }).toBe(true)
      const committed = phases && performance.now()
      await nextFrame()
      const ready = performance.now()
      releaseMs.push(Math.round(ready - start))
      if (phases) phases.push({ commitMs: Math.round(committed - start), frameMs: Math.round(ready - committed) })
      const after = await observer.evaluate(snapshot => snapshot(true))
      if (target.verifySteps || target.verifyPixels) {
        await expect(canvas.getByTestId('canvas-selection-outline').first()).toBeVisible()
        const frame = await certifiedPixels(canvas, page, original.zoom)
        assert.notEqual(frame.hash, completed.at(-1).hash, 'CHILD_RENDER_ONE_STEP_BEHIND')
        completed.push(frame)
      }
      assert.ok(after.matrix.every(Number.isFinite), 'CHILD_INVALID_TRANSFORM')
      const changed = offset => Math.abs(after.matrix[offset] - prior.matrix[offset]) > 1e-5
      if (action === 'resize') {
        assert.ok(after.width > 0 && after.height > 0 && (after.width !== prior.width || after.height !== prior.height),
          'CHILD_RESIZE_MISSING')
      } else if (action === 'rotate') assert.ok([0, 1, 2, 3].some(changed), 'CHILD_ROTATION_MISSING')
      else assert.ok((changed(4) || changed(5)) && ![0, 1, 2, 3].some(changed), 'CHILD_TRANSLATION_MISSING')
    }
    const moved = await certifiedPixels(canvas, page, original.zoom)
    assert.notEqual(moved.hash, before.hash, 'CHILD_CONTENT_UNCHANGED')
    const history = async (index, redo = false) => {
      note(redo ? 'redo' : 'undo')
      await canvas.focus()
      await page.keyboard.press(redo ? (process.platform === 'darwin' ? 'Meta+Shift+z' : 'Control+Shift+z') : undo)
      await expect.poll(async () => (await read()).restored).toBe(index)
      await nextFrame()
      if (target.verifySteps || target.verifyPixels) {
        assert.deepEqual(await certifiedPixels(canvas, page, original.zoom), completed[index], 'CHILD_UNDO_INTERMEDIATE_PIXELS_DIFFER')
      }
    }
    for (let i = actions.length - 1; i >= 0; i--) await history(i)
    if (target.withResize) {
      for (let i = 1; i <= actions.length; i++) await history(i, true)
      for (let i = actions.length - 1; i >= 0; i--) await history(i)
    }
    const restored = await certifiedPixels(canvas, page, original.zoom)
    assert.deepEqual(restored, before, 'CHILD_UNDO_PIXELS_DIFFER')
    if (target.verifySteps) {
      note('paste')
      const check = duplicate => verifyClipboardEdit(page, expect, canvas, original.zoom, before, nextFrame, target, duplicate)
      const pasteMs = await check(false)
      if (!target.leaf) return { releaseMs, zoom: original.zoom, pasteMs }
      note('duplicate')
      const duplicateMs = await check(true)
      return { releaseMs, zoom: original.zoom, pasteMs, duplicateMs }
    }
    return { releaseMs, zoom: original.zoom, ...(phases && { phases }) }
  } finally {
    await observer.dispose()
  }
}

// Check the source geometry, sibling placement and hierarchy without
// exporting identifiers or clipboard data from the renderer.
async function verifyClipboardEdit(page, expect, canvas, zoom, before, nextFrame, target, duplicate) {
  const childCount = target.leaf ? 0 : 3
  const snapshot = await canvas.evaluateHandle((element, leaf) => {
    let fiber = element[Object.keys(element).find(key => key.startsWith('__reactFiber$'))]
    while (fiber && !fiber.memoizedProps?.editor) fiber = fiber.return
    const editor = fiber.memoizedProps.editor
    const original = editor.state.selection[0]
    const parent = editor.parentMap(editor.state.doc).get(original)
    const first = editor.state.doc.nodes[original]
    if (leaf ? first.kind !== 'text' || first.children.length !== 0 :
      first.width !== 16 || first.height !== 16 || first.children.length !== 3) throw Error('CLIPBOARD_SOURCE_MISMATCH')
    return () => {
      const { doc, selection } = editor.state
      const id = selection[0]
      const node = doc.nodes[id]
      return {
        count: Object.keys(doc.nodes).length,
        distinct: selection.length === 1 && id !== original,
        sameParent: editor.parentMap(doc).get(id) === parent,
        childCount: node?.children.length,
      }
    }
  }, !!target.leaf)
  try {
    const inspect = () => snapshot.evaluate(read => read())
    const initial = await inspect()
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
    await canvas.focus()
    if (!duplicate) await page.keyboard.press(mod + '+c')
    const started = performance.now()
    await page.keyboard.press(mod + (duplicate ? '+d' : '+v'))
    await expect.poll(async () => (await inspect()).count, { timeout: 60_000 }).toBeGreaterThan(initial.count)
    await nextFrame()
    const pasteMs = Math.round(performance.now() - started)
    assert.deepEqual(await inspect(), {
      count: initial.count + childCount + 1, distinct: true, sameParent: true, childCount,
    }, 'UNEXPECTED_PASTE_HIERARCHY')
    assert.notEqual((await certifiedPixels(canvas, page, zoom)).hash, before.hash, 'CLIPBOARD_EDIT_NOT_PAINTED')
    await canvas.focus()
    await page.keyboard.press(undo)
    await expect.poll(async () => (await inspect()).count).toBe(initial.count)
    await nextFrame()
    assert.deepEqual(await certifiedPixels(canvas, page, zoom), before, 'CLIPBOARD_EDIT_UNDO_PIXELS_DIFFER')
    return pasteMs
  } finally {
    await snapshot.dispose()
  }
}

export async function childEdits(window, fixture, kind, mode, { resizeIndex } = {}) {
  const { page } = window
  const { canvas } = await importLocal(window, fixture, kind === 'sketch117' || kind === 'turnover' ? '117.sketch' : 'review.fig', mode)
  await page.locator('.layer-list [data-layer-id]').first().waitFor({ timeout: 60_000 })
  await dismissImportNotice(page)
  await canvas.focus()
  await page.keyboard.press('Shift+1')
  await exactFrame(page, { timeoutMs: 60_000 })
  const observations = []
  if (resizeIndex !== undefined) {
    const target = targets[kind][resizeIndex]
    return { observations: [await exercise(window, canvas, { ...target, withResize: true, verifyPixels: true })] }
  }
  let previousBoard
  for (const target of targets[kind]) {
    // Sketch initially lists only layers related to the selection. Use
    // the same focus toggle as the user before traversing another board.
    if (mode === 'Sketch' && previousBoard && previousBoard !== target.path[0]) {
      const related = page.locator('button.sketch-focus-list')
      if (await related.getAttribute('aria-pressed') === 'true') await related.click()
      await window.expect(related).toHaveAttribute('aria-pressed', 'false')
    }
    previousBoard = target.path[0]
    // Retain every intermediate pose on Mac, not just the terminal undo.
    const checks = process.platform === 'darwin' ? { ...target, verifyPixels: true } : target
    observations.push(await exercise(window, canvas, checks))
  }
  return { observations }
}
