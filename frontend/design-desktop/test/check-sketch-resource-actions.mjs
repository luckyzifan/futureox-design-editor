import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { readFile, copyFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { ghentUIFixture, layerId as id } from './ghent-ui-fixture.mjs'
import { withGhentWindow } from './ghent-window.mjs'

const { zipSync, unzipSync, strToU8 } = createRequire(
  new URL('../../design-client/package.json', import.meta.url),
)('fflate')
const swap = process.argv.includes('--swap')
const json = (entries, file) => JSON.parse(Buffer.from(entries[file]))
async function fixture() {
  const entries = unzipSync(await ghentUIFixture()),
    doc = json(entries, 'document.json')
  const key = doc.pages[0]._ref + '.json',
    page = json(entries, key)
  const [art, stack, wash] = page.layers
  Object.assign(art, {
    _class: 'symbolMaster',
    symbolID: id(20),
    name: 'Icons/Art',
    userDescription: 'Winter tile',
  })
  const frame = (x, y, width, height) => ({ _class: 'rect', x, y, width, height })
  stack.isTemplate = true
  const color = art.layers[1].style.fills[0].color
  const style = { _class: 'style', fills: [{ _class: 'fill', fillType: 0, isEnabled: true, color }] }
  doc.layerStyles.objects = [
    { _class: 'sharedStyle', name: 'Finish', do_objectID: id(30), userDescription: 'Finish paint', value: style },
  ]
  wash.sharedStyleID = id(30)
  wash.style = style
  doc.layerTextStyles.objects = [
    {
      _class: 'sharedStyle',
      name: 'Caption',
      do_objectID: id(31),
      value: {
        _class: 'style',
        textStyle: {
          _class: 'textStyle',
          encodedAttributes: {
            MSAttributedStringFontAttribute: {
              _class: 'fontDescriptor',
              attributes: { name: 'Helvetica', size: 16 },
            },
            kerning: 0,
            paragraphStyle: { _class: 'paragraphStyle', alignment: 0 },
          },
        },
      },
    },
  ]
  page.layers.push({
    _class: 'symbolInstance',
    name: 'Placed',
    do_objectID: id(21),
    symbolID: id(20),
    frame: frame(330, 272, 180, 220),
    overrideValues: [],
  })
  page.layers.push({
    _class: 'group',
    groupBehavior: 2,
    name: 'Mark',
    do_objectID: id(22),
    frame: frame(520, 284, 40, 48),
    isTemplate: true,
    layers: [],
    style,
  })
  if (swap)
    page.layers.push({
      _class: 'symbolMaster',
      name: 'Small',
      do_objectID: id(24),
      symbolID: id(25),
      frame: frame(538, 360, 100, 88),
      layers: [],
      style,
      allowsOverrides: true,
    })
  entries[key] = strToU8(JSON.stringify(page))
  entries['document.json'] = strToU8(JSON.stringify(doc))
  return zipSync(entries)
}

await withGhentWindow(
  async ({ page, app, scratch, expect, press, sel, row, camera, shot, file: input }) => {
    const assets = page.locator('.sketch-components-view')
    const card = name => assets.locator('.asset-select').and(assets.getByRole('button', { name, exact: true }))
    const key = k => page.keyboard.press(k)
    async function download(name) {
      const file = path.join(scratch.root, name + '.sketch')
      await app.evaluate(({ BrowserWindow }, filename) => {
        globalThis.saved = new Promise((resolve, reject) => {
          BrowserWindow.getAllWindows()[0].webContents.session.once('will-download', (_, item) => {
            item.setSavePath(filename)
            item.once('done', (_, status) => (status === 'completed' ? resolve() : reject(Error(status))))
          })
        })
      }, file)
      await page.locator('button[aria-label="文件菜单"],button[aria-label="更多工作区操作"]').first().click()
      await page.getByRole('button', { name: /导出 Sketch（兼容格式）/ }).click()
      await expect
        .poll(() =>
          readFile(file).then(
            b => b.length,
            () => 0,
          ),
        )
        .toBeGreaterThan(12)
      await app.evaluate(() => globalThis.saved)
      const output = path.join(scratch.root, name + 'Native.sketch')
      execFileSync(process.env.SKETCHTOOL, ['migrate', file, '--output=' + output], { timeout: 60000 })
      const entries = unzipSync(await readFile(output)),
        doc = json(entries, 'document.json')
      const layers = json(entries, doc.pages[0]._ref + '.json').layers
      const find = name => layers.find(l => l.name === name)
      return { doc, find, output }
    }
    if (swap) {
      await row(21).click()
      const toolbar = page.locator('.sketch-source-actions')
      const toggle = toolbar.getByRole('button', { name: '替换时保留当前尺寸' })
      const select = page.getByLabel('替换组件', { exact: true })
      await expect(toggle).toHaveAttribute('aria-pressed', 'true')
      await expect(page.locator('.component-panel > h3')).toHaveCount(0)
      await expect(page.locator('.component-source')).toHaveText('Icons/Art')
      await shot('instance-size')
      for (const [name, w, h] of [
        ['Keep', 180, 220],
        ['Resize', 100, 88],
      ]) {
        if (name === 'Resize') await toggle.click()
        await select.selectOption(id(24))
        await expect(select).toHaveValue(id(24))
        await camera()
        const placed = (await download(name)).find('Placed')
        assert.equal(placed.symbolID, id(25))
        assert.deepEqual(
          [placed.frame.x, placed.frame.y, placed.frame.width, placed.frame.height],
          [330, 272, w, h],
        )
        await press('Meta+z')
        await expect(select).toHaveValue(id(2))
        await sel(21)
      }
      await press('Meta+Alt+Shift+f')
      await expect(page.locator('[data-ui-mode=figma]').first()).toBeVisible()
      await expect(toggle).toHaveCount(0)
      await press('Meta+Alt+Shift+s')
      await expect(toggle).toHaveAttribute('aria-pressed', 'false')
      await sel(21)
      console.log('PASS two replacement sizes, retained selection, layout switch and native reopen')
      return
    }
    await row(10).click()
    await press('Control+2')
    for (const [digit, source] of [
      [1, 'Icons/Art'],
      [2, 'Caption'],
      [3, 'Finish'],
      [5, 'Stack'],
      [6, 'Mark'],
    ]) {
      await key('Meta+' + digit)
      await card(source).click()
      const buttons = assets.locator('.asset-select')
      await key('Meta+d')
      await expect(buttons).toHaveCount(2)
      await expect(assets.locator('.asset-select[aria-pressed=true]')).toHaveCount(0)
      await expect(card(source + ' 2')).toBeVisible()
      await card(source + ' 2').click()
      if (digit === 1 || digit === 3)
        await expect(assets.getByLabel('资源关键词')).toHaveValue(digit === 1 ? 'Winter tile' : 'Finish paint')
      await card(source).click({ button: 'right' })
      await page.getByRole('menuitem', { name: /删除/ }).click()
      const prompt = page.getByRole('dialog', { name: /删除/ })
      await expect(prompt).toBeVisible()
      await key('Escape')
      await expect(buttons).toHaveCount(2)
      await card(source).click()
      await key('Backspace')
      if (digit === 1) await shot('asset-delete')
      await prompt.getByRole('button', { name: '删除', exact: true }).click()
      await expect(prompt).toBeHidden()
      await expect(buttons).toHaveCount(1)
      await key('Meta+z')
      await expect(buttons).toHaveCount(2)
      await key('Meta+Shift+z')
      await expect(buttons).toHaveCount(1)
      console.log('PASS duplicate, confirmation, Escape, undo and redo', source)
    }
    await key('Control+1')
    await sel(10)
    await camera()
    const { doc, find, output } = await download('Resources')
    const symbol = find('Icons/Art 2')
    assert.notEqual(symbol.symbolID, id(20))
    assert.equal(symbol.userDescription, 'Winter tile')
    assert.equal(symbol.frame.x, 695)
    assert.equal(find('Stack 2').frame.x, 1025)
    assert.equal(find('Stack 2').isTemplate, true)
    assert.equal(find('Mark 2').isTemplate, true)
    assert.equal(find('Placed').symbolID, undefined)
    assert.equal(find('Placed').layers.length, 2)
    const placed = find('Placed')
    assert.equal(placed.frame.x, 330)
    for (const [layer, x, y, w, h] of [
      ['Panel', -26.857142857, 4, 208, 190],
      ['Chip', 6.0714285714, 40.692307692, 110, 65],
    ]) {
      const frame = placed.layers.find(l => l.name === layer).frame
      assert.deepEqual([frame.width, frame.height], [w, h])
      assert.ok(Math.abs(frame.x - x) < 1e-5 && Math.abs(frame.y - y) < 1e-5)
    }
    for (const [archive, uuid, label] of [
      [input, id(21), 'original'],
      [output, placed.do_objectID, 'detached'],
    ]) {
      const dir = path.join(scratch.root, label)
      await mkdir(dir)
      execFileSync(
        process.env.SKETCHTOOL,
        ['export', 'layers', archive, '--items=' + uuid, '--output=' + dir, '--formats=png'],
        { timeout: 60000 },
      )
    }
    if (process.env.SKETCH_SCREENSHOT_DIR) {
      for (const [archive, label] of [
        [input, 'original'],
        [output, 'detached'],
      ]) {
        const dest = path.join(process.env.SKETCH_SCREENSHOT_DIR, 'placed-' + label)
        await copyFile(archive, dest + '.sketch')
        await copyFile(path.join(scratch.root, label, 'Placed.png'), dest + '.png')
      }
    }
    execFileSync(
      process.env.PYTHON || 'python3',
      [
        '-c',
        "from PIL import Image; a,b=(Image.open(k+'/Placed.png').convert('RGBA') for k in ['original','detached']); assert a.size==b.size and a.tobytes()==b.tobytes()",
      ],
      { cwd: scratch.root },
    )
    assert.ok(!find('Wash').sharedStyleID)
    const [style] = doc.layerStyles.objects
    assert.equal(style.name, 'Finish 2')
    assert.notEqual(style.do_objectID, id(30))
    assert.equal(style.userDescription, 'Finish paint')
    assert.deepEqual(style.value.fills[0].color, find('Wash').style.fills[0].color)
    assert.equal(doc.layerTextStyles.objects[0].name, 'Caption 2')
    console.log('PASS native reopen IDs, positions, detached instances, style and template definitions')
  },
  { fixture },
)
