// Exercise the actual in-app listboxes and the desktop writer. The only
// substituted UI is the file chooser, scoped to a single scratch export.
import assert from 'node:assert/strict'
import { stat } from 'node:fs/promises'
import path from 'node:path'

export async function withFormats(page, trigger, inspect) {
  await trigger.click()
  const list = page.getByRole('listbox', { name: '导出格式 1', exact: true })
  await list.waitFor({ state: 'visible' })
  try { await inspect(list) }
  finally { if (await list.isVisible()) await page.keyboard.press('Escape') }
}

export async function selectFormat(page, trigger, value) {
  if (await trigger.getAttribute('data-value') === value) return
  await withFormats(page, trigger, menu => menu.locator('[role=option][data-value="' + value + '"]').click())
  assert.equal(await trigger.getAttribute('data-value'), value)
}

async function saveTo({ app, expect, scratch }, destination, click) {
  assert.equal(path.dirname(destination), scratch.root)
  await app.evaluate(({ dialog }, filePath) => {
    const original = dialog.showSaveDialog
    dialog.showSaveDialog = async () => {
      dialog.showSaveDialog = original
      return { canceled: false, filePath }
    }
  }, destination)
  await click()
  await expect.poll(async () => (await stat(destination).catch(() => null))?.size ?? 0,
    { timeout: 30_000 }).toBeGreaterThan(0)
}

export async function savePreview(ctx, panel, name, destination) {
  const save = panel.getByRole('button', { name: '保存 ' + name + '…', exact: true })
  await saveTo(ctx, destination, () => save.click())
}

export async function exportSketch(ctx, page, destination) {
  await page.locator('button[aria-label="文件菜单"],button[aria-label="更多工作区操作"]').first().click()
  const item = page.getByRole('menuitem', { name: /导出 Sketch（兼容格式）/ })
  await saveTo(ctx, destination, () => item.click())
}
