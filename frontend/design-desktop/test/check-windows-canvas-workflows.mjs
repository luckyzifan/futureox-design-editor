// Windows Electron acceptance on scratch copies. Only the UI edits the document.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { dismissImportNotice, expand, revealLayer } from './desktop-review/gestures.mjs'
import { importLocal, openBuild, withReviewWindow, exactFrame } from './desktop-review/window.mjs'

if (process.platform !== 'win32') throw Error('Windows desktop required')
const root = fileURLToPath(new URL('../../../', import.meta.url))
const build = await openBuild(root)
const fixture = fileURLToPath(new URL('../../../testing/fixtures/user-regression-20261109/117.sketch', import.meta.url))

async function review(run) {
  const result = await withReviewWindow(build, {
    timeoutMs: 270_000, closeUnsavedDraft: true, offscreen: true, cpuOnly: false,
  }, async host => {
    const { page, app, expect } = host
    await app.evaluate(({ clipboard }) => {
      let items = []
      clipboard.write = async next => { items = next }
      clipboard.read = async () => items
    })
    const canvas = page.getByTestId('canvas').first()
    const press = async combo => {
      await page.keyboard.press(combo)
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
    }
    const command = id => page.locator('[data-menu-command="' + id + '"]')
    const menu = origin => page.locator('[role=menu][data-menu-origin="' + origin + '"]')
    const state = () => canvas.evaluate(element => {
      let owner = element[Object.keys(element).find(k => k.startsWith('__reactFiber$'))]
      while (owner && !owner.memoizedProps?.editor) owner = owner.return
      const editor = owner.memoizedProps.editor
      const { selection, doc, page, tool, version } = editor.state
      const target = doc.nodes[selection[0]]
      const parents = editor.parentMap(doc)
      const seen = new Set()
      let depth = 0, broken = false
      function visit(id, level, parent) {
        if (!doc.nodes[id] || seen.has(id) || (parent && parents.get(id) !== parent)) { broken = true; return }
        seen.add(id)
        depth = Math.max(level, depth)
        for (const child of doc.nodes[id].children) visit(child, level + 1, id)
      }
      const roots = doc.pages.find(p => p.id === page).children
      for (const id of roots) visit(id, 1)
      return {
        tool, version, pencilWidth: editor.state.pencil.width, broken, depth, count: seen.size, roots: roots.length,
        selected: selection.length, kind: target?.kind, children: target?.children.length,
        visible: target?.visible, locked: target?.locked, layout: target?.layout?.mode,
        id: target?.id, parent: parents.get(target?.id), transform: target?.transform,
        width: target?.width, height: target?.height, clips: doc.animations?.length ?? 0,
        duration: doc.animations?.at(-1)?.durationMs,
        tracksSelection: selection.length > 0 && doc.animations?.some(c => selection.every(id => c.tracks.some(t => t.nodeId === id))),
        points: target?.network?.vertices?.length,
      }
    })
    const verify = (message, test) => expect.poll(async () => {
      const s = await state()
      return !s.broken && !!test(s)
    }, { message, timeout: 12000 }).toBe(true)
    const readyAfterImport = async () => {
      await page.locator('.layer-list [data-layer-id]').first().waitFor({ timeout: 60000 })
      await dismissImportNotice(page)
      await canvas.focus()
      await press('Shift+1')
      await exactFrame(page, { timeoutMs: 60000 })
    }
    return run({ ...host, command, menu, state, verify, canvas, press, readyAfterImport })
  })
  console.log(JSON.stringify(result))
}

async function workflows(host) {
  const { page, expect, canvas, state, press, verify, menu, command } = host
  await page.locator('.local-home').getByRole('button', { name: 'Figma', exact: true }).click()
  await page.getByTestId('home-new-design').click()
  await page.locator('.kernel-presentation[data-presentation-ready=true]').first().waitFor({ timeout: 60000 })
  await exactFrame(page, { timeoutMs: 60000 })
  const mouse = page.mouse
  const area = await canvas.boundingBox()
  const move = (x, y, steps = 1) => mouse.move(area.x + x, area.y + y, { steps })
  const draw = async (tool, x, y, w, h) => {
    await canvas.focus()
    await press(tool)
    await move(x, y)
    await mouse.down()
    try { await move(x + w, y + h, 9) }
    finally { await mouse.up() }
  }
  const stroke = async cancel => {
    await canvas.focus()
    await press('Shift+p')
    await verify('pencil active', s => s.tool === 'pencil' && s.pencilWidth === 2)
    await expect(page.locator('.properties-workspace [data-pencil-inspector]')).toBeVisible()
    await expect(canvas.locator('.pencil-controls')).toHaveCount(0)
    await move(125, 98)
    await mouse.down()
    try {
      for (let i = 1; i <= 35; i++) await move(125 + i * 6, 98 + Math.sin(i / 5) * 39)
      if (cancel) await press('Escape')
    } finally { await mouse.up() }
  }
  await stroke(true)
  await verify('cancel does not create a stroke', s => s.count === 0)
  await stroke(false)
  await verify('pencil creates a single vector', s => s.count === 1)
  await press('v')
  await press('Control+a')
  const line = await state()
  assert.ok(line.points >= 2)
  assert.equal(line.kind, 'vector')
  await press('Control+z')
  await verify('undo stroke', s => s.count === 0)
  // Sample the live angle before release, including a reversal and 15-degree snapping.
  await draw('r', 205, 170, 210, 108)
  await verify('rotation fixture', s => s.kind === 'rectangle')
  const start = await state()
  const point = await canvas.evaluate(el => {
    const rect = el.querySelector('[data-testid=canvas-selection-outline]').getBoundingClientRect()
    const handles = el.querySelectorAll('[data-testid^="rotate-corner-"]')
    for (const handle of handles) {
      const [outer, , , notch] = handle.points
      const p = new DOMPoint((outer.x + notch.x) / 2, (outer.y + notch.y) / 2).matrixTransform(handle.getScreenCTM())
      if (document.elementFromPoint(p.x, p.y) === handle)
        return { x: p.x, y: p.y, cx: rect.left + rect.width / 2, cy: rect.top + rect.height / 2 }
    }
    throw Error('No unobstructed rotation handle')
  })
  const rotate = async (angles, snap) => {
    const { x, y, cx, cy } = point
    const live = page.getByTestId('rotation-feedback')
    await mouse.move(x, y)
    if (snap) await page.keyboard.down('Shift')
    await mouse.down()
    try {
      for (const degrees of angles) {
        const angle = degrees * Math.PI / 180
        await mouse.move(cx + (x - cx) * Math.cos(angle) - (y - cy) * Math.sin(angle),
          cy + (y - cy) * Math.cos(angle) + (x - cx) * Math.sin(angle), { steps: 7 })
        const expected = snap ? 15 * Math.round(degrees / 15) : degrees
        await expect.poll(async () => {
          const text = (await live.textContent()).replace('°', '').replace('−', '-')
          return Math.abs(Number(text) + expected)
        }, { message: 'live angle at ' + degrees }).toBeLessThan(1.5)
      }
    } finally {
      await mouse.up()
      if (snap) await page.keyboard.up('Shift')
    }
    const final = angles.at(-1)
    const expected = snap ? 15 * Math.round(final / 15) : final
    await verify('released angle matches preview', s =>
      Math.abs(Math.atan2(s.transform[1], s.transform[0]) * 180 / Math.PI - expected) < 1.5)
    await press('Control+z')
    await verify('restore original transform', s => JSON.stringify(s.transform) === JSON.stringify(start.transform))
  }
  await rotate([12, 36, 65, 29, -18], false)
  await rotate([13, 31, 44], true)
  await press('Control+z')
  await verify('remove rotation fixture', s => s.count === 0)
  await draw('f', 92, 98, 382, 280)
  await verify('frame', s => s.kind === 'frame' && s.count === 1)
  await draw('r', 151, 161, 120, 70)
  await verify('nested rectangle', s => s.kind === 'rectangle' && s.count === 2 && s.roots === 1)
  const child = await state()
  const selectFrame = async () => {
    const frame = page.getByTestId('layer-' + child.parent)
    await frame.click()
    await verify('owner frame', s => s.kind === 'frame' && s.children === 1)
    await canvas.focus()
  }
  await selectFrame()
  const original = await state()
  const fit = () => verify('resize frame to fit its child', s =>
    Math.abs(s.width - child.width) < 1 && Math.abs(s.height - child.height) < 1)
  const undoFit = async () => {
    await canvas.focus()
    await press('Control+z')
    await verify('restore frame bounds', s => s.width === original.width && s.height === original.height)
  }
  await press('Control+Alt+Shift+r')
  await fit()
  await undoFit()
  await move(340, 256)
  await exactFrame(page, { timeoutMs: 60000 })
  await mouse.click(area.x + 340, area.y + 256, { button: 'right' })
  await expect(menu('canvas')).toBeVisible()
  await menu('canvas').locator('[data-menu-group="layout-options"]').hover()
  await expect(command('fit-frame-content')).toBeVisible()
  await command('fit-frame-content').click()
  await fit()
  await undoFit()
  await selectFrame()
  await press('Shift+a')
  await verify('add layout', s => s.layout && s.layout !== 'none')
  const frame = page.getByTestId('layer-' + child.parent)
  await frame.click({ button: 'right' })
  await menu('layers').locator('[data-menu-group="layout-options"]').click()
  await command('remove-all-auto-layout').click()
  await verify('remove layout', s => !s.layout || s.layout === 'none')
  await canvas.focus()
  await press('Control+z')
  await verify('undo layout removal', s => s.layout && s.layout !== 'none')
  await press('Control+z')
  await verify('undo layout', s => s.width === original.width && s.height === original.height)
  await exactFrame(page, { timeoutMs: 60000 })
  await mouse.click(area.x + 340, area.y + 256, { button: 'right' })
  await command('add-motion').click()
  await verify('open animation for selected frame', s => s.tracksSelection && s.clips === 1 && s.duration === 2000)
  await expect(page.getByTestId('animation-dock')).toBeVisible()
  const fold = page.getByTestId('motion-collapse')
  await fold.click()
  await frame.click({ button: 'right' })
  await command('add-motion').click()
  await expect(fold).toHaveAttribute('aria-expanded', 'true')
  await verify('reopen without duplicating clip', s => s.tracksSelection && s.clips === 1)
  return { scenario: 'canvas', rotation: true, pencil: true, fit: true, layout: true, motion: true }
}


async function nested(host) {
  const { page, expect, canvas, command, menu, state, verify, press, readyAfterImport } = host
  await importLocal(host, fixture, '复制文件 117.sketch', 'Figma')
  await readyAfterImport()
  const initial = await state()
  assert.equal(initial.broken, false)
  assert.ok(initial.depth >= 4 && initial.count > 100)
  const checkHierarchy = async copies => {
    const valid = await canvas.evaluate((el, copies) => {
      let owner = el[Object.keys(el).find(k => k.startsWith('__reactFiber$'))]
      while (owner && !owner.memoizedProps?.editor) owner = owner.return
      const { doc, page } = owner.memoizedProps.editor.state
      const roots = doc.pages.find(p => p.id === page).children
      function shape(id, root = false) {
        const n = doc.nodes[id]
        return [n.kind, n.width, n.height, n.visible, n.locked, root ? null : n.transform,
          n.children.map(child => shape(child))]
      }
      const source = JSON.stringify(shape(roots[0], true))
      return roots.length === copies && roots.every(id => JSON.stringify(shape(id, true)) === source)
    }, copies)
    assert.ok(valid, 'every copied subtree keeps shape, sibling order and local geometry')
  }
  const openLeaf = async () => {
    const group = await expand(page, '117', '组合 36', '组合 18')
    const row = await revealLayer(page, '椭圆 39', { after: group, level: 4 })
    await row.click()
    await expect(row).toHaveAttribute('aria-selected', 'true')
    return row
  }
  let row = await openLeaf()
  const original = await state()
  const restored = () => verify('restore the original child and its direct parent', s =>
    s.id === original.id && s.parent === original.parent && s.count === initial.count &&
    s.visible === original.visible && s.locked === original.locked)
  const undo = async () => {
    await canvas.focus()
    await press('Control+z')
    await restored()
  }
  await canvas.focus()
  await press('ArrowRight')
  await verify('move the selected leaf', s => s.id === original.id && s.parent === original.parent &&
    s.transform.some((n, i) => n !== original.transform[i]))
  await undo()
  await verify('restore leaf geometry', s => JSON.stringify(s.transform) === JSON.stringify(original.transform))
  await row.click({ button: 'right' })
  await expect(menu('layers')).toBeVisible()
  await expect(command('add-motion')).toBeEnabled()
  await menu('layers').locator('[data-menu-group="layout-options"]').click()
  await expect(command('fit-frame-content')).toBeDisabled()
  await press('Escape')
  await command('add-motion').click()
  await expect(page.getByTestId('animation-dock')).toBeVisible()
  await verify('tracks the right-clicked leaf', s => s.tracksSelection && s.clips === initial.clips + 1)
  await page.locator('[data-testid=animation-dock] .animation-heading > button:last-child').click()
  await expect(page.getByTestId('animation-dock')).toBeHidden()
  await undo()
  await verify('undo removes only the animation', s => s.clips === initial.clips)
  for (const [commandId, property] of [['hide-selection', 'visible'], ['lock-selection', 'locked']]) {
    row = await openLeaf()
    await row.click({ button: 'right' })
    await command(commandId).click()
    await verify(commandId, s => s[property] !== original[property])
    await undo()
  }
  for (const combo of ['Control+d', 'Control+v']) {
    await openLeaf()
    await canvas.focus()
    if (combo === 'Control+v') await press('Control+c')
    await press(combo)
    await verify('copy leaf with the same parent', s => s.selected === 1 && s.id !== original.id &&
      s.count === initial.count + 1 && s.parent === original.parent && s.kind === original.kind)
    await undo()
  }
  await openLeaf()
  await canvas.focus()
  await press('Shift+a')
  await verify('wrap selected leaf in auto layout', s => s.count === initial.count + 1 &&
    s.children === 1 && s.layout && s.layout !== 'none')
  await undo()
  await press('Escape')
  await press('Control+a')
  await verify('select page roots', s => s.selected === initial.roots)
  await press('Control+d')
  await verify('duplicate complete imported hierarchy', s => s.count === initial.count * 2 &&
    s.roots === initial.roots * 2 && s.depth === initial.depth)
  await checkHierarchy(2)
  await press('Control+z')
  await verify('undo hierarchy duplication', s => s.count === initial.count && s.roots === initial.roots)
  await press('Control+Shift+z')
  await verify('redo hierarchy duplication', s => s.count === initial.count * 2)
  await checkHierarchy(2)
  await press('Control+z')
  await verify('restore hierarchy', s => s.count === initial.count)
  return { scenario: '117', nodes: initial.count, levels: initial.depth, roots: initial.roots }
}

await review(workflows)
await review(nested)
