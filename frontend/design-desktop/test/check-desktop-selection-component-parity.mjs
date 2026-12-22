import assert from 'node:assert/strict'
import { withGhentWindow } from './ghent-window.mjs'

await withGhentWindow(async ({ page, app, expect, row, tree, canvas, press }) => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].showInactive())
  const selectedRows = () => tree.locator('[data-layer-id][aria-selected="true"]').evaluateAll(rows =>
    rows.map(row => row.getAttribute('aria-label')))
  const order = () => tree.locator('[data-layer-id]').evaluateAll(rows =>
    rows.map(row => [row.getAttribute('aria-label'), row.getAttribute('aria-level')]))
  const center = async locator => {
    const box = await locator.boundingBox()
    assert.ok(box)
    return [box.x + box.width / 2, box.y + box.height / 2]
  }
  const drag = async (from, to, cancel = false) => {
    await page.mouse.move(...await center(from))
    await page.mouse.down()
    await page.mouse.move(...await center(to), { steps:14 })
    if (cancel) await page.keyboard.press('Escape')
    await page.mouse.up()
  }
  for (const index of [2,5])
    if (await row(index).getAttribute('aria-expanded') === 'true') await row(index).press('ArrowLeft')
  const initialOrder = await order()
  const washName = row(10).locator('.layer-name')
  const stackName = row(5).locator('.layer-name')

  await washName.click()
  await drag(washName,stackName)
  await expect.poll(selectedRows).toEqual(['Wash','Stack'])
  assert.deepEqual(await order(),initialOrder)

  await washName.click()
  await drag(washName,stackName,true)
  await expect.poll(selectedRows).toEqual(['Wash'])
  assert.deepEqual(await order(),initialOrder)

  await drag(row(10).locator('[data-layer-type-icon]'),stackName)
  await expect(row(10)).toHaveAttribute('aria-level','2')
  await press('Meta+z')
  await expect(row(10)).toHaveAttribute('aria-level','1')

  const selection = () => canvas.evaluate(element => {
    let fiber = element[Object.keys(element).find(key => key.startsWith('__reactFiber$'))]
    while (fiber && !fiber.memoizedProps?.editor) fiber = fiber.return
    const editor = fiber.memoizedProps.editor
    const id = editor.state.selection[0]
    const node = editor.state.doc.nodes[id]
    return { id, component:!!node?.component, source:node?.instance?.componentId, transform:node?.transform }
  })

  await press('Meta+Alt+Shift+f')
  await expect(page.locator('.editor-shell')).toHaveAttribute('data-ui-mode','figma')
  if (await row(2).getAttribute('aria-expanded') === 'false') await row(2).press('ArrowRight')
  await row(3).locator('.layer-name').click()
  await press('Meta+Alt+k')
  const master = await selection()
  assert.equal(master.component,true)
  await press('Meta+d')
  const instance = await selection()
  assert.equal(instance.source,master.id)
  await press('Control+Alt+Meta+k')
  await expect.poll(async () => (await selection()).id).toBe(master.id)

  await row(4).locator('.layer-name').click()
  await press('Meta+Alt+k')
  const replacement = await selection()
  assert.equal(replacement.component,true)
  await tree.locator(`[data-layer-id="${instance.id}"] .layer-name`).click()
  await press('Shift+i')
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('combobox').fill('Chip')
  await dialog.getByRole('combobox').press('Alt+Enter')
  await expect(dialog).toHaveCount(0)
  await expect.poll(selection).toEqual({ ...instance, source:replacement.id })
  await press('Meta+z')
  await expect.poll(selection).toEqual(instance)

  await press('Meta+Alt+Shift+s')
  await expect(page.locator('.editor-shell')).toHaveAttribute('data-ui-mode','sketch')
  await press('Control+Alt+Meta+k')
  assert.deepEqual(await selection(),instance)
  console.log('PASS Sketch name-range selection, cancellation and icon reordering, Figma source navigation and instance swap, and mode isolation')
})
