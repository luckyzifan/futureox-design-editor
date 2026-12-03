import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { ghentUIFixture, layerId } from './ghent-ui-fixture.mjs'
import { withGhentWindow } from './ghent-window.mjs'

const { unzipSync, zipSync, strToU8 } = createRequire(
  new URL('../../design-client/package.json', import.meta.url),
)('fflate')
const read = (files, name) => JSON.parse(Buffer.from(files[name]))
const asset = new URL(
  '../../../testing/fixtures/sketch-official/file-format-series/color-library.sketch',
  import.meta.url,
)
const library = read(unzipSync(await readFile(asset)), 'document.json').sharedSwatches
const first = library.objects[0]
async function fixture() {
  const files = unzipSync(await ghentUIFixture())
  const doc = read(files, 'document.json')
  doc.sharedSwatches = structuredClone(library)
  doc.sharedSwatches.objects[0].userDescription = 'Baltic, Ochre sand'
  const stroke = { _class: 'style', fills: [{ _class: 'fill', fillType: 0, isEnabled: true, color: first.value }] }
  doc.layerStyles.objects.push({
    _class: 'sharedStyle',
    do_objectID: layerId(26),
    name: 'Finish',
    userDescription: 'Stain',
    value: stroke,
  })
  const pageName = doc.pages[0]._ref + '.json'
  const page = read(files, pageName)
  const art = page.layers.find(n => n.name === 'Art')
  Object.assign(art, { _class: 'symbolMaster', userDescription: 'Block', symbolID: layerId(20) })
  const shape = page.layers.find(n => n.name === 'Wash')
  shape.style.fills[0].color = { ...first.value, swatchID: first.do_objectID }
  files[pageName] = strToU8(JSON.stringify(page))
  files['document.json'] = strToU8(JSON.stringify(doc))
  return zipSync(files)
}

await withGhentWindow(
  async ({ page, app, scratch, inspector, expect, camera, press, shot, row, sel }) => {
    const assets = page.locator('.sketch-components-view')
    const folder = path => assets.locator('.asset-folder').getByText(path, { exact: true })
    const name = assets.getByLabel('资源名称')
    const keywords = assets.getByLabel('资源关键词')
    const cards = assets.locator('.asset-select')
    const selected = assets.locator('.asset-select[aria-pressed=true]')
    const key = action => page.keyboard.press(action)
    const edit = async (field, value) => {
      await field.fill(value)
      await field.press('Enter')
    }
    await row(10).click()
    await expect(inspector.locator('.linked-color').first()).toContainText(first.name)
    await press('Control+2')
    await key('Meta+4')
    await expect(cards).toHaveCount(80)
    const left = await assets.locator('.sketch-asset-folders').boundingBox()
    const right = await assets.locator('.sketch-asset-inspector').boundingBox()
    const preview = await cards.first().locator('.asset-preview').boundingBox()
    assert.deepEqual([left.width, right.width], [230, 262])
    assert.deepEqual([preview.x, preview.y, preview.width, preview.height], [251, 117, 265, 265])
    await expect(cards.first()).toHaveAttribute('aria-label', first.name)
    await expect(cards.nth(2)).toHaveAttribute('aria-label', /beige.100$/)
    await shot('asset-overview')
    await cards.first().click()
    await expect(keywords).toHaveValue('Baltic, Ochre sand')
    await shot('asset-inspector')
    for (const width of [1040, 880, 1280]) {
      await app.evaluate(({ BrowserWindow }, w) => {
        BrowserWindow.getAllWindows()[0].setContentSize(w, 660)
      }, width)
      const actual = await app.evaluate(
        ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getContentSize()[0],
      )
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(actual)
      const hidden = await assets
        .locator('.layer-tabs button,.asset-new, .asset-size select, .asset-rgba input')
        .evaluateAll(els =>
          els
            .filter(el => {
              const r = el.getBoundingClientRect()
              const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
              return !el.contains(hit) || (el.scrollWidth > el.clientWidth + 2 && el.closest('.asset-rgba'))
            })
            .map(el => el.ariaLabel ?? el.textContent),
        )
      assert.deepEqual(hidden, [])
      console.log('PASS narrow viewport control hit targets, width', actual)
      if (width === 880) await shot('asset-narrow')
    }
    await key('Meta+d')
    await expect(cards).toHaveCount(81)
    await expect(selected).toHaveCount(0)
    await cards.nth(1).click()
    await expect(name).toHaveValue('colors.brand.beige.50 2')
    await expect(keywords).toHaveValue('Baltic, Ochre sand')
    await key('Meta+z')
    await cards.first().click()
    await key('Shift+ArrowRight')
    await expect(selected).toHaveCount(2)
    await expect(name).toHaveAttribute('placeholder', '混合')
    await expect(assets.getByLabel('R', { exact: true })).toHaveAttribute('placeholder', '混合')
    await expect(assets.getByLabel('不透明度', { exact: true })).toHaveValue('100%')
    await key('Meta+g')
    await expect(folder('编组')).toBeVisible()
    await key('Meta+z')
    await expect(folder('编组')).toHaveCount(0)
    await expect(selected).toHaveCount(2)
    await key('Meta+Shift+z')
    await folder('编组').dblclick()
    await edit(assets.getByLabel('编组名称'), 'Surface')
    await expect(cards).toHaveCount(2)
    await cards.first().click()
    await key('Meta+r')
    await expect(name).toBeFocused()
    await name.fill('Ignore')
    await key('Escape')
    await expect(name).toHaveValue('colors.brand.beige.50')
    await cards.first().click()
    await app.evaluate(({ Menu, BrowserWindow }) => {
      function find(menu) {
        for (const item of menu.items) {
          if (item.label === '重命名') return item
          const child = item.submenu && find(item.submenu)
          if (child) return child
        }
      }
      const action = find(Menu.getApplicationMenu())
      if (!action?.enabled) throw Error('Rename unavailable')
      action.click(action, BrowserWindow.getAllWindows()[0])
    })
    await expect(name).toBeFocused()
    await edit(name, 'Amber')
    await edit(keywords, 'Amber light')
    const model = assets.getByLabel('颜色模式')
    await model.selectOption('HSB')
    await edit(assets.getByLabel('B', { exact: true }), '0')
    await expect(assets.getByLabel('HEX')).toHaveValue('000000')
    await key('Meta+z')
    await model.selectOption('HSL')
    await edit(assets.getByLabel('L', { exact: true }), '100')
    await expect(assets.getByLabel('HEX')).toHaveValue('FFFFFF')
    await key('Meta+z')
    await model.selectOption('RGB')
    const plane = await assets.getByRole('application').boundingBox()
    assert.equal(plane.height, 150)
    await page.mouse.move(plane.x + 30, plane.y + 20)
    await page.mouse.down()
    await page.mouse.move(plane.x + 100, plane.y + 75, { steps: 5 })
    await page.mouse.up()
    await expect(assets.getByLabel('HEX')).not.toHaveValue('604A1E')
    await key('Meta+z')
    await expect(assets.getByLabel('HEX')).toHaveValue('604A1E')
    const slider = assets.getByRole('slider', { name: '透明度滑块' })
    await slider.focus()
    await key('Shift+ArrowLeft')
    await expect(assets.getByLabel('不透明度', { exact: true })).toHaveValue('90%')
    await key('Meta+z')
    await expect(slider).toHaveAttribute('aria-valuenow', '100')
    await assets.getByRole('button', { name: '拷贝值' }).click()
    await expect(page.getByRole('menuitem', { name: 'SwiftUI' })).toBeVisible()
    await key('Escape')
    await edit(assets.getByLabel('HEX', { exact: true }), 'FF9900')
    await cards.nth(1).click({ modifiers: ['Meta'] })
    await expect(selected).toHaveCount(2)
    await edit(assets.getByLabel('不透明度', { exact: true }), '75%')
    await expect(cards.nth(1)).toContainText('#AA8D52 — 75%')
    await expect(cards.first()).toContainText('#FF9900 — 75%')
    await shot('asset-edits')
    await assets.getByLabel('缩略图大小').selectOption('list')
    assert.equal((await cards.first().locator('.asset-preview').boundingBox()).width, 126)
    await cards.nth(1).click()
    await cards.nth(1).dragTo(folder('Dark'))
    await expect(assets.locator('.asset-folder[aria-current=true]')).toHaveText('Dark')
    await expect(selected).toHaveAttribute('aria-label', /^Dark\/colors.brand.beige.75$/)
    await key('Meta+z')
    await folder('Surface').click()
    await expect(cards).toHaveCount(2)
    await assets.getByLabel('搜索组件').fill('amber light')
    await expect(cards).toHaveCount(1)
    await assets.getByLabel('搜索组件').fill('')
    await cards.first().click()
    await key('Control+1')
    await sel(10)
    await expect(inspector.locator('.linked-color').first()).toContainText('Brand/Surface/Amber')
    await camera()
    console.log(
      'PASS 230, 262 pt panels and 265 pt previews. Group, undo, redo, move, rename, mixed color edits and retained canvas selection',
    )
    await press('Control+2')
    await key('Meta+3')
    await cards.first().click()
    await expect(keywords).toHaveValue('Stain')
    await edit(keywords, 'Finish paint')
    await key('Meta+1')
    await expect(cards).toHaveCount(1)
    await expect(cards.first().locator('img')).toBeVisible()
    await cards.first().click()
    await key('Meta+r')
    await edit(name, 'Icons/Art')
    await expect(keywords).toHaveValue('Block')
    await edit(keywords, 'Winter tile')
    await expect(cards.first()).toHaveAttribute('aria-label', 'Icons/Art')
    await expect(cards.first().locator('img')).toBeVisible()
    await shot('asset-symbol')
    await cards.first().dblclick()
    await sel(2)
    await camera()
    await press('y')
    const insert = page.getByRole('dialog', { name: '置入组件' })
    await insert.getByRole('searchbox').fill('winter tile')
    await expect(insert.locator('option')).toHaveText('Icons/Art')
    await key('Escape')
    async function download(filename) {
      const location = path.join(scratch.root, filename)
      await app.evaluate(({ BrowserWindow }, filename) => {
        globalThis.assetDownload = new Promise((resolve, reject) => {
          BrowserWindow.getAllWindows()[0].webContents.session.once('will-download', (_, item) => {
            item.setSavePath(filename)
            item.once('done', (_, state) => (state === 'completed' ? resolve() : reject(Error(state))))
          })
        })
      }, location)
      await page.locator('button[aria-label="文件菜单"],button[aria-label="更多工作区操作"]').first().click()
      await page.getByRole('button', { name: /导出 Sketch（兼容格式）/ }).click()
      await app.evaluate(() => globalThis.assetDownload)
      execFileSync(process.env.SKETCHTOOL, ['migrate', location], { timeout: 60000 })
      const files = unzipSync(await readFile(location))
      const doc = read(files, 'document.json')
      return { files, doc }
    }
    const { files, doc } = await download('Organized.sketch')
    const swatches = doc.sharedSwatches.objects
    assert.equal(swatches.length, 80)
    const output = swatches.find(c => c.do_objectID === first.do_objectID)
    assert.equal(output.name, 'Brand/Surface/Amber')
    assert.equal(output.value.alpha, 0.75)
    assert.equal(output.userDescription, 'Amber light')
    assert.equal(doc.layerStyles.objects[0].userDescription, 'Finish paint')
    assert.equal(output.value.red, 1)
    assert.equal(output.value.blue, 0)
    const nodes = read(files, doc.pages[0]._ref + '.json').layers
    const color = nodes.find(n => n.name === 'Wash').style.fills[0].color
    assert.equal(color.swatchID, first.do_objectID)
    assert.equal(color.red, 1)
    assert.equal(color.blue, 0)
    assert.equal(color.alpha, 0.75)
    assert.equal(nodes.find(n => n.name === 'Icons/Art').symbolID, layerId(20))
    assert.equal(nodes.find(n => n.name === 'Icons/Art').userDescription, 'Winter tile')
    await row(10).click()
    await press('Control+2')
    await key('Meta+4')
    const badge = assets.getByRole('button', { name: 'Brand/Surface/Amber', exact: true })
    await badge.click()
    await key('Backspace')
    const confirm = page.getByRole('dialog', { name: /删除该颜色变量/ })
    await expect(confirm).toBeVisible()
    await key('Escape')
    await expect(badge).toBeVisible()
    await badge.click()
    await key('Backspace')
    await confirm.getByRole('button', { name: '删除', exact: true }).click()
    await expect(confirm).toBeHidden()
    await expect(cards).toHaveCount(79)
    await key('Control+1')
    await sel(10)
    await camera()
    const after = await download('Detached.sketch')
    assert.equal(after.doc.sharedSwatches.objects.length, 79)
    const detached = read(after.files, after.doc.pages[0]._ref + '.json').layers.find(n => n.name === 'Wash').style
      .fills[0].color
    assert.equal(detached.swatchID, undefined)
    for (const key of ['red', 'green', 'blue', 'alpha']) assert.equal(detached[key], color[key])
    await press('Meta+z')
    await expect(inspector.locator('.linked-color').first()).toContainText('Brand/Surface/Amber')
    console.log(
      'PASS duplicate with suffix and keywords, delete confirmation and cancel, native detached RGBA, undo restores reference',
    )
    await press('Meta+Alt+Shift+f')
    await expect(page.locator('[data-ui-mode=figma]').first()).toBeVisible()
    await expect(assets).toHaveCount(0)
    console.log(
      'PASS component preview and source navigation, native reopen with original IDs and updated values, Figma layout switch',
    )
  },
  { fixture },
)
