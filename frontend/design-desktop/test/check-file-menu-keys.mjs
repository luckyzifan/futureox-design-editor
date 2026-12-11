import assert from 'node:assert/strict'
import { withGhentWindow } from './ghent-window.mjs'

await withGhentWindow(async ({ page, canvas, expect, row, press }) => {
  const trigger = page.locator('.editor-header .brand[aria-expanded]').first()
  const menu = page.locator('.file-menu')
  const selected = () => page.locator('.layer-row[aria-selected="true"]').count()
  const focusedInside = () => menu.evaluate(element => element.contains(document.activeElement))
  for (const layout of ['sketch', 'figma']) {
    if (layout === 'figma') await press('Meta+Alt+Shift+f')
    await expect(page.locator('.editor-shell')).toHaveAttribute('data-ui-mode', layout)
    const pages = page.locator('.pages-current')
    if (await pages.getAttribute('aria-expanded') === 'false') await pages.click()
    const pageButton = page.locator('.page-row button.page').first()
    const oldName = await pageButton.locator('.page-name').innerText()
    await pageButton.dblclick()
    const nameEntry = page.getByRole('dialog', { name: '重命名页面' }).getByRole('textbox')
    await expect(nameEntry).toHaveValue(oldName)
    assert.equal(await nameEntry.evaluate(input => input.selectionEnd - input.selectionStart), oldName.length)
    await nameEntry.press('Escape')
    await expect(nameEntry).toHaveCount(0)
    await pageButton.click({ button: 'right' })
    await page.getByRole('menuitem', { name: '重命名页面' }).click()
    await nameEntry.fill('Menu test')
    await nameEntry.press('Enter')
    await expect(pageButton.locator('.page-name')).toHaveText('Menu test')
    await press('Meta+z')
    await expect(pageButton.locator('.page-name')).toHaveText(oldName)
    if (!await row(3).isVisible()) await row(2).locator('button.disclosure').click()
    for (const ids of [[], [2], [3], [3, 4]]) {
      await press('Escape')
      await press('Escape')
      for (const [i, id] of ids.entries()) await row(id).click({ modifiers: i ? ['Meta'] : [] })
      await expect.poll(selected).toBe(ids.length)
      const tree = await page.getByRole('tree').innerText()
      await trigger.click()
      await expect(menu).toBeVisible()
      await expect.poll(focusedInside).toBe(true)
      for (const key of ['Backspace', 'ArrowRight', 'r', 'Tab', 'Shift+Tab']) {
        await page.keyboard.press(key)
        assert.ok(await focusedInside())
      }
      await page.keyboard.press('Escape')
      await expect(menu).toHaveCount(0)
      await expect(trigger).toBeFocused()
      assert.equal(await selected(), ids.length)
      for (const id of ids) await expect(row(id)).toHaveAttribute('aria-selected', 'true')
      assert.equal(await page.getByRole('tree').innerText(), tree)
      await canvas.focus()
    }
  }
})
