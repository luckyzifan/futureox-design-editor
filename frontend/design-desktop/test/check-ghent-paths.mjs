import assert from 'node:assert/strict'
import { withGhentWindow } from './ghent-window.mjs'

await withGhentWindow(async ({expect,page,canvas,inspector,row,sel,camera,press,shot}) => {
  const at = await camera()
  await page.mouse.click(...at(70,80))
  await sel(4)
  // Option-Command-S switches into Sketch only from Figma. In an active
  // Sketch layout the same chord must subtract the selected shapes.
  for (const [letter,operation] of Object.entries({
    u:'union', s:'subtract', i:'intersect', x:'exclude', a:'compoundEvenodd',
  })) {
    await row(4).click()
    await row(3).click({modifiers:['Shift']})
    await sel(3); await sel(4)
    await press('Meta+Alt+'+letter)
    await expect(inspector.getByLabel('布尔运算')).toHaveValue(operation)
    await camera()
    await press('Meta+z')
    await expect(inspector.getByLabel('布尔运算')).toHaveCount(0)
    console.log('PASS boolean',operation)
  }
  await row(4).click()
  await press('Enter')
  const anchors = canvas.getByTestId('vector-anchor')
  await expect(anchors).toHaveCount(4)
  const selectedPoint = () => anchors.evaluateAll(els => els.findIndex(el => el.getAttribute('fill') !== 'white'))
  for (const [key,idx] of [['Tab',0],['Shift+Tab',3],['Tab',0],['Tab',1],['Shift+Tab',0]]) {
    await press(key)
    await sel(4)
    await expect.poll(selectedPoint).toBe(idx)
  }
  for (const [key,mode] of [['2','mirrored'],['3','independent'],['4','asymmetric'],['1','straight']]) {
    await press(key)
    await expect(anchors.first()).toHaveAttribute('data-curve-mode',mode)
    await camera()
  }
  const x = async () => (await anchors.first().boundingBox()).x
  const before = await x()
  await press('Shift+ArrowRight')
  await camera()
  assert.ok(Math.abs(await x()-before - 10 * 608/546) < 1)
  await press('Meta+z')
  await camera()
  assert.ok(Math.abs(await x()-before) < 1)
  await shot('points')
  await press('Escape')
  await sel(4)
  await expect(anchors).toHaveCount(0)
  console.log('PASS vector point cycle, four curve modes, keyboard movement and undo')
})
