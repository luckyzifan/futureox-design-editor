// Exercise the production renderer and keyboard path against the synthetic
// 280 × 260 Art frame. Read values through the visible inspector only.
import { withGhentWindow } from './ghent-window.mjs'

await withGhentWindow(async ({ inspector, expect, press, row, sel }) => {
  const field = label => inspector.getByRole('spinbutton', { name: label, exact: true })
  const set = async (label, text) => {
    await field(label).fill(text)
    await field(label).press('Enter')
  }
  const size = async (width, height) => {
    await expect(field('W')).toHaveAttribute('aria-valuenow', String(width))
    await expect(field('H')).toHaveAttribute('aria-valuenow', String(height))
  }
  await row(3).click()
  await sel(3)
  await size(208, 190)
  await set('W', '50%')
  await set('H', '50%')
  await set('W', '50%')
  await size(140, 130)
  await press('Meta+z')
  await size(140, 190)
  await press('Meta+Shift+z')
  await size(140, 130)
  await press('Meta+z')
  await press('Meta+z')
  await size(208, 190)

  await row(2).click()
  await press('Meta+Alt+ArrowDown')
  await size(280, 261)
  await press('Meta+Alt+Shift+ArrowUp')
  await size(280, 251)
  await press('Meta+z')
  await size(280, 261)
  await press('Meta+z')
  await size(280, 260)
  await row(3).click()
  await size(208, 190)

  await row(4).click()
  await press('Meta+Shift+l')
  await row(3).click({ modifiers: ['Meta'] })
  await sel(3)
  await sel(4)
  await press('Meta+Shift+ArrowRight')
  // Mixed locked edits are refused atomically on the current main.
  await row(3).click()
  await size(208, 190)
  await row(4).click()
  await size(110, 65)
  await row(3).click()
  await press('Meta+Shift+ArrowRight')
  await size(218, 190)
  await press('Meta+z')
  await size(208, 190)
})
