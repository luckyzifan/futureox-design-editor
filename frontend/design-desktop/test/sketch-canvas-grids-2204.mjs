// Run with the current macOS desktop build.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { forma_decode_json, forma_encode_json, initSync, VectorEngine } from '../../design-client/src/generated/design-kernel/design_kernel.js'
import { certifiedPixels, importLocal, openBuild, withReviewWindow } from './desktop-review/window.mjs'

assert.equal(process.platform, 'darwin')
const root = fileURLToPath(new URL('../../../', import.meta.url))
const files = await mkdtemp(path.join(tmpdir(), 'futureox-sketch-grids-2204-'))
const build = await openBuild(root)
const uuid = serial => 'a2204000-0000-4000-a000-' + String(serial).padStart(12, '0')
const pageA = uuid(10), pageB = uuid(11), mark = uuid(1), frame = uuid(2), child = uuid(3)
const box = (id, kind, name, x, y, width, height, color) => ({
  id, kind, name, width, height, transform: [1, 0, 0, 1, x, y], children: [],
  visible: true, locked: false, opacity: 1, blend: 'normal',
  fills: [{ id: uuid(101), kind: 'solid', color, opacity: 1, visible: true, angle: 0, stops: [], fit: 'cover', blend: 'normal' }],
  strokes: [], effects: [], radii: [0, 0, 0, 0], smoothing: 0, clip: kind === 'frame', mask: false,
  points: 5, innerRadius: .45, text: '', fontSize: 16,
})
const seed = {
  schemaVersion: 39, rasterProfile: 'analytic', id: uuid(0), name: 'Canvas guides',
  pages: [
    { id: pageA, name: 'Page guides', background: '#ffffff', children: [mark] },
    { id: pageB, name: 'Frame guides', background: '#ffffff', children: [frame] },
  ],
  nodes: {
    [mark]: box(mark, 'rectangle', 'Proof rectangle', 70, 100, 94, 82, '#bb5070'),
    [frame]: { ...box(frame, 'frame', 'Settings frame', 65, 60, 420, 280, '#c6e1e4'), children: [child] },
    [child]: box(child, 'rectangle', 'Frame content', 30, 45, 110, 84, '#374f78'),
  },
}
const state = canvas => canvas.evaluate(element => {
  let owner = element[Object.keys(element).find(key => key.startsWith('__reactFiber$'))]
  while (owner && !owner.memoizedProps?.editor) owner = owner.return
  const editor = owner.memoizedProps.editor
  return { doc: editor.authoredDocument, page: editor.state.page, selection: editor.state.selection,
    view: editor.effectiveView(), grid: editor.state.grid, layout: editor.state.showAuthoredLayout,
    rulers: editor.state.rulers, minimap: editor.state.showOverview }
})
const gridValues = snapshot => snapshot.doc.designSystem?.sketchContainers?.sketchCanvasGrids
const frameGrid = (canvas, id, kind) => canvas.locator(`[data-sketch-${kind}-grid="${id}"]`)
const button = (loc, name) => loc.getByRole('button', { name })
const apply = loc => button(loc, /^(Apply|应用)$/).click()
const field = (loc, name) => loc.locator(`input[name="${name}"]`)
const saveDefault = loc => button(loc, /^(Make default settings|设为默认设置)$/).click()
const menuAction = (app, key) => app.evaluate(({ Menu, BrowserWindow }, key) => {
  const items = Menu.getApplicationMenu().items
  const view = items.find(item => /^(View|视图)$/.test(item.label))
  const group = view?.submenu?.items.find(item => /^(Canvas Display|画布显示)$/.test(item.label))
  const item = group?.submenu?.items.find(item => item.accelerator === key || item.label === key)
  if (!item) throw Error('Missing Sketch Canvas Display action')
  const window = BrowserWindow.getAllWindows()[0]
  if (!window.isVisible()) throw Error('Expected a real desktop window')
  item.click(item, window)
}, key)

function exactPng(doc, pageId) {
  const renderer = new VectorEngine()
  try {
    renderer.load_document(JSON.stringify(doc))
    return Buffer.from(renderer.render_png(JSON.stringify({
      pageId, width: 560, height: 360, view: { x: 0, y: 0, zoom: 1 }, rasterProfile: 'analytic',
      grid: false, transparent: true,
    })))
  } finally { renderer.free() }
}

try {
  initSync({ module: await readFile(path.join(root, 'frontend/design-client/public/kernel/design_kernel_bg.wasm')) })
  const fixture = path.join(files, 'Canvas guides.fd')
  await writeFile(fixture, new Uint8Array(forma_encode_json(JSON.stringify(seed))))
  const savedFile = path.join(files, 'Saved canvas guides.fd')
  const evidence = await withReviewWindow(build, { timeoutMs: 170_000 }, async window => {
    const { page, app, expect } = window
    const { canvas } = await importLocal(window, fixture, 'Canvas guides.fd', 'Sketch')
    const original = await state(canvas)
    assert.equal(original.page, pageA)
    assert.deepEqual(original.selection, [])
    const staticPixels = await certifiedPixels(canvas, page)
    const pngA = exactPng(original.doc, pageA), pngB = exactPng(original.doc, pageB)
    const grid = page.getByTestId('sketch-grid-settings'), layout = page.getByTestId('sketch-layout-settings')
    await canvas.focus()
    await page.keyboard.press('Control+Meta+g')
    await expect(grid).toBeVisible()
    await expect(field(grid, 'blockSize')).toBeFocused()
    await field(grid, 'blockSize').fill('18')
    await field(grid, 'thickEvery').fill('4')
    await field(grid, 'light').fill('#5268a1')
    await field(grid, 'dark').fill('#9daedd')
    await saveDefault(grid)
    await expect(grid.getByRole('status')).toHaveText(/Default settings saved|已保存默认设置/)
    await apply(grid)
    const pageSquare = frameGrid(canvas, pageA, 'regular')
    await expect(pageSquare).toHaveAttribute('data-block-size', '18')
    await expect(pageSquare).toHaveAttribute('data-thick-every', '4')
    await expect(pageSquare.locator('pattern').first()).toHaveAttribute('width', '18')
    await expect(pageSquare.locator('pattern').nth(1)).toHaveAttribute('width', '72')
    await expect(pageSquare.locator('path').first()).toHaveAttribute('stroke', '#5268a1')
    const first = gridValues(await state(canvas))[pageA].square
    assert.deepEqual(first, { blockSize: 18, thickEvery: 4, light: '#5268a1', dark: '#9daedd' })

    await canvas.focus()
    await page.keyboard.press('Control+Meta+l')
    await expect(layout).toBeVisible()
    await field(layout, 'columns').fill('4')
    await field(layout, 'gutterWidth').fill('12')
    await field(layout, 'totalWidth').fill('280')
    await expect(field(layout, 'columnWidth')).toHaveValue('58')
    await expect(layout.getByRole('checkbox', { name: /^(Gutter on outside|外侧槽宽)$/ })).toBeChecked()
    await button(layout, /^(Center|居中)$/).click()
    await layout.getByRole('checkbox', { name: /^(Rows|行)$/ }).check()
    await field(layout, 'rowHeight').fill('32')
    await field(layout, 'gutterHeight').fill('8')
    await layout.getByRole('checkbox', { name: /^(Draw all horizontal lines|绘制所有水平线)$/ }).check()
    await layout.getByRole('radio', { name: /^(Stroke outline|描边轮廓)$/ }).check()
    const expectedCenter = await canvas.evaluate((element, view) => (element.clientWidth / 2 - view.x) / view.zoom - 140, original.view)
    await saveDefault(layout)
    await apply(layout)
    const pageLayout = frameGrid(canvas, pageA, 'layout')
    await expect(pageLayout).toHaveAttribute('data-grid-style', 'outline')
    await expect(pageLayout).toHaveAttribute('data-outside-gutter', 'true')
    await expect(pageLayout.locator('[data-sketch-layout-column]')).toHaveCount(4)
    await expect(pageLayout.locator('[data-sketch-layout-column]').first()).toHaveAttribute('width', '58')
    await expect(pageLayout.locator('pattern')).toHaveAttribute('height', '40')
    assert.ok(Math.abs(Number(await pageLayout.getAttribute('data-layout-offset')) - expectedCenter) < 1)
    const native = await certifiedPixels(canvas, page)
    assert.deepEqual(native, staticPixels)
    assert.deepEqual(exactPng((await state(canvas)).doc, pageA), pngA)

    await page.getByTestId('zoom-readout').click()
    const viewMenu = page.locator('.view-menu-body')
    assert.equal((await viewMenu.locator('label').filter({ hasText: /标尺与参考线|Rulers/i }).locator('kbd').innerText()).replace(/\s/g, ''), '⌃R')
    assert.equal((await viewMenu.locator('label').filter({ hasText: /显示网格|Show grid/i }).locator('kbd').innerText()).replace(/\s/g, ''), '⌃G')
    await button(viewMenu, /^(Grid settings…|网格设置…)/).click()
    await expect(grid).toBeVisible()
    await button(grid, /^(Cancel|取消)$/).click()
    await page.getByTestId('zoom-readout').click()
    await button(viewMenu, /^(Layout settings…|布局设置…)/).click()
    await expect(layout).toBeVisible()
    await button(layout, /^(Cancel|取消)$/).click()

    await menuAction(app, 'Control+R')
    await expect.poll(async () => (await state(canvas)).rulers).toBe(true)
    await menuAction(app, 'Control+M')
    await expect.poll(async () => (await state(canvas)).minimap).toBe(true)
    await menuAction(app, 'Control+G')
    await expect(pageSquare).toHaveCount(0)
    await menuAction(app, 'Control+G')
    await expect(pageSquare).toBeVisible()
    await menuAction(app, 'Control+L')
    await expect(pageLayout).toHaveCount(0)
    await menuAction(app, 'Control+L')
    await expect(pageLayout).toBeVisible()
    const hideAll = await app.evaluate(({ Menu }) => {
      const view = Menu.getApplicationMenu().items.find(item => /^(View|视图)$/.test(item.label))
      return view.submenu.items.find(item => /^(Canvas Display|画布显示)$/.test(item.label)).submenu.items
        .find(item => /^(Hide All Grids and Layouts|隐藏所有网格和布局)$/.test(item.label)).label
    })
    await menuAction(app, hideAll)
    await expect(pageSquare).toHaveCount(0)
    await expect(pageLayout).toHaveCount(0)

    const switchPage = async name => {
      const row = page.getByRole('button', { name, exact: true })
      if (!await row.isVisible()) await page.getByTestId('sketch-pages-toggle').click()
      await row.click()
    }
    await switchPage('Frame guides')
    await page.getByTestId('layer-' + frame).click()
    await menuAction(app, 'Control+Command+G')
    await expect(grid.getByText('Settings frame', { exact: true })).toBeVisible()
    await expect(field(grid, 'blockSize')).toHaveValue('18')
    await field(grid, 'blockSize').fill('24')
    await field(grid, 'thickEvery').fill('6')
    await apply(grid)
    await expect(frameGrid(canvas, frame, 'regular')).toHaveAttribute('data-block-size', '24')
    await menuAction(app, 'Control+Command+L')
    await expect(layout.getByText('Settings frame', { exact: true })).toBeVisible()
    await expect(field(layout, 'columns')).toHaveValue('4')
    await field(layout, 'columns').fill('6')
    await field(layout, 'gutterWidth').fill('10')
    await field(layout, 'totalWidth').fill('300')
    await button(layout, /^(Center|居中)$/).click()
    await expect(field(layout, 'offset')).toHaveValue('60')
    await expect(field(layout, 'columnWidth')).toHaveValue('40')
    await layout.getByRole('radio', { name: /^(Fill grid|填充网格)$/ }).check()
    await apply(layout)
    const scopedLayout = frameGrid(canvas, frame, 'layout')
    await expect(scopedLayout).toHaveAttribute('data-layout-total-width', '300')
    await expect(scopedLayout.locator('[data-sketch-layout-column]').first()).toHaveAttribute('x', '65')
    await expect(scopedLayout.locator('[data-sketch-layout-column]').first()).toHaveAttribute('fill-opacity', '0.14')
    assert.deepEqual(exactPng((await state(canvas)).doc, pageB), pngB)

    await canvas.focus()
    await page.keyboard.press('Meta+z')
    await expect(scopedLayout).toHaveCount(0)
    assert.equal(gridValues(await state(canvas))[frame].layout, undefined)
    await page.keyboard.press('Meta+Shift+z')
    await expect(scopedLayout).toHaveAttribute('data-layout-total-width', '300')
    const final = await state(canvas)
    assert.deepEqual(final.doc.nodes, original.doc.nodes)
    assert.deepEqual(gridValues(final)[pageA].square, first)
    await app.evaluate(({ dialog }, filePath) => {
      const original = dialog.showSaveDialog
      dialog.showSaveDialog = async () => {
        dialog.showSaveDialog = original
        return { canceled: false, filePath }
      }
    }, savedFile)
    await page.keyboard.press('Meta+Alt+Shift+s')
    await expect.poll(async () => (await readFile(savedFile).catch(() => Buffer.alloc(0))).length).toBeGreaterThan(0)
    const reopened = JSON.parse(forma_decode_json(await readFile(savedFile)))
    assert.deepEqual(gridValues({doc: reopened}), gridValues(final))
    return { physicalShortcuts: true, nativeMenu: true, zoomMenu: true, pageSettings: true, frameSettings: true,
      preciseGeometry: true, defaultSettings: true, staticGpuPixelsExact: true, exactPng: true, history: true, fdRoundtrip: true }
  })
  const reopen = await withReviewWindow(build, { timeoutMs: 75000 }, async window => {
    const { page, expect } = window
    const { canvas } = await importLocal(window, savedFile, 'Saved canvas guides.fd', 'Sketch')
    await page.getByTestId('canvas').focus()
    await page.keyboard.press('Control+Meta+g')
    await expect(field(page.getByTestId('sketch-grid-settings'), 'blockSize')).toHaveValue('18')
    assert.equal(gridValues(await state(canvas))[frame].layout.offset, 60)
    return { reopenedPageAndFrame: true }
  })
  const negative = await withReviewWindow(build, { timeoutMs: 60000 }, async window => {
    const { page, expect } = window
    const { canvas } = await importLocal(window, savedFile, 'Saved canvas guides.fd', 'Figma')
    await canvas.focus()
    await page.keyboard.press('Control+Meta+g')
    await expect(page.getByTestId('sketch-grid-settings')).toHaveCount(0)
    await expect(canvas.getByTestId('sketch-canvas-guides')).toHaveCount(0)
    return { figmaControl: true }
  })
  const result = { ...evidence, ...reopen, ...negative }
  if (process.argv[2]) await writeFile(process.argv[2], JSON.stringify(result, null, 2))
  console.log(JSON.stringify(result))
} finally {
  await rm(files, { recursive: true, force: true })
}
