import assert from 'node:assert/strict'
import { exactFrame, importLocal } from './window.mjs'

export async function openingTransition(window, fixture, source = false) {
  const { page, expect } = window
  const overlay = page.getByTestId('document-opening')
  if (!source) {
    await page.locator('input[type=file][accept*=".fd"]').first().setInputFiles({
      name: 'invalid-design.fig',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from('Not a design document'),
    })
    await expect(page.locator('.local-home-error')).toBeVisible()
    await expect(overlay).toHaveCount(0)
  }
  await page.evaluate(() => {
    const result = { phases: [], replacements: 0, duplicateActivity: false }
    window.documentOpeningTrace = result
    let element
    const observe = () => {
      const current = document.querySelector('[data-testid=document-opening]')
      if (!current) return
      if (element && current !== element) result.replacements++
      element = current
      const phase = current.dataset.phase
      if (phase && result.phases.at(-1) !== phase) result.phases.push(phase)
      if (document.querySelector('.document-transition.activity-banner')) result.duplicateActivity = true
    }
    new MutationObserver(observe).observe(document.body, {
      childList: true, subtree: true, attributes: true, attributeFilter: ['data-phase'],
    })
    observe()
  })
  const { start } = await importLocal(window, fixture, source ? 'opening.sketch' : 'opening.fig')
  if (source) {
    await expect(page.locator('.source-board-navigation')).toBeVisible({ timeout: 40_000 })
    await expect(page.locator('.source-opening-surface image:visible, canvas.native-source-content:visible').first())
      .toBeVisible({ timeout: 40_000 })
  } else {
    await expect(page.getByRole('tree').locator('[data-layer-id]').first()).toBeVisible({ timeout: 25_000 })
    await exactFrame(page)
  }
  await expect(overlay).toHaveCount(0, { timeout: 30_000 })
  const trace = await page.evaluate(() => window.documentOpeningTrace)
  assert.deepEqual(trace.phases, ['reading', 'canvas', 'ready'], 'OPENING_PHASE_HANDOFF_INCOMPLETE')
  assert.equal(trace.replacements, 0, 'OPENING_OVERLAY_REMOUNTED')
  assert.equal(trace.duplicateActivity, false, 'OPENING_DISPLAYED_DUPLICATE_ACTIVITY')
  return { observations: { ...trace, elapsedMs: Math.round(performance.now() - start) } }
}
