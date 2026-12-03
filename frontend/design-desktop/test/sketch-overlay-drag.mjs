import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

const { unzipSync, strFromU8 } = createRequire(new URL('../../design-client/package.json', import.meta.url))('fflate')

export async function exportSketch(app, page, filename) {
  const downloaded = app.evaluate(({ BrowserWindow }, file) => new Promise((resolve, reject) => {
    const session = BrowserWindow.getAllWindows()[0].webContents.session
    const timer = setTimeout(() => reject(Error('Timed out waiting for .sketch export')), 60000)
    session.once('will-download', (_, item) => {
      item.setSavePath(file)
      item.once('done', (_, status) => {
        clearTimeout(timer)
        if (status === 'completed') resolve(status)
        else reject(Error('Sketch export ' + status))
      })
    })
  }), filename)
  await page.locator('.editor-header button.brand').click()
  await page.getByRole('button', { name: /导出 Sketch（兼容格式）|Export Sketch \(compatibility\)/ }).click()
  await downloaded
}

// Shared by the authored-document and imported-document Electron checks.
export async function exerciseOverlayDrag({ app, page, expect, scratch, width, initial }) {
  const popup = page.locator('.sketch-prototype-popup'), canvas = page.getByTestId('canvas')
  const card = canvas.getByTestId('sketch-overlay-preview')
  await popup.getByTestId('overlay-link-options').click()
  const x = popup.getByLabel(/^(水平|Horizontal)$/), y = popup.getByLabel(/^(垂直|Vertical)$/)
  const offset = async ([dx, dy]) => {
    await expect(x).toHaveValue(String(dx))
    await expect(y).toHaveValue(String(dy))
  }
  await offset(initial)
  await canvas.focus()
  await page.keyboard.press('Meta+1')
  await expect(card.locator('img')).toBeVisible({ timeout: 60000 })
  await card.hover()
  const box = await card.boundingBox()
  const scale = box.width / width, dx = Math.round(29 * scale), dy = Math.round(18 * scale)
  const drag = async cancel => {
    const start = [Math.round(box.x + box.width * .4), Math.round(box.y + box.height * .4)]
    await page.mouse.move(...start)
    await page.mouse.down()
    await page.mouse.move(start[0] + dx, start[1] + dy, { steps: 5 })
    await expect.poll(async () => (await card.boundingBox()).x - box.x).toBeGreaterThan(dx / 2)
    if (cancel) await page.keyboard.press('Escape')
    await page.mouse.up()
  }
  await drag(true)
  await offset(initial)
  await expect.poll(async () => (await card.boundingBox()).x).toBeCloseTo(box.x, 1)
  await drag(false)
  const moved = [initial[0] + Math.round(dx / scale), initial[1] + Math.round(dy / scale)]
  await offset(moved)
  const output = path.join(scratch.root, 'Drag.sketch')
  await exportSketch(app, page, output)
  const files = unzipSync(await readFile(output))
  const descendants = layers => layers.flatMap(layer => [layer, ...descendants(layer.layers ?? [])])
  const routes = Object.keys(files).filter(key => key.startsWith('pages/') && key.endsWith('.json'))
    .flatMap(key => descendants(JSON.parse(strFromU8(files[key])).layers))
  assert(routes.some(layer => layer.flow?.overlaySettings?.offset === '{' + moved.join(', ') + '}'),
    'Export should contain the dragged link position')
  await canvas.focus(); await page.keyboard.press('Meta+z')
  await offset(initial)
  await popup.getByTestId('overlay-back').click()
  console.log('PASS cancel, drag, export and single undo of the on-canvas overlay position')
}
