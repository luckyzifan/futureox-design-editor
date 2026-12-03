import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { withGhentWindow } from './ghent-window.mjs'

const source = new URL(
  '../../../testing/fixtures/sketch-official/file-format-series/color-library.sketch',
  import.meta.url,
)

await withGhentWindow(async ({ page, app, expect, client, inspector, press, row, camera, scratch, shot }) => {
  function button(label, root = page) {
    return root.getByRole('button', { name: label, exact: true })
  }
  const assets = page.locator('.sketch-components-view')
  const cards = assets.locator('.asset-select')
  const field = assets.getByLabel('HEX', { exact: true })
  const file = name => path.join(scratch.root, name + '.sketch')
  const tools = page.locator('.design-tools')
  const { unzipSync } = client('fflate')
  const json = (data, key) => JSON.parse(Buffer.from(data[key]))
  const bytes = await readFile(source)
  const doc = json(unzipSync(bytes), 'document.json'),
    original = doc.sharedSwatches.objects[0]
  const capture = name =>
    app.evaluate(({ BrowserWindow }, dest) => {
      BrowserWindow.getAllWindows()[0].webContents.session.once('will-download', (_, item) =>
        item.setSavePath(dest),
      )
    }, file(name))
  async function downloaded(name) {
    await expect
      .poll(
        async () => {
          try {
            return !!unzipSync(await readFile(file(name)))['document.json']
          } catch {
            return false
          }
        },
        { timeout: 30000 },
      )
      .toBe(true)
    execFileSync(process.env.SKETCHTOOL, ['migrate', file(name), '--output=' + file(name + 'Native')], {
      timeout: 60000,
    })
    const entries = unzipSync(await readFile(file(name + 'Native')))
    const document = json(entries, 'document.json')
    return { document, pages: document.pages.map(p => json(entries, p._ref + '.json')) }
  }
  async function showColors() {
    await press('Control+2')
    await page.keyboard.press('Meta+4')
    await cards.first().click()
  }
  await writeFile(file('Sand'), bytes)
  await button('工具').click()
  await page.getByRole('menuitem', { name: '变量 · 组件库', exact: true }).click()
  await button('组件库', tools).click()
  await tools.locator('input[type=file][accept*=".fdlib"]').setInputFiles(file('Sand'))
  await expect(button('编辑组件库', tools)).toBeEnabled()
  await tools.locator('.dialog-close-btn').click()
  await row(10).click()
  await showColors()
  await button('应用 ' + original.name).click()
  await expect(inspector.locator('.linked-color').first()).toContainText(original.name)
  await showColors()
  await expect(field).toBeDisabled()
  await button('在组件库中编辑').click()
  await expect(field).toBeEnabled({ timeout: 30000 })
  await expect(field).toHaveValue('604A1E')
  await field.fill('CA8700')
  await field.press('Enter')
  await expect(field).toHaveValue('CA8700')
  await shot('library-palette-edit')
  await capture('Amber')
  await button('存储并更新组件库…').click()
  const saved = await downloaded('Amber')
  assert.equal(saved.document.do_objectID.toLowerCase(), doc.do_objectID.toLowerCase())
  const updated = saved.document.sharedSwatches.objects.find(r => r.do_objectID === original.do_objectID)
  assert.equal(Math.round(updated.value.red * 255), 202)
  await expect(field).toBeDisabled({ timeout: 30000 })
  await expect(field).toHaveValue('CA8700')
  await button('与组件库取消关联').click()
  await expect(field).toBeEnabled()
  await expect(field).toHaveValue('CA8700')
  await field.fill('FFAA00')
  await field.press('Enter')
  await page.keyboard.press('Control+1')
  await camera()
  await expect(inspector.locator('[data-selection-color="#ffaa00"]')).toHaveCount(1)
  await capture('LocalColors')
  await page.locator('button[aria-label="文件菜单"],button[aria-label="更多工作区操作"]').first().click()
  await page.getByRole('button', { name: /导出 Sketch（兼容格式）/ }).click()
  const result = await downloaded('LocalColors')
  const local = result.document.sharedSwatches.objects.find(s => s.name === original.name)
  assert.ok(local && local.do_objectID !== original.do_objectID)
  const wash = result.pages[0].layers.find(l => l.name === 'Wash')
  assert.equal(wash.style.fills[0].color.swatchID, local.do_objectID)
  assert.equal(wash.style.fills[0].color.red, 1)
  assert.deepEqual(await readFile(file('Sand')), bytes)
  console.log(
    'PASS library swatch edit, stable release ID, native source, local copy binding and retained original',
  )
})
