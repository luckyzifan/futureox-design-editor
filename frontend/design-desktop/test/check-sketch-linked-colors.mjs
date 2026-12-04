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
  const text = process.argv.includes('--text-style')
  const override = process.argv.includes('--override')
  const styles = text || override || process.argv.includes('--layer-style')
  let bytes = await readFile(source)
  const doc = json(unzipSync(bytes), 'document.json'),
    original = doc.sharedSwatches.objects[0]
  const styleID = '452E0404-3789-4BE3-83A1-356A3AEFDE18'
  const table = text ? 'layerTextStyles' : 'layerStyles'
  const attribute = 'MSAttributedStringFontAttribute'
  if (styles) {
    const files = unzipSync(bytes)
    const value = text
      ? {
          _class: 'style',
          textStyle: {
            _class: 'textStyle',
            encodedAttributes: {
              [attribute]: { _class: 'fontDescriptor', attributes: { name: 'Helvetica', size: 18 } },
              MSAttributedStringColorAttribute: original.value,
            },
          },
        }
      : { _class: 'style', fills: [{ _class: 'fill', fillType: 0, isEnabled: true, color: original.value }] }
    doc[table].objects = [{ _class: 'sharedStyle', name: 'Specimen', do_objectID: styleID, value }]
    files['document.json'] = client('fflate').strToU8(JSON.stringify(doc))
    bytes = Buffer.from(client('fflate').zipSync(files))
  }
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
  if (styles) {
    const key = text ? 'Meta+2' : 'Meta+3'
    const show = async () => {
      await press('Control+2')
      await page.keyboard.press(key)
      await cards.first().click()
    }
    const property = assets.locator('input').and(assets.getByLabel(text ? '字号' : '填充颜色', { exact: true }))
    await show()
    await button(text ? '插入 Specimen' : '应用 Specimen').click()
    if (override) {
      const paint = inspector.locator('.paint-inline-color').first()
      await paint.fill('CAFE33')
      await paint.press('Enter')
      await expect(paint).toHaveValue('CAFE33')
      await button('解除图层样式', inspector).click()
      await expect(paint).toHaveValue('CAFE33')
      await press('Meta+z')
      await expect(paint).toHaveValue('CAFE33')
      await button('取消关联并更新样式', inspector).click()
      await expect(paint).toHaveValue('CAFE33')
      await capture('Property')
      await page.locator('button[aria-label="文件菜单"],button[aria-label="更多工作区操作"]').first().click()
      await page.getByRole('button', { name: /导出 Sketch（兼容格式）/ }).click()
      const result = await downloaded('Property')
      const layer = result.pages[0].layers.find(n => n.name === 'Wash')
      const local = result.document.layerStyles.objects.find(n => n.do_objectID === layer.sharedStyleID)
      assert.ok(local && local.do_objectID !== styleID)
      assert.equal(Math.round(local.value.fills[0].color.red * 255), 202)
      assert.equal(Math.round(layer.style.fills[0].color.red * 255), 202)
      console.log('PASS detach keeps manual override, undo, unlink with update and native reopen')
      return
    }
    await show()
    await expect(property).toBeDisabled()
    await page.keyboard.press('Meta+Enter')
    await expect(property).toBeEnabled({ timeout: 30000 })
    await property.fill(text ? '29' : '#BB7700')
    await property.press('Enter')
    if (text) {
      const ink = assets.getByLabel('文字颜色', { exact: true })
      await ink.fill('#BB7700')
      await ink.press('Enter')
    }
    await capture('UpdatedStyle')
    await button('存储并更新组件库…').click()
    const saved = await downloaded('UpdatedStyle')
    const updated = saved.document[table].objects.find(s => s.do_objectID === styleID)
    assert.ok(updated)
    if (text) {
      const attrs = updated.value.textStyle.encodedAttributes
      assert.equal(attrs[attribute].attributes.size, 29)
      assert.equal(Math.round(attrs.MSAttributedStringColorAttribute.red * 255), 187)
    } else assert.equal(Math.round(updated.value.fills[0].color.red * 255), 187)
    await expect(property).toBeDisabled({ timeout: 30000 })
    await button('与组件库取消关联').click()
    await expect(property).toBeEnabled()
    await property.fill(text ? '35' : '#11AA99')
    await property.press('Enter')
    await assets.getByLabel('资源名称').fill('Local')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Control+1')
    await camera()
    await capture('UpdatedPage')
    await page.locator('button[aria-label="文件菜单"],button[aria-label="更多工作区操作"]').first().click()
    await page.getByRole('button', { name: /导出 Sketch（兼容格式）/ }).click()
    const local = await downloaded('UpdatedPage')
    const style = local.document[table].objects.find(l => l.name === 'Local')
    const flatten = layers => layers.flatMap(l => [l, ...flatten(l.layers ?? [])])
    const target = flatten(local.pages[0].layers).find(l => l.name === (text ? 'Specimen' : 'Wash'))
    assert.notEqual(style.do_objectID, styleID)
    assert.equal(target.sharedStyleID, style.do_objectID)
    if (text) {
      const attrs = target.attributedString.attributes[0].attributes
      assert.equal(attrs[attribute].attributes.size, 35)
      assert.equal(Math.round(attrs.MSAttributedStringColorAttribute.red * 255), 187)
    } else assert.equal(Math.round(target.style.fills[0].color.red * 255), 17)
    assert.deepEqual(await readFile(file('Sand')), bytes)
    console.log('PASS edit in library, refresh, unlink, independent local edit and original IDs', table)
    return
  }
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
