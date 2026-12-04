import { withGhentWindow } from './ghent-window.mjs'

await withGhentWindow(async ({ page, expect, row, tree, press, shot }) => {
  // Native layer rows are front to back. Compare selected layer names as a set.
  const selected = async (...names) => {
    await expect.poll(() =>
      tree.locator('[data-layer-id][aria-selected="true"]').evaluateAll(rows =>
        rows.map(row => row.getAttribute('aria-label')).sort()),
    ).toEqual(names.sort())
  }
  async function openContainers() {
    for (const n of [2, 5, 6]) {
      if (await row(n).getAttribute('aria-expanded') === 'false') await row(n).press('ArrowRight')
    }
  }
  await openContainers()
  const select = async (first, second) => {
    await row(first).click()
    await row(second).click({ modifiers: ['Meta'] })
  }

  await select(4, 7)
  await selected('Chip', 'Spot')
  await press('Tab')
  await selected('Accent', 'Panel')
  await press('Meta+a')
  await selected('Accent', 'Chip', 'Panel', 'Spot')
  await shot('cross-container-selection')
  await press('Tab')
  await selected('Accent', 'Chip')
  await press('Escape')
  await selected('Art', 'Nest')
  await press('Meta+a')
  await selected('Art', 'Stack', 'Wash')
  await press('Control+Escape')
  await selected()

  await select(9, 7)
  await selected('Spot', 'Strip')
  await press('Meta+a')
  await selected('Accent', 'Spot', 'Strip')
  await press('Tab')
  await selected('Accent')
  await press('Meta+Shift+h')
  await select(9, 7)
  await press('Meta+a')
  await selected('Spot', 'Strip')
  await press('Control+Meta+a')
  await selected('Accent', 'Spot', 'Strip')
  await shot('force-select-hidden-across-containers')
  await press('Control+Meta+a')
  await selected('Art', 'Stack', 'Wash')
  await row(3).click()
  await press('Meta+Shift+l')
  await select(4, 7)
  await press('Meta+a')
  await selected('Chip', 'Spot')
  await press('Control+Meta+a')
  await selected('Accent', 'Chip', 'Panel', 'Spot')
  await press('Control+Meta+a')
  await selected('Art', 'Stack', 'Wash')
  await press('Meta+z')
  await press('Meta+z')

  await press('Meta+Alt+Shift+f')
  await expect(page.locator('[data-ui-mode=figma]').first()).toBeVisible()
  await openContainers()
  await select(4, 7)
  await press('Control+Meta+a')
  await selected('Chip', 'Spot')
  await press('Meta+a')
  await selected('Art', 'Stack', 'Wash')
  console.log('PASS two independent container ranges, nested ranges, Tab, Escape, clear, hidden descendants and Figma selection')
})
