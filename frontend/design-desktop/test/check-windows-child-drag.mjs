// Exercise real nested moves before and after GPU takeover. Keep the drag
// held for both pixel samples so a release-only redraw cannot satisfy it.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { firstEditorPicture } from '../scripts/lib/windows-interaction.mjs'
import { dismissImportNotice, expand, revealLayer } from './desktop-review/gestures.mjs'
import { certifiedPixels, exactFrame, importLocal, openBuild, samplePixels, withReviewWindow } from './desktop-review/window.mjs'

if (process.platform !== 'win32') throw Error('Windows desktop required')
const root = fileURLToPath(new URL('../../../', import.meta.url))
const source = fileURLToPath(new URL('../../../testing/fixtures/user-regression-20261109/117.sketch', import.meta.url))
const mode = process.argv.includes('--figma') ? 'Figma' : 'Sketch'
const result = await withReviewWindow(await openBuild(root), {
  timeoutMs: 180_000, closeUnsavedDraft: true, offscreen: true,
}, async window => {
  const { page, expect } = window
  const { canvas } = await importLocal(window, source, '117.sketch', mode)
  const first = await firstEditorPicture(page)
  await dismissImportNotice(page)
  const parent = await expand(page, '117', '组合 36', '组合 18')
  const leaf = await revealLayer(page, '椭圆 39', { level: 4, after: parent })
  await leaf.click()
  await expect(leaf).toHaveAttribute('aria-selected', 'true')
  const outline = canvas.getByTestId('canvas-selection-outline').first()
  const box = await outline.boundingBox()
  assert.ok(box?.width > 2 && box?.height > 2)
  const x = box.x + box.width * .42, y = box.y + box.height * .49
  const position = () => canvas.evaluate(element => {
    let owner = element[Object.keys(element).find(key => key.startsWith('__reactFiber$'))]
    while (owner && !owner.memoizedProps?.editor) owner = owner.return
    const { doc, selection } = owner.memoizedProps.editor.state
    if (selection.length !== 1) throw Error('Single selection required')
    const node = doc.nodes[selection[0]]
    return [node.width, node.height, ...node.transform]
  })
  const original = await position()
  const drag = async cpu => {
    await page.mouse.move(x, y)
    await page.mouse.down()
    const start = performance.now()
    let previous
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
        const pixels = () => cpu ? samplePixels(canvas, '.kernel-surface[data-frame-visible="true"]')
          : samplePixels(canvas, '.kernel-compositor', true)
        if (previous) await expect.poll(async () => (await pixels()).hash, { timeout: 3000 }).not.toBe(previous.hash)
        else previous = await pixels()
      }
    } finally {
      await page.mouse.up()
    }
    const heldMs = Math.round(performance.now() - start)
    await expect(leaf).toHaveAttribute('aria-selected', 'true')
    const moved = await position()
    assert.deepEqual(moved.slice(0, 6), original.slice(0, 6), 'Child resized or rotated')
    assert.ok(moved[6] > original[6] && moved[7] > original[7], 'Child did not translate')
    await page.keyboard.press('Control+z')
    await expect.poll(position).toEqual(original)
    await page.mouse.move(2, 2)
    return heldMs
  }
  const cpuMs = first === 'cpu' ? await drag(true) : undefined
  await exactFrame(page, { timeoutMs: 120_000 })
  const before = await certifiedPixels(canvas, page)
  const gpuMs = await drag(false)
  assert.deepEqual(await certifiedPixels(canvas, page), before, 'Undo pixels differ')
  return { mode, first, cpuMs, gpuMs }
})
console.log('Windows nested drag, held sampling and undo', result)
