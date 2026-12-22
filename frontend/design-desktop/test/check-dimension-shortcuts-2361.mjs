// Issue #2361. Real macOS Electron window on the hardware WebGPU presentation,
// Sketch layout, real keyboard events through Playwright. The selection rules
// checked at the end are the layer-lock alignment of #1945: a selection that
// mixes locked and open layers is edited as a whole or not at all.
import assert from 'node:assert/strict'
import { layerId } from './ghent-ui-fixture.mjs'
import { withGhentWindow } from './ghent-window.mjs'

const ART = layerId(2), PANEL = layerId(3), CHIP = layerId(4), WASH = layerId(10)

await withGhentWindow(async ({ page, app, expect, row, canvas, press }) => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].showInactive())
  if (await row(5).getAttribute('aria-expanded') === 'true') await row(5).press('ArrowLeft')

  // Production Editor reached from the mounted Canvas; read-only apart from
  // the two setup edits that lock one layer and hide another.
  const read = () => canvas.evaluate((element, art) => {
    let fiber = element[Object.keys(element).find(key => key.startsWith('__reactFiber$'))]
    while (fiber && !fiber.memoizedProps?.editor) fiber = fiber.return
    const editor = fiber.memoizedProps.editor, doc = editor.state.doc, parents = editor.parentMap(doc)
    const world = id => {
      let x = 0, y = 0
      for (let at = id; doc.nodes[at]; at = parents.get(at)) { x += doc.nodes[at].transform[4]; y += doc.nodes[at].transform[5] }
      return [x, y]
    }
    return {
      selection: [...editor.state.selection], version: editor.state.version, art: [...doc.nodes[art].children],
      nodes: Object.fromEntries(Object.values(doc.nodes).map(n => [n.id, {
        w: n.width, h: n.height, world: world(n.id), locked: !!n.locked, visible: !!n.visible,
      }])),
    }
  }, ART)
  const select = ids => canvas.evaluate((element, ids) => {
    let fiber = element[Object.keys(element).find(key => key.startsWith('__reactFiber$'))]
    while (fiber && !fiber.memoizedProps?.editor) fiber = fiber.return
    fiber.memoizedProps.editor.select(ids)
  }, ids)
  const backend = await canvas.locator('.kernel-presentation').getAttribute('data-presentation-backend')

  // ---- #2361: Option+Command+Down/Up crops a frame that can crop.
  await row(2).locator('.layer-name').click()
  await expect.poll(async () => (await read()).selection).toEqual([ART])
  const art = await read()
  assert.deepEqual([art.nodes[ART].w, art.nodes[ART].h], [280, 260])
  const worldKept = state => {
    for (const child of [PANEL, CHIP]) assert.deepEqual(state.nodes[child].world, art.nodes[child].world)
  }
  await press('Meta+Alt+ArrowDown')
  let after = await read()
  assert.deepEqual([after.nodes[ART].w, after.nodes[ART].h], [280, 261])
  worldKept(after)
  assert.equal(after.version, art.version + 1)
  await press('Meta+Alt+ArrowUp')
  after = await read()
  assert.deepEqual([after.nodes[ART].w, after.nodes[ART].h], [280, 260])
  // Holding the chord repeats the step; one release makes one history entry.
  await canvas.focus()
  await page.keyboard.down('Meta'); await page.keyboard.down('Alt')
  await page.keyboard.down('ArrowDown'); await page.keyboard.down('ArrowDown')
  await page.keyboard.up('ArrowDown'); await page.keyboard.up('Alt'); await page.keyboard.up('Meta')
  after = await read()
  assert.deepEqual([after.nodes[ART].w, after.nodes[ART].h], [280, 262])
  worldKept(after)
  assert.equal(after.version, art.version + 3)
  await press('Meta+Alt+ArrowUp')
  after = await read()
  assert.deepEqual([after.nodes[ART].w, after.nodes[ART].h], [280, 261])
  await press('Meta+Alt+ArrowUp')
  after = await read()
  assert.deepEqual([after.nodes[ART].w, after.nodes[ART].h], [280, 260])
  worldKept(after)

  // ---- #2361: any other selection keeps Arrange.
  await row(3).locator('.layer-name').click()
  await expect.poll(async () => (await read()).selection).toEqual([PANEL])
  const panel = await read(), above = panel.art.find(id => id !== PANEL)
  assert.deepEqual(panel.art, [PANEL, above])
  await press('Meta+Alt+ArrowUp')
  assert.deepEqual((await read()).art, [above, PANEL])
  assert.deepEqual((await read()).nodes[PANEL].world, panel.nodes[PANEL].world)
  await press('Meta+Alt+ArrowDown')
  assert.deepEqual((await read()).art, [PANEL, above])

  // ---- #2361: the Figma layout never crops with this chord.
  await press('Meta+Alt+Shift+f')
  await expect(page.locator('.editor-shell')).toHaveAttribute('data-ui-mode', 'figma')
  await select([ART])
  await expect.poll(async () => (await read()).selection).toEqual([ART])
  await press('Meta+Alt+ArrowDown')
  after = await read()
  assert.deepEqual([after.nodes[ART].w, after.nodes[ART].h], [280, 260])
  await press('Meta+Alt+Shift+s')
  await expect(page.locator('.editor-shell')).toHaveAttribute('data-ui-mode', 'sketch')

  // ---- A locked layer beside an editable one: the dimension chord and a plain
  // arrow both leave the whole selection and its history as they are.
  await canvas.evaluate((element, ids) => {
    let fiber = element[Object.keys(element).find(key => key.startsWith('__reactFiber$'))]
    while (fiber && !fiber.memoizedProps?.editor) fiber = fiber.return
    const editor = fiber.memoizedProps.editor
    editor.update([ids[0]], { locked: true }, '切换锁定')
    editor.update([ids[1]], { visible: false }, '切换隐藏')
  }, [CHIP, WASH])
  await select([PANEL, CHIP, WASH])
  await expect.poll(async () => (await read()).selection).toEqual([PANEL, CHIP, WASH])
  const mixed = await read()
  assert.deepEqual([mixed.nodes[PANEL].locked, mixed.nodes[CHIP].locked, mixed.nodes[WASH].visible], [false, true, false])
  await press('Meta+Shift+ArrowRight')
  await press('ArrowRight')
  after = await read()
  assert.deepEqual(after.nodes, mixed.nodes)
  assert.equal(after.version, mixed.version)

  // ---- A hidden layer beside an editable one is skipped: only the editable
  // layer sizes, and the step is one history entry.
  await select([PANEL, WASH])
  await expect.poll(async () => (await read()).selection).toEqual([PANEL, WASH])
  const beside = await read()
  await press('Meta+Shift+ArrowRight')
  after = await read()
  assert.equal(after.nodes[PANEL].w, beside.nodes[PANEL].w + 10)
  assert.deepEqual([after.nodes[CHIP].w, after.nodes[WASH].w], [beside.nodes[CHIP].w, beside.nodes[WASH].w])
  assert.deepEqual(after.nodes[WASH].world, beside.nodes[WASH].world)
  assert.equal(after.version, beside.version + 1)

  // ---- A plain arrow takes the move path, not the dimension path.
  await select([PANEL])
  await expect.poll(async () => (await read()).selection).toEqual([PANEL])
  const alone = await read()
  await press('ArrowRight')
  after = await read()
  assert.deepEqual(after.nodes[PANEL].world, [alone.nodes[PANEL].world[0] + 1, alone.nodes[PANEL].world[1]])
  assert.equal(after.nodes[PANEL].w, alone.nodes[PANEL].w)
  assert.equal(after.version, alone.version + 1)

  // ---- A selection with nothing editable leaves the document and its history alone.
  await select([CHIP, WASH])
  await expect.poll(async () => (await read()).selection).toEqual([CHIP, WASH])
  const frozen = await read()
  await press('Meta+Shift+ArrowRight')
  await press('ArrowLeft')
  after = await read()
  assert.deepEqual(after.nodes, frozen.nodes)
  assert.equal(after.version, frozen.version)

  console.log(JSON.stringify({ status: 'passed', backend, checks: [
    'Option+Command+Down/Up crop a croppable frame and keep child world geometry',
    'a held chord repeats and releases into one history entry',
    'Arrange bring forward / send backward stay for other selections',
    'the Figma layout does not crop with the chord',
    'a selection mixing locked and open layers stays put and makes no history',
    'a hidden layer beside an editable one is skipped',
    'a plain arrow still moves an editable selection without resizing it',
    'a selection with nothing editable makes no history',
  ] }))
})
