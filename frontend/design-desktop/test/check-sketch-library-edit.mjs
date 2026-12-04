import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { localLibraries, libraryA } from '../../design-client/scripts/parity-library-fixture.ts'
import { variantId as id } from '../../design-client/scripts/ghent-variant-fixture.ts'
import { withGhentWindow } from './ghent-window.mjs'

await withGhentWindow(async ({ page, app, canvas, expect, client, scratch, press, shot, camera }) => {
  const button = (name, within = page) => within.getByRole('button', { name, exact: true })
  const root = n => page.getByTestId('layer-' + id(n))
  const file = n => path.join(scratch.root, n + '.sketch')
  const { unzipSync } = client('fflate')
  const load = async name => {
    const bytes = await readFile(file(name))
    const files = unzipSync(bytes),
      json = name => JSON.parse(Buffer.from(files[name]))
    const doc = json('document.json')
    return { doc, pages: doc.pages.map(p => json(p._ref + '.json')) }
  }
  const reopen = async name => {
    execFileSync(process.env.SKETCHTOOL, ['migrate', file(name), '--output=' + file(name + 'Native')], {
      timeout: 60000,
    })
    return load(name + 'Native')
  }
  const capture = async (name, cancel = false) =>
    app.evaluate(
      ({ BrowserWindow }, [dest, cancel]) => {
        globalThis.saved = new Promise(resolve => {
          const deadline = setTimeout(() => resolve('timeout'), 25000)
          BrowserWindow.getAllWindows()[0].webContents.session.once('will-download', (_, item) => {
            item.once('done', (_, status) => {
              clearTimeout(deadline)
              resolve(status)
            })
            item.setSavePath(dest)
            if (cancel) item.cancel()
          })
        })
      },
      [file(name), cancel],
    )
  async function exportConsumer(name) {
    await capture(name)
    await page.locator('button[aria-label="文件菜单"],button[aria-label="更多工作区操作"]').first().click()
    await page.getByRole('button', { name: /导出 Sketch（兼容格式）/ }).click()
    assert.equal(await app.evaluate(() => globalThis.saved), 'completed')
    return reopen(name)
  }
  const settled = () =>
    expect(page.locator('.save-status-label')).toHaveText('已自动保存到工作副本', { timeout: 60000 })
  const inputs = localLibraries()
  for (const key of ['consumer', 'a', 'b']) await writeFile(file(key), inputs[key])
  await page.locator('input[type=file][accept*=".fd"]').first().setInputFiles(file('consumer'))
  await expect(root(208)).toBeVisible({ timeout: 60000 })
  await settled()
  const notice = page.locator('.import-notice button')
  if (await notice.isVisible()) await notice.click()
  await root(208).click()
  const edit = button('在组件库中编辑')
  const sourceMenu = () =>
    app.evaluate(({ Menu }) => {
      const item = Menu.getApplicationMenu()?.getMenuItemById('sketch-edit-source')
      return item && [item.label, item.enabled]
    })
  await expect(edit).toBeDisabled()
  await expect.poll(sourceMenu).toEqual(['在组件库中编辑', false])
  await press('Meta+Enter')
  await expect(root(208)).toHaveAttribute('aria-selected', 'true')
  const register = async name => {
    await button('工具').click()
    await page.getByRole('menuitem', { name: '变量 · 组件库', exact: true }).click()
    const tools = page.locator('.design-tools')
    await button('组件库', tools).click()
    await tools.locator('input[type=file][accept*=".fdlib"]').setInputFiles(file(name))
    await expect(button('编辑组件库', tools)).toBeEnabled()
    await tools.locator('.dialog-close-btn').click()
    await settled()
  }
  const locate = page.locator('.sketch-source-actions input[type=file]')
  await locate.setInputFiles(file('b'))
  await expect(page.getByText(/与当前组件库标识不匹配/).first()).toBeVisible()
  await expect(edit).toBeDisabled()
  await locate.setInputFiles(file('a'))
  await expect(edit).toBeEnabled({ timeout: 30000 })
  await settled()
  await root(208).click()
  await expect(edit).toBeEnabled()
  await expect.poll(sourceMenu).toEqual(['在组件库中编辑', true])
  await shot('library-instance')
  await press('Meta+Enter')
  const save = button('存储并更新组件库…')
  await expect(save).toBeVisible({ timeout: 30000 })
  await expect(root(4)).toHaveAttribute('aria-selected', 'true')
  await camera()
  const family = root(3)
  await family.click()
  await family.press('F2')
  const title = page.locator('.layer-rename input')
  await title.fill('Edited family')
  await title.press('Enter')
  await settled()
  await shot('library-source')
  await capture('Discarded', true)
  await save.click()
  assert.equal(await app.evaluate(() => globalThis.saved), 'cancelled')
  await expect(save).toBeEnabled()
  await capture('Updated')
  await press('Meta+s')
  assert.equal(await app.evaluate(() => globalThis.saved), 'completed')
  const saved = await reopen('Updated')
  assert.equal(saved.doc.do_objectID, libraryA)
  assert.equal(saved.pages[0].layers.find(n => n.do_objectID === id(3)).name, 'Edited family')
  await expect(root(208)).toHaveAttribute('aria-selected', 'true', { timeout: 30000 })
  await expect(page.locator('.component-source')).toHaveText('Edited family')
  const update = await exportConsumer('Linked')
  assert.equal(update.doc.foreignVariantSets.length, 1)
  assert.equal(update.doc.foreignVariantSets[0].libraryID, libraryA)
  console.log(
    'PASS missing source, ⌘Return, exact variant, cancel, ⌘S, consumer refresh, native library and linked document',
  )
  await button('更多选项', page.locator('.sketch-source-actions')).click()
  await page.getByRole('menuitem', { name: '与组件库取消关联' }).click()
  await expect(button('编辑组件')).toBeVisible()
  await press('Meta+z')
  await expect(edit).toBeEnabled()
  await press('Meta+Shift+z')
  await root(8).click()
  await expect(button('编辑组件')).toBeVisible()
  await press('Meta+Enter')
  const back = button('返回到实例')
  await expect(back).toBeVisible()
  await shot('local-component')
  await back.click()
  await expect(root(8)).toHaveAttribute('aria-selected', 'true')
  await camera()
  const local = await exportConsumer('Local')
  assert.equal(local.doc.foreignVariantSets?.length ?? 0, 0)
  const sources = local.pages.find(p => p.name === '组件')
  const group = sources.layers.find(n => n.name === 'Edited family')
  assert.equal(group.groupBehavior, 3)
  assert.equal(group.layers.length, 2)
  const placed = local.pages
    .find(p => p.name === 'Library Symbols')
    .layers.filter(n => [id(8), id(208)].includes(n.do_objectID))
  assert.equal(placed.length, 2)
  assert.ok(placed.every(n => n.symbolID === id(14)))
  assert.ok(placed.find(n => n.do_objectID === id(8)).overrideValues.some(o => o.value === 'Ada'))
  // A later update adds the external family back. It must not steal either
  // of the local instances or collide with their stable symbol ID.
  await register('a')
  await root(8).click()
  await expect(button('编辑组件')).toBeVisible()
  const latest = await exportConsumer('AfterRefresh')
  const current = latest.pages.find(p => p.name === 'Library Symbols').layers.find(n => n.do_objectID === id(8))
  assert.equal(current.symbolID, id(14))
  assert.ok(current.overrideValues.some(o => o.value === 'Ada'))
  function checkForeign(n) {
    if (n._class === 'symbolMaster') assert.notEqual(n.symbolID, current.symbolID)
    n.layers?.forEach(checkForeign)
  }
  for (const link of latest.doc.foreignVariantSets ?? []) checkForeign(link.variantSet)
  console.log('PASS second release remains independent of localized sources after native reopen')
  assert.deepEqual(await readFile(file('a')), Buffer.from(inputs.a))
  assert.deepEqual(await readFile(file('consumer')), Buffer.from(inputs.consumer))
  await press('Meta+Alt+Shift+f')
  await expect(page.locator('[data-ui-mode=figma]').first()).toBeVisible()
  await expect(page.locator('.sketch-source-actions,.sketch-library-trail')).toHaveCount(0)
  console.log(
    'PASS unlink all instances and variants, undo/redo, source navigation and return, native overrides and layout isolation',
  )
})
