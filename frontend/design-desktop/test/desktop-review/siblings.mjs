import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { importLocal, certifiedPixels, exactFrame } from './window.mjs'
import { expand, layer, revealLayer } from './gestures.mjs'

const source = fileURLToPath(new URL('./sibling-scene.fd', import.meta.url))
const command = process.platform === 'darwin' ? 'Meta' : 'Control'

export async function siblings(window, mode) {
  const { page, expect, app } = window
  const { canvas } = await importLocal(window, source, 'sibling-review.fd', mode)
  await expect(layer(page, 'Art')).toBeVisible()
  await canvas.focus()
  await page.keyboard.press(mode === 'Sketch' ? command + '+1' : 'Shift+1')
  const art = await expand(page, 'Art')
  const rearOptions = { level: 2, after: art }
  let rear = await revealLayer(page, 'Rear', rearOptions)
  await rear.click()
  await expect(rear).toHaveAttribute('aria-selected', 'true')
  const reference = await certifiedPixels(canvas, page)
  const box = await canvas.boundingBox()
  const [x, y, zoom] = reference.camera
  const map = (a, b) => [box.x + x + a * zoom, box.y + y + b * zoom]
  const probes = [[179, 125], [255, 188], [90, 190], [270, 228]].map(point => map(...point))
  assert.ok(probes.every(([a, b]) => a > box.x && a < box.x + box.width && b > box.y && b < box.y + box.height))
  const colors = () => app.evaluate(async ({ BrowserWindow }, points) => {
    const window = BrowserWindow.getAllWindows()[0]
    return Promise.all(points.map(async ([x, y]) => {
      const image = await window.webContents.capturePage({ x: Math.round(x), y: Math.round(y), width: 1, height: 1 })
      if (image.isEmpty()) throw Error('DESKTOP_CAPTURE_UNAVAILABLE')
      return Array.from(image.toBitmap().subarray(0, 3))
    }))
  }, probes)
  const before = await colors()
  assert.notDeepEqual(before[0], before[2])
  assert.notDeepEqual(before[1], before[2])
  const holdRear = async endY => {
    await page.mouse.move(...map(97, 180))
    await page.mouse.down()
    await page.mouse.move(...map(152, endY), { steps: 14 })
    await expect.poll(async () => (await colors())[1]).toEqual(before[2])
  }
  await holdRear(192)
  const held = await colors()
  assert.deepEqual(held[0], before[0], 'FOREGROUND_COVERED_DURING_DRAG')
  await page.mouse.up()
  await canvas.focus()
  await page.keyboard.press(command + '+z')
  await exactFrame(page)
  await expect.poll(colors).toEqual(before)

  await page.keyboard.press('Escape')
  await page.keyboard.press('r')
  const ghost = canvas.getByTestId('creation-fill')
  const expected = map(268.5, 228.5)
  await canvas.evaluate((element, center) => {
    element.addEventListener('pointerup', () => {
      const offsets = []
      window.desktopReviewGhostOffsets = offsets
      const sample = () => {
        const ghost = element.querySelector('[data-testid=creation-fill]')
        if (!ghost) return
        const box = ghost.getBoundingClientRect()
        offsets.push(Math.hypot(box.x + box.width / 2 - center[0], box.y + box.height / 2 - center[1]))
        if (offsets.length < 30) requestAnimationFrame(sample)
      }
      requestAnimationFrame(sample)
    }, { capture: true, once: true })
  }, expected)
  await page.mouse.move(...map(252, 210))
  await page.mouse.down()
  await page.mouse.move(...map(285, 247), { steps: 12 })
  await expect(ghost).toBeVisible()
  await page.mouse.up()
  await expect(ghost).toHaveCount(0, { timeout: 1200 })
  await expect.poll(async () => (await colors())[3]).toEqual([217, 217, 217])
  await exactFrame(page)
  const offsets = await page.evaluate(() => window.desktopReviewGhostOffsets ?? [])
  assert.ok(offsets.every(offset => offset <= 2), 'CREATION_OVERLAY_WORLD_OFFSET')
  if (mode === 'Figma') {
    const fill = page.locator('.paint-inline-color').first()
    await fill.fill('346A9F')
    await fill.press('Enter')
    const recolored = [159, 106, 52]
    await expect.poll(async () => (await colors())[3]).toEqual(recolored)
    await canvas.focus()
    await page.keyboard.press('v')
    rear = await revealLayer(page, 'Rear', rearOptions)
    await rear.click()
    await expect(rear).toHaveAttribute('aria-selected', 'true')
    await holdRear(200)
    await expect(ghost).toHaveCount(0)
    assert.deepEqual((await colors())[3], recolored, 'RECOLORED_FOREGROUND_COVERED_DURING_DRAG')
    await page.mouse.up()
    await canvas.focus()
    await page.keyboard.press(command + '+z')
    await expect.poll(async () => (await colors())[1]).toEqual(before[1])
    await page.keyboard.press(command + '+z')
    await expect.poll(async () => (await colors())[3]).toEqual([217, 217, 217])
  }
  await canvas.focus()
  await page.keyboard.press(command + '+z')
  await expect.poll(colors).toEqual(before)
  const restored = await certifiedPixels(canvas, page)
  assert.deepEqual(restored, reference, 'CREATION_UNDO_PIXEL_MISMATCH')
  return { frames: { before: reference, restored }, metrics: {}, observations: { ghostFrames: offsets.length } }
}
