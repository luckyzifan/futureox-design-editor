import assert from 'node:assert/strict'

/**
 * Explicitly switch the editor shell to the requested UI layout ('figma' | 'sketch')
 * and verify the active layout attribute so export checks never fail due to
 * drifting default layouts (#5048).
 */
export async function ensureEditorLayout(page, expect, mode) {
  assert.ok(mode === 'figma' || mode === 'sketch', `Unsupported UI mode: ${mode}`)
  const label = mode === 'sketch' ? 'Sketch' : 'Figma'
  const button = page.locator('.ui-mode-switch').getByRole('button', { name: label, exact: true })
  if (await button.isVisible().catch(() => false)) await button.click()
  await expect(page.locator(`.editor-shell[data-ui-mode="${mode}"]`)).toBeVisible({ timeout: 20000 })
}

/**
 * Select a value from NodeExportPanel's export format control.
 * Supports both the current custom MenuSelect button (`aria-haspopup="listbox"`,
 * `data-value`) and a legacy native `<select>` without failing with
 * `Element is not a <select> element` (#5048).
 */
export async function selectNodeExportFormat(page, panel, expect, value, label = '导出格式 1') {
  const control = panel.getByLabel(label, { exact: true })
  await control.waitFor({ state: 'visible', timeout: 15000 })
  const info = await control.evaluate(el => ({
    tag: el.tagName.toLowerCase(),
    hasPopup: el.getAttribute('aria-haspopup'),
    value: el.getAttribute('data-value'),
  }))
  if (info.tag === 'select') {
    await control.selectOption(value)
    return
  }
  assert.equal(
    info.hasPopup,
    'listbox',
    `Export UI control "${label}" is neither a <select> nor a listbox trigger (tag=${info.tag})`,
  )
  if (info.value !== value) {
    await control.click()
    const listbox = page.getByRole('listbox', { name: label, exact: true })
    await listbox.waitFor({ state: 'visible', timeout: 10000 })
    const option = listbox.locator(`[role="option"][data-value="${value}"]`)
    await option.waitFor({ state: 'visible', timeout: 10000 })
    await option.click()
  }
  await expect(control).toHaveAttribute('data-value', value, { timeout: 10000 })
}
