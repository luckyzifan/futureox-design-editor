// Issue #2363. Real macOS Electron window on the hardware presentation, Sketch
// layout. Sketch shows Selection colors for one container with colors inside it
// and for several layers; one plain layer goes without it.
import assert from 'node:assert/strict'
import { layerId } from './ghent-ui-fixture.mjs'
import { withGhentWindow } from './ghent-window.mjs'

const ART = layerId(2), PANEL = layerId(3), WASH = layerId(10)

await withGhentWindow(async ({ page, expect, row, canvas, press }) => {
  const inspector = page.locator('[data-workspace-host=sketch-inspector]')
  const rows = () => inspector.locator('.selection-color-row')
  const colors = () => rows().evaluateAll(nodes => nodes.map(node => node.dataset.selectionColor).sort())
  const section = () => inspector.locator('section[aria-label="选区颜色"]')
  const backend = await canvas.locator('.kernel-presentation').getAttribute('data-presentation-backend')

  // One container: the colors of the layers inside it.
  await row(2).locator('.layer-name').click()
  await expect(row(2)).toHaveAttribute('aria-selected', 'true')
  await expect(rows().locator('nth=2')).toBeAttached()
  assert.deepEqual(await colors(), ['#625aff', '#ff9e68', '#ffffff'])
  await rows().locator('nth=0').hover()
  await expect(canvas.getByTestId('sketch-color-highlight').first()).toBeAttached()

  // One plain layer edits its own fill in the style list instead.
  await row(10).locator('.layer-name').click()
  await expect(row(10)).toHaveAttribute('aria-selected', 'true')
  await expect(section()).toHaveCount(0)
  await expect(rows()).toHaveCount(0)
  await expect(inspector.locator('.paint-inline-alpha input').first()).toBeAttached()

  // Two layers with different colors.
  await row(3).locator('.layer-name').click({ modifiers: ['Meta'] })
  await expect(row(10)).toHaveAttribute('aria-selected', 'true')
  await expect(row(3)).toHaveAttribute('aria-selected', 'true')
  assert.deepEqual(await colors(), ['#625aff', '#e83b5e'])

  // Figma lists the colors of any selection, one plain layer included.
  await press('Meta+Alt+Shift+f')
  await expect(page.locator('.editor-shell')).toHaveAttribute('data-ui-mode', 'figma')
  const figmaRows = page.locator('aside.inspector .selection-color-row')
  await row(10).locator('.layer-name').click()
  await expect(row(10)).toHaveAttribute('aria-selected', 'true')
  await expect(figmaRows).toHaveCount(1)
  assert.deepEqual(await figmaRows.evaluateAll(nodes => nodes.map(node => node.dataset.selectionColor).sort()), ['#e83b5e'])

  console.log(JSON.stringify({ status: 'passed', backend, checks: [
    'one container lists the colors inside it and highlights them on hover',
    'one plain layer has no Selection colors section',
    'two layers with different colors are listed',
    'the Figma layout lists one plain layer',
  ] }))
})
