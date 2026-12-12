// Run against the current macOS desktop build: node frontend/design-desktop/test/sketch-zoom-steps-2451.mjs
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { forma_encode_json, initSync } from '../../design-client/src/generated/design-kernel/design_kernel.js'
import { certifiedPixels, importLocal, openBuild, withReviewWindow } from './desktop-review/window.mjs'

assert.equal(process.platform, 'darwin')
const root = fileURLToPath(new URL('../../../', import.meta.url))
const build = await openBuild(root)
const files = await mkdtemp(path.join(tmpdir(), 'futureox-sketch-zoom-2451-'))
const id = n => 'a2451000-0000-4000-a000-' + String(n).padStart(12, '0')
const frame = id(1), leaf = id(2), pageId = id(10)
const rectangle = (serial, name, kind, x, y, width, height, color) => ({
  id: id(serial), name, kind, width, height, transform: [1, 0, 0, 1, x, y], children: [],
  visible: true, locked: false, opacity: 1, blend: 'normal', clip: kind === 'frame', mask: false, effects: [],
  fills: [{ id: id(serial + 100), kind: 'solid', color, opacity: 1, visible: true, angle: 0, stops: [], fit: 'cover', blend: 'normal' }],
  strokes: [], radii: [0, 0, 0, 0], smoothing: 0, points: 5, innerRadius: .45, text: '', fontSize: 20,
})
const fixture = {
  id: id(0), name: 'Sketch zoom parity', schemaVersion: 39, rasterProfile: 'analytic',
  pages: [{ id: pageId, name: 'Zoom', background: '#ffffff', children: [frame] }],
  nodes: {
    [frame]: { ...rectangle(1, 'Container', 'frame', 30, 40, 830, 460, '#d1e3e9'), children: [leaf] },
    [leaf]: rectangle(2, 'Zoom specimen', 'rectangle', 70, 48, 620, 84, '#236b91'),
  },
}

const state = canvas => canvas.evaluate(element => {
  let fiber = element[Object.keys(element).find(key => key.startsWith('__reactFiber$'))]
  while (fiber && !fiber.memoizedProps?.editor) fiber = fiber.return
  const editor = fiber.memoizedProps.editor
  const view = editor.effectiveView()
  return { view, centered: { x: (element.clientWidth / 2 - view.x) / view.zoom, y: (element.clientHeight / 2 - view.y) / view.zoom },
    selection: editor.state.selection, rectangle: editor.authoredDocument.nodes[editor.state.selection[0]]?.transform }
})
const menuAction = (app, direction) => app.evaluate(({ Menu, BrowserWindow }, direction) => {
  const view = Menu.getApplicationMenu().items.find(item => /^(View|视图)$/.test(item.label))
  const label = direction === 1 ? /^(Zoom In|放大)$/ : /^(Zoom Out|缩小)$/
  const item = view.submenu.items.find(item => label.test(item.label))
  if (!item || !BrowserWindow.getAllWindows()[0].isVisible()) throw Error('Native zoom menu action is unavailable')
  item.click(item, BrowserWindow.getAllWindows()[0])
}, direction)

function exactAnchor(before, after) {
  assert.ok(Math.abs(after.centered.x - before.centered.x) < 1e-7)
  assert.ok(Math.abs(after.centered.y - before.centered.y) < 1e-7)
  assert.deepEqual(after.selection, before.selection)
  assert.deepEqual(after.rectangle, before.rectangle)
}

try {
  initSync({ module: await readFile(path.join(root, 'frontend/design-client/public/kernel/design_kernel_bg.wasm')) })
  const source = path.join(files, 'Zoom parity.fd')
  await writeFile(source, new Uint8Array(forma_encode_json(JSON.stringify(fixture))))
  const sketch = await withReviewWindow(build, { timeoutMs: 100000 }, async window => {
    const { page, app, expect } = window
    const { canvas } = await importLocal(window, source, 'Zoom parity.fd', 'Sketch')
    await certifiedPixels(canvas, page)
    const outer = page.getByTestId('layer-' + frame)
    if (!await page.getByTestId('layer-' + leaf).isVisible()) {
      await outer.click()
      await outer.press('ArrowRight')
    }
    await page.getByTestId('layer-' + leaf).click()
    await canvas.focus()
    await page.keyboard.press('Meta+0')
    await expect.poll(async () => (await state(canvas)).view.zoom).toBe(1)
    const actual = await state(canvas)
    assert.deepEqual(actual.selection, [leaf])
    await menuAction(app, 1)
    await expect.poll(async () => (await state(canvas)).view.zoom).toBe(2)
    exactAnchor(actual, await state(canvas))
    await page.getByTestId('zoom-readout').click()
    await page.locator('.view-menu-body .zoom-steps').getByRole('button', { name: '−', exact: true }).click()
    await expect.poll(async () => (await state(canvas)).view.zoom).toBe(1)
    await expect(page.locator('.view-menu[open]')).toHaveCount(0)
    exactAnchor(actual, await state(canvas))
    await page.keyboard.press('Meta+Equal')
    await expect.poll(async () => (await state(canvas)).view.zoom).toBe(2)
    await page.keyboard.press('Meta+Minus')
    await expect.poll(async () => (await state(canvas)).view.zoom).toBe(1)
    exactAnchor(actual, await state(canvas))

    await page.keyboard.press('Meta+2')
    const fitted = await state(canvas)
    assert.ok(fitted.view.zoom > 1.25 && fitted.view.zoom < 1.5, `Unexpected fit fixture: ${fitted.view.zoom}`)
    await page.keyboard.press('Meta+Equal')
    await expect.poll(async () => (await state(canvas)).view.zoom).toBe(3)
    exactAnchor(fitted, await state(canvas))
    await menuAction(app, -1)
    await expect.poll(async () => (await state(canvas)).view.zoom).toBe(2)
    exactAnchor(fitted, await state(canvas))
    await canvas.focus()
    await page.keyboard.press('Meta+2')
    const fittedAgain = await state(canvas)
    assert.equal(fittedAgain.view.zoom, fitted.view.zoom)
    await page.keyboard.press('Meta+Minus')
    await expect.poll(async () => (await state(canvas)).view.zoom).toBe(1)
    exactAnchor(fittedAgain, await state(canvas))
    await certifiedPixels(canvas, page)
    return { nativeMenuStep: true, keyboardStep: true, zoomPopupStep: true,
      fittedPercent: fitted.view.zoom * 100, fittedNext: 300, fittedNextThenPrevious: 200,
      directPrevious: 100, viewportCenterPreserved: true, nestedSelectionPreserved: true }
  })
  const figma = await withReviewWindow(build, { timeoutMs: 60000 }, async window => {
    const { page, expect } = window
    const { canvas } = await importLocal(window, source, 'Zoom parity.fd', 'Figma')
    await canvas.focus()
    await page.keyboard.press('Meta+0')
    await page.keyboard.press('Meta+Equal')
    await expect.poll(async () => (await state(canvas)).view.zoom).toBe(1.25)
    await certifiedPixels(canvas, page)
    return { figmaStep: 125 }
  })
  const result = { ...sketch, figma: figma.figmaStep }
  if (process.argv[2]) await writeFile(process.argv[2], JSON.stringify(result, null, 2))
  console.log(JSON.stringify(result))
} finally {
  await rm(files, { recursive: true, force: true })
}
