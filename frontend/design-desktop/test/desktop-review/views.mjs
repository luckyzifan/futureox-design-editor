import assert from 'node:assert/strict'
import { dismissImportNotice, expand, layer, revealLayer, zoomTo } from './gestures.mjs'
import { certifiedPixels, exactFrame, importLocal, samplePixels } from './window.mjs'

function sampleDuration(out, label, kind, start) {
  out.metrics[label] = { kind, samples: [performance.now() - start] }
}

export async function openAndNavigate(window, fixture, filename, navigate = false) {
  const { page, expect } = window
  const { canvas, start } = await importLocal(window, fixture, filename)
  await expect(page.getByRole('tree').locator('[data-layer-id]').first()).toBeVisible({ timeout: 25_000 })
  await dismissImportNotice(page)
  await canvas.focus()
  await page.keyboard.press('Shift+1')
  await exactFrame(page)
  const out = { frames: {}, metrics: {} }
  sampleDuration(out, 'first-sharp', 'startup', start)
  out.frames.open = await certifiedPixels(canvas, page)
  window.note?.('first-sharp')
  if (!navigate) return out
  for (const zoom of [200, 50, 150, 100]) {
    const at = performance.now()
    await zoomTo(page, zoom)
    sampleDuration(out, `zoom-${zoom}`, 'view', at)
    out.frames[`zoom-${zoom}`] = await certifiedPixels(canvas, page, zoom / 100)
    window.note?.(`zoom-${zoom}`)
  }
  const box = await canvas.boundingBox()
  assert.ok(box?.width > 150 && box?.height > 150, 'CANVAS_VIEWPORT_UNAVAILABLE')
  const point = [box.x + box.width * .54, box.y + box.height * .48]
  const cameraDemand = () => canvas.locator('.kernel-presentation').first().evaluate(element => {
    const data = element.dataset
    return [data.requestedCameraX, data.requestedCameraY, data.requestedCameraZoom].join('/')
  })
  await canvas.focus()
  for (const key of ['Space', 'Control']) {
    const before = await cameraDemand()
    await page.mouse.move(...point)
    const at = performance.now()
    await page.keyboard.down(key)
    try {
      if (key === 'Space') {
        await page.mouse.down()
        await page.mouse.move(point[0] + 64, point[1] - 42, { steps: 16 })
        await page.mouse.up()
      } else {
        for (let i = 0; i < 10; i++) {
          await page.mouse.wheel(0, i < 5 ? -90 : 120)
          await page.waitForTimeout(22)
        }
      }
    } finally {
      await page.keyboard.up(key)
    }
    await expect.poll(cameraDemand).not.toBe(before)
    await exactFrame(page)
    const name = key === 'Space' ? 'pan' : 'wheel-reversal'
    sampleDuration(out, name, 'view', at)
    out.frames[name] = await certifiedPixels(canvas, page)
    window.note?.(name)
  }
  return out
}

export async function enterImageBoard(page, name) {
  const pages = page.locator('.source-page-item')
  // The canvas can mount during file reading. An active page is published
  // together with the full directory, independently of preview rendering.
  const current = page.locator('.source-page-item[aria-current="page"]')
  const wait = async (locator, reason) => {
    try { await locator.waitFor({ state: 'visible', timeout: 35_000 }) }
    catch (error) {
      if (error?.name !== 'TimeoutError') throw error
      throw new Error(reason, { cause: error })
    }
  }
  await wait(current, 'SOURCE_DIRECTORY_NOT_READY')
  const target = pages.filter({ has: page.getByText(name, { exact: true }) })
  if (await target.count() !== 1) throw new Error('SOURCE_TARGET_PAGE_NOT_UNIQUE_OR_MISSING')
  if (await target.getAttribute('aria-current') !== 'page') {
    await target.click()
    await wait(current.filter({ has: page.getByText(name, { exact: true }) }), 'SOURCE_PAGE_NOT_ACTIVE')
  }
  const materials = page.locator('.source-page-entry[data-source-material-id]')
  const material = materials.filter({ has: page.getByText(name, { exact: true }).and(page.locator('.source-row-name')) })
  await wait(material, 'SOURCE_TARGET_BOARD_NOT_FOUND')
  await material.dblclick({ timeout: 35_000 })
}

export async function imagePressure(window, fixture, pressure) {
  const { page, expect } = window
  const { canvas } = await importLocal(window, fixture, 'test.sketch')
  await enterImageBoard(page, 'S7 Dual Plus')
  window.note?.('source-board-entered')
  await expect(layer(page, 'S7 Dual Plus')).toBeVisible({ timeout: 30_000 })
  await dismissImportNotice(page)
  const parent = await expand(page, 'S7 Dual Plus', '云存储-中文', '编组 24')
  const shape = await revealLayer(page, '形状结合', { level: 4, after: parent })
  await shape.click()
  await expect(shape).toHaveAttribute('aria-selected', 'true')
  await canvas.focus()
  await page.keyboard.press('Shift+2')
  const out = { frames: {}, metrics: {} }
  for (const zoom of (pressure ? [100, 50] : [50, 100, 226.7])) {
    const at = performance.now()
    await zoomTo(page, zoom, 42_000)
    sampleDuration(out, `zoom-${zoom}`, 'view', at)
    out.frames[`zoom-${zoom}`] = await certifiedPixels(canvas, page, zoom / 100)
    window.note?.(`zoom-${zoom}`)
  }
  return out
}

export async function topology(window, fixture) {
  const { page, expect, size } = window
  await size(1440, 900)
  const { canvas, start } = await importLocal(window, fixture, 'topology.sketch')
  const out = { frames: {}, metrics: {} }
  async function settle(name, at, previous, timeout) {
    const inspect = () => canvas.evaluate(element => {
      const source = element.querySelector('canvas.native-source-content')
      const camera = source?.dataset.sourceReadyCamera
      const label = element.querySelector('.native-source-surface .kernel-status')?.textContent ?? ''
      if (/预算|超过|失败|Error/i.test(label)) return { error: true }
      if (!camera || !/WebGPU · (清晰|Sharp)/.test(label)) return null
      return { key: [source.width, source.height, source.dataset.sourcePresentation, camera].join('/'), camera: JSON.parse(camera) }
    })
    let state
    await expect.poll(async () => {
      state = await inspect()
      return state?.error || Boolean(state && state.key !== previous)
    }, { timeout, intervals: [50, 100, 250] }).toBe(true)
    assert.ok(!state.error, 'SOURCE_RENDER_ERROR')
    sampleDuration(out, name, 'view', at)
    out.frames[name] = { ...await samplePixels(canvas, '.native-source-content'),
      camera: [state.camera.x, state.camera.y, state.camera.zoom] }
    window.note?.(name)
    return state.key
  }
  const overview = await settle('overview', start, null, 60_000)
  const compact = performance.now()
  await size(1000, 700)
  await settle('compact-source', compact, overview, 40_000)
  return out
}
