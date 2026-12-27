// Exercise real nested moves before and after GPU takeover. Keep the drag
// held for both pixel samples so a release-only redraw cannot satisfy it.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { assertNativeZoomFrame, describeAcceptedZoomFrame, waitForNativeZoomFrame } from '../scripts/lib/high-zoom-contract.mjs'
import { childEdits } from './desktop-review/child-edits.mjs'
import { firstEditorPicture } from '../scripts/lib/windows-interaction.mjs'
import { withContinuousGpu } from '../scripts/lib/windows-gpu-continuity.mjs'
import { dismissImportNotice, expand, revealLayer } from './desktop-review/gestures.mjs'
import { certifiedPixels, exactFrame, importLocal, openBuild, samplePixels, withReviewWindow } from './desktop-review/window.mjs'

if (process.platform !== 'win32') throw Error('Windows desktop required')
const root = fileURLToPath(new URL('../../../', import.meta.url))
const source = fileURLToPath(new URL('../../../testing/fixtures/user-regression-20261109/117.sketch', import.meta.url))
const mode = process.argv.includes('--figma') ? 'Figma' : 'Sketch'
const cpuOnly = process.argv.includes('--cpu-only')
const backdrop = process.argv.includes('--backdrop')
const full = process.argv.includes('--full')
const settleSelection = process.argv.includes('--settle-selection')
assert.ok(!settleSelection || full, '--settle-selection requires --full')
const resume = process.argv.includes('--resume')
assert.ok(!resume || (!full && !cpuOnly), '--resume requires the hardware held-drag check')
assert.ok(!backdrop || (!cpuOnly && !full && mode === 'Figma'), '--backdrop requires --figma and hardware WebGPU')
assert.ok(!full || !cpuOnly, '--full requires hardware WebGPU')
const result = await withReviewWindow(await openBuild(root), {
  timeoutMs: full ? 300_000 : 180_000, cpuOnly, closeUnsavedDraft: true, offscreen: true,
}, async window => {
  if (full) {
    const { observations, sameGpuProcess } = await withContinuousGpu(window.app, () =>
      childEdits({ ...window, note() {}, settleSelection }, source, 'sketch117', mode))
    assert.equal(observations.length, 5)
    return { mode, observations, sameGpuProcess }
  }
  const { page, expect } = window
  const { canvas } = await importLocal(window, source, '117.sketch', mode)
  const first = await firstEditorPicture(page)
  await dismissImportNotice(page)
  if (backdrop) await exactFrame(page, { timeoutMs: 120_000 })
  const parent = backdrop ? await expand(page, '117') : await expand(page, '117', '组合 36', '组合 18')
  const leaf = await revealLayer(page, backdrop ? '椭圆 7' : '椭圆 39', { level: backdrop ? 2 : 4, after: parent })
  await leaf.click()
  await expect(leaf).toHaveAttribute('aria-selected', 'true')
  if (backdrop) {
    await canvas.focus()
    await page.keyboard.press('Shift+2')
    const { current } = await exactFrame(page, { timeoutMs: 60_000 })
    const frame = describeAcceptedZoomFrame(current)
    assert.equal(frame.presentationBackend, 'gpu')
  }
  const outline = canvas.getByTestId('canvas-selection-outline').first()
  const box = await outline.boundingBox()
  assert.ok(box?.width > 2 && box?.height > 2)
  const x = box.x + box.width * .42, y = box.y + box.height * .49
  const position = () => canvas.evaluate((element, checkBlur) => {
    let owner = element[Object.keys(element).find(key => key.startsWith('__reactFiber$'))]
    while (owner && !owner.memoizedProps?.editor) owner = owner.return
    const { doc, selection } = owner.memoizedProps.editor.state
    if (selection.length !== 1) throw Error('Single selection required')
    const node = doc.nodes[selection[0]]
    if (checkBlur && (!node.effects.some(fx => fx.visible && fx.kind === 'background-blur') || owner.memoizedProps.editor.state.view.zoom < 2))
      throw Error('Magnified backdrop required')
    return [node.width, node.height, ...node.transform]
  }, backdrop)
  const original = await position()
  const referenceSelector = '.kernel-surface[data-frame-visible="true"]'
  const exactCpuPixels = async () => {
    const options = { acceptStrictCpu: true, timeoutMs: 60_000 }
    const { current } = await waitForNativeZoomFrame(page, options)
    assertNativeZoomFrame(current, options)
    const frame = describeAcceptedZoomFrame(current)
    assert.equal(frame.presentationBackend, 'cpu')
    assert.equal(frame.fallbackPhase, 'none')
    return samplePixels(canvas, referenceSelector)
  }
  const drag = async cpu => {
    await page.mouse.move(x, y)
    await page.mouse.down()
    const start = performance.now()
    let previous = backdrop ? await samplePixels(canvas, '.kernel-compositor', true) : undefined
    try {
      for (const step of [1, 2]) {
        await page.mouse.move(x + step * 38, y + step * 24, { steps: 10 })
        if (cpu) {
          await page.waitForFunction(() => {
            const p = document.querySelector('.kernel-presentation[data-presentation-backend="cpu"]')
            const r = p?.querySelector('.kernel-reference')?.dataset
            return p?.dataset.previewActive === 'true' && p.dataset.presentationReady === 'false' &&
              r && r.revision === r.requestedRevision
          }, undefined, { timeout: 5000 })
        }
        const pixels = () => cpu ? samplePixels(canvas, referenceSelector)
          : samplePixels(canvas, '.kernel-compositor', true)
        if (previous) await expect.poll(async () => (await pixels()).hash, { timeout: 3000 }).not.toBe(previous.hash)
        if (backdrop || !previous) previous = await pixels()
      }
    } finally {
      await page.mouse.up()
    }
    const heldMs = Math.round(performance.now() - start)
    await expect(leaf).toHaveAttribute('aria-selected', 'true')
    const moved = await position()
    assert.deepEqual(moved.slice(0, 6), original.slice(0, 6), 'Child resized or rotated')
    assert.ok(moved[6] > original[6] && moved[7] > original[7], 'Child did not translate')
    if (cpuOnly) {
      const released = await exactCpuPixels()
      assert.notEqual(released.hash, baseline.hash, 'Released CPU frame unchanged')
      assert.deepEqual([released.width, released.height], [baseline.width, baseline.height])
    }
    await page.keyboard.press('Control+z')
    await expect.poll(position).toEqual(original)
    await page.mouse.move(2, 2)
    return heldMs
  }
  if (cpuOnly) assert.equal(first, 'cpu')
  const baseline = cpuOnly ? await exactCpuPixels() : undefined
  const cpuMs = !backdrop && first === 'cpu' ? await drag(true) : undefined
  if (cpuOnly) {
    assert.deepEqual(await exactCpuPixels(), baseline, 'CPU undo pixels differ')
    return { mode, first, cpuMs }
  }
  await exactFrame(page, { timeoutMs: 120_000 })
  const before = await certifiedPixels(canvas, page)
  if (resume) {
    // Exercise the isolated Electron window and the application's resume
    // listener. This never suspends Windows or resets a graphics driver.
    const expectedPower = await window.app.evaluate(({ BrowserWindow, powerMonitor }) => {
      const owned = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('design-app:'))
      if (!owned || !powerMonitor.listenerCount('resume')) throw Error('Missing review window or resume listener')
      owned.hide()
      owned.showInactive()
      // Simulate the last cached state differing from the real power source
      // at wake, without changing the system's power plan or hardware.
      powerMonitor.emit(powerMonitor.isOnBatteryPower() ? 'on-ac' : 'on-battery')
      powerMonitor.emit('resume')
      return powerMonitor.isOnBatteryPower() ? 'battery' : 'ac'
    })
    assert.equal(await page.evaluate(async () => (await window.coreDesktop.powerState()).state), expectedPower)
    await exactFrame(page, { timeoutMs: 60_000 })
    assert.deepEqual(await certifiedPixels(canvas, page), before, 'Restored pixels differ')
  }
  const gpuMs = await drag(false)
  assert.deepEqual(await certifiedPixels(canvas, page), before, 'Undo pixels differ')
  return { mode, first, cpuMs, gpuMs, backdrop, ...(resume && { resume: true }) }
})
console.log(full ? 'Windows child zoom, move, rotate and undo' : 'Windows nested drag, held sampling and undo', JSON.stringify(result))
