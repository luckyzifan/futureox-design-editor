// Coordinates from the local Sketch 2026.4.1 (238420) fixture. A successful
// send leaves the source page active without a selection. Only Go to Layer
// navigates and selects the moved layers, even for a same-page section.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { sendFixture } from './ghent-send-fixture.mjs'
import { layerId as id } from './ghent-ui-fixture.mjs'
import { withGhentWindow } from './ghent-window.mjs'
import { exportSketch } from './sketch-overlay-drag.mjs'

const tool = process.env.SKETCHTOOL || '/Applications/Sketch.app/Contents/MacOS/sketchtool'
const native = (...args) => execFileSync(tool, args, { encoding: 'utf8', timeout: 60000 })
assert.match(native('--version'), /2026\.4\.1 \(238420\)/)

await withGhentWindow(async ({ client, app, page, expect, row, sel, tree, canvas, press, shot, scratch }) => {
  const { unzipSync } = client('fflate')
  const menu = async command => {
    await canvas.focus()
    await app.evaluate(({ Menu, BrowserWindow }, command) => {
      const item = Menu.getApplicationMenu()?.getMenuItemById(command)
      if (!item?.enabled) throw Error('Missing enabled command ' + command)
      item.click(item, BrowserWindow.getAllWindows()[0])
    }, command)
  }
  const send = page.getByRole('menuitem', { name: '发送至', exact: true })
  const destination = i => page.locator('[data-send-target="' + id(i) + '"]')
  const toast = page.getByTestId('sketch-sent')
  const selected = tree.locator('[aria-selected=true][data-layer-id]')
  const prompt = page.getByRole('dialog')
  const name = prompt.getByLabel('页面名称', { exact: true })
  const layers = ns => ns.flatMap(n => [n, ...layers(n.layers ?? [])])
  const find = (page, name) => layers(page.layers).find(n => n.name === name)
  const position = n => [n.frame.x, n.frame.y]
  const reopen = async tag => {
    const file = path.join(scratch.root, tag + '.sketch')
    await exportSketch(app, page, file)
    native('migrate', file)
    const zip = unzipSync(await readFile(file))
    const records = JSON.parse(Buffer.from(zip['document.json'])).pages.map(ref =>
      JSON.parse(Buffer.from(zip[ref._ref + '.json'])))
    const all = records.flatMap(p => layers(p.layers))
    // An instance inherits the master's displayed name on materialization.
    // Distinguish source and placement by class, then check both original IDs.
    const masters = all.filter(n => n._class === 'symbolMaster')
    const instances = all.filter(n => n._class === 'symbolInstance')
    assert.deepEqual(masters.map(n => n.do_objectID), [id(6)])
    assert.deepEqual(instances.map(n => n.do_objectID), [id(8)])
    assert.equal(masters[0].symbolID, id(6))
    assert.equal(instances[0].symbolID, masters[0].symbolID)
    return records
  }
  const go = async text => {
    await expect(toast).toContainText(text)
    await expect(selected).toHaveCount(0)
    await toast.getByRole('button', { name: '转到图层' }).click()
    await expect(toast).toHaveCount(0)
  }
  // Existing starts at (30,40), with width 80. The 260-wide Art is
  // placed at (160,40). Local grows to 450 while retaining its height.
  await row(2).click()
  await row(2).click({ button: 'right' })
  await send.click()
  await expect(destination(1)).toBeDisabled()
  await destination(4).click()
  await go('“Art”已移至“Draft”中的“Local”')
  await sel(2)
  const [draft] = await reopen('Same')
  const local = find(draft, 'Local')
  assert.deepEqual([local.frame.width,local.frame.height], [450,300])
  assert.deepEqual(position(find(local, 'Art')), [160,40])
  await press('Meta+z')
  await sel(2); await expect(row(2)).toHaveAttribute('aria-level', '1')
  console.log('PASS layer-list Send To, same-page section, measured origin and undo')

  // Reverse selection order. Both layers are arranged from left to right
  // with a 50-point gap in Remote. Neither becomes a new copy.
  await row(7).click()
  await row(2).click({ modifiers:['Meta'] })
  await expect(selected).toHaveCount(2)
  await press('Shift+F10')
  await send.click()
  await destination(11).click()
  await expect(row(4)).toBeVisible()
  await go('2 个图层已移至“Archive”中的“Remote”')
  await sel(2); await sel(7)
  const remote = find((await reopen('Remote'))[1], 'Remote')
  assert.deepEqual(position(find(remote,'Art')), [180,50])
  assert.deepEqual(position(find(remote,'Decoration')), [490,50])
  await press('Meta+z')
  await sel(2); await sel(7)
  await menu('sketch-send-to')
  await prompt.getByLabel('页面或分区').selectOption(id(10))
  await prompt.getByRole('button',{name:'移动'}).click()
  await go('2 个图层已移至“Archive”')
  await sel(2); await sel(7)
  const archive = (await reopen('Page'))[1]
  // Archive's rightmost edge was 710, its top -200. Page gap is 100.
  assert.deepEqual(position(find(archive,'Art')), [810,-200])
  assert.deepEqual(position(find(archive,'Decoration')), [1170,-200])
  await press('Meta+z')
  console.log('PASS canvas and Arrange routes, multi-layer placement, page navigation and undo')

  await row(2).click()
  await menu('sketch-send-new-page')
  await expect(name).toHaveValue('页面 1')
  await name.press('Escape')
  await expect(prompt).toHaveCount(0)
  await sel(2)
  await row(4).click()
  await press('Meta+k')
  const search = page.locator('input[role=combobox]')
  await search.fill('发送至新建页面')
  await search.press('Enter')
  await expect(name).toHaveValue('Local')
  await name.fill('Inbox'); await name.press('Enter')
  await expect(row(2)).toBeVisible()
  await go('“Local”已移至“Inbox”')
  await sel(4)
  const sent = await reopen('Created')
  assert.deepEqual(sent.map(p=>p.name), ['Draft','Inbox','Archive'])
  assert.deepEqual(position(find(sent[1],'Local')), [0,0])
  assert.deepEqual(position(find(sent[1],'Existing')), [30,40])
  await press('Meta+z')
  await sel(4)
  await expect(page.locator('[data-layer-drop-page]')).toHaveCount(2)
  console.log('PASS cancellation, command bar, suggested name, create and move in one undo')

  await row(6).click()
  await menu('sketch-send-components')
  await expect(row(2)).toBeVisible()
  await go('“Mark”已移至“组件”')
  await sel(6)
  const library = await reopen('Component')
  assert.deepEqual(library.map(p=>p.name), ['Draft','Archive','组件'])
  assert.deepEqual(position(find(library[2],'Mark')), [0,0])
  await press('Meta+z')
  await sel(6)
  await shot('send-to-components')
  await press('Meta+Alt+Shift+f')
  await expect(page.locator('[data-ui-mode=figma]').first()).toBeVisible()
  assert.equal(await app.evaluate(({ Menu }) => !!Menu.getApplicationMenu()?.getMenuItemById('sketch-send-to')), false)
  await row(2).click({button:'right'})
  await expect(send).toHaveCount(0)
  await expect(page.locator('[data-page-picker]')).toHaveCount(1)
  console.log('PASS Components page, stable symbol link, native reopen and Figma isolation')
}, { fixture: sendFixture, readyLayer: 2, bounds: [740,430], filename: 'SendTransfer.sketch' })
