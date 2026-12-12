import assert from 'node:assert/strict'
import { ghentUIFixture, layerId } from './ghent-ui-fixture.mjs'
import { withGhentWindow } from './ghent-window.mjs'
import { export_sketch_json, import_sketch_json } from '../../design-client/src/generated/design-kernel/design_kernel.js'

async function fixture() {
  const { document } = JSON.parse(import_sketch_json(await ghentUIFixture()))
  const fill = document.nodes[layerId(3)].fills[0]
  fill.kind = 'linear'
  fill.stops = [0, 0.29, 1].map((offset, index) => ({ offset, color: ['#ff0000', '#00ff00', '#0000ff'][index] }))
  return export_sketch_json(JSON.stringify(document))
}

await withGhentWindow(async ({ page, row, press, expect }) => {
  await row(3).click()
  for (const layout of ['sketch', 'figma']) {
    if (layout === 'figma') await press('Meta+Alt+Shift+f')
    await expect(page.locator('.editor-shell')).toHaveAttribute('data-ui-mode', layout)
    const swatch = page.locator('.paint-color-row[data-gradient] button.color-swatch-trigger').first()
    const bar = page.getByTestId('popover-gradient-stops')
    const thumbs = bar.locator('.gradient-stop-thumb')
    const offsets = () => thumbs.evaluateAll(elements => elements.map(el => Math.round(parseFloat(el.style.left))))
    for (let attempt = 0; attempt < 3; attempt++) {
      await swatch.click()
      await expect(thumbs).toHaveCount(3)
      const second = thumbs.nth(1)
      await second.hover()
      await second.click({ button: 'right' })
      await second.dblclick()
      const initial = await offsets()
      assert.equal(initial[1], 29)
      const box = await bar.boundingBox()
      const at = percent => [box.x + box.width * percent / 100, box.y + box.height / 2]
      await page.mouse.click(...at(82))
      await expect(thumbs).toHaveCount(4)
      await second.hover()
      await page.mouse.down()
      await page.mouse.move(...at(60), { steps: 14 })
      await expect.poll(offsets).toEqual([0, 60, 82, 100])
      await page.mouse.up()
      await page.keyboard.press('Escape')
      await expect(bar).toHaveCount(0)
      await swatch.click()
      await expect.poll(offsets).toEqual([0, 60, 82, 100])
      await page.keyboard.press('Escape')
      await press('Meta+z')
      await swatch.click()
      await expect.poll(offsets).toEqual([0, 29, 82, 100])
      await page.keyboard.press('Escape')
      await press('Meta+z')
      await swatch.click()
      await expect.poll(offsets).toEqual(initial)
      await page.keyboard.press('Escape')
    }
  }
}, { fixture })
