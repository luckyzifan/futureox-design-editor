import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { ghentUIFixture, layerId as id } from './ghent-ui-fixture.mjs'
import { exportSketch } from './sketch-overlay-drag.mjs'
import { createTestScratch } from '../../../scripts/lib/test-scratch.mjs'

const { unzipSync, zipSync, strToU8 } = createRequire(new URL('../../design-client/package.json', import.meta.url))('fflate')
const tool = process.env.SKETCHTOOL || '/Applications/Sketch.app/Contents/MacOS/sketchtool'
const native = (...args) => execFileSync(tool, args, { timeout: 60000, encoding: 'utf8' })
assert.match(native('--version'), /2026\.4\.1 \(238420\)/)
const read = (files, key) => JSON.parse(Buffer.from(files[key]))
const corners = (radii, style, smoothing) => ({
  _class: 'MSImmutableStyleCorners', prefersConcentric: false, radii, style, smoothing,
})
const cut = corners([18], 2, .6), smooth = corners([12, 8, 16, 20], 1, .72)
async function fixture() {
  const files = unzipSync(await ghentUIFixture()), doc = read(files, 'document.json')
  const page = read(files, doc.pages[0]._ref + '.json')
  const style = page.layers.find(n => n.name === 'Art').layers[0].style
  for (const [n, name, skipCorners, profile] of [[40, 'Trim', false, cut], [41, 'Dormant', true, smooth]]) {
    doc.layerStyles.objects.push({ _class: 'sharedStyle', do_objectID: id(n), name, userDescription: 'Retain keywords',
      value: { ...style, do_objectID: id(n + 10), skipCorners, corners: profile },
    })
  }
  files['document.json'] = strToU8(JSON.stringify(doc))
  return zipSync(files)
}
function inspect(files, edited) {
  const doc = read(files, 'document.json')
  const edge = doc.layerStyles.objects.find(s => s.name === 'Trim')
  const asleep = doc.layerStyles.objects.find(s => s.name === 'Dormant')
  assert.equal(edge.value.skipCorners, false)
  assert.equal(edge.userDescription, 'Retain keywords')
  assert.deepEqual(edge.value.corners.radii, edited ? [26] : [18])
  assert.equal(edge.value.corners.style, edited ? 4 : 2)
  assert.equal(asleep.value.skipCorners, true)
  assert.deepEqual(asleep.value.corners, smooth)
  if (!edited) return
  const copy = doc.layerStyles.objects.find(s => s.name === 'Trim 2')
  assert.notEqual(copy.do_objectID, edge.do_objectID)
  assert.equal(copy.userDescription, edge.userDescription)
  assert.equal(copy.value.skipCorners, edge.value.skipCorners)
  assert.deepEqual(copy.value.corners, edge.value.corners)
  const all = layers => layers.flatMap(n => [n, ...all(n.layers ?? [])])
  const layers = all(read(files, doc.pages[0]._ref + '.json').layers)
  for (const name of ['Wash', 'Trim']) {
    const layer = layers.find(n => n.name === name)
    assert.equal(layer.sharedStyleID, edge.do_objectID, name)
    assert.deepEqual(layer.style.corners.radii, [26])
    assert.equal(layer.style.corners.style, 4)
    assert.equal(layer.style.skipCorners, false)
  }
}

if (process.argv.includes('--native-only')) {
  const kernel = await import('../../design-client/src/generated/design-kernel/design_kernel.js')
  const scratch = await createTestScratch('ghent-shared-corner-')
  try {
    const file = path.join(scratch.root, 'Corners.sketch')
    await writeFile(file, await fixture())
    native('migrate', file)
    const input = await readFile(file)
    inspect(unzipSync(input), false)
    const doc = JSON.parse(kernel.import_sketch_json(input)).document
    const fd = kernel.forma_encode_json(JSON.stringify(doc))
    await writeFile(file, kernel.export_sketch_json(kernel.forma_decode_json(fd)))
    native('migrate', file)
    inspect(unzipSync(await readFile(file)), false)
    console.log('PASS 2026.4.1 → WASM → FD → native reopen, active and disabled shared corner profiles')
  } finally { await scratch.remove() }
} else {
  const { withGhentWindow } = await import('./ghent-window.mjs')
  await withGhentWindow(async ({ page, app, scratch, row, expect, press, shot }) => {
    const assets = page.locator('.sketch-components-view')
    const card = name => assets.getByRole('button', { name, exact: true })
    const edit = assets.locator('.sketch-asset-inspector')
    const include = edit.getByLabel('在样式中包含角')
    const kind = edit.getByLabel('圆角样式', { exact: true })
    const radius = edit.getByLabel('圆角', { exact: true })
    const key = value => page.keyboard.press(value)
    const show = async () => {
      await press('Control+2'); await key('Meta+3'); await card('Trim').click()
    }
    const alpha = async () => {
      const image = card('Trim').locator('img')
      if (!await image.count()) return -1
      return image.evaluate(async img => {
        await img.decode()
        const ctx = new OffscreenCanvas(80, 80).getContext('2d')
        ctx.drawImage(img, 0, 0, 80, 80)
        return ctx.getImageData(2, 2, 1, 1).data[3]
      })
    }
    await row(10).click()
    await show()
    await expect(include).toBeChecked()
    await expect(kind).toHaveValue('angled')
    await expect(radius).toHaveValue('18')
    await expect.poll(alpha, { timeout: 60000 }).toBe(0)
    await include.uncheck()
    await expect(kind).toHaveCount(0)
    await expect.poll(alpha, { timeout: 60000 }).toBe(255)
    await include.check()
    await expect(radius).toHaveValue('18')
    await kind.selectOption('inside-arc')
    await radius.fill('26'); await radius.press('Enter')
    await card('Trim').focus()
    await key('Meta+z'); await expect(radius).toHaveValue('18')
    await key('Meta+Shift+z'); await expect(radius).toHaveValue('26')
    await expect.poll(alpha, { timeout: 60000 }).toBe(0)
    await shot('style-corners')
    await card('Trim').focus()
    await key('Meta+d')
    await expect(card('Trim 2')).toBeVisible()
    await card('应用 Trim').click()
    await expect(assets).toHaveCount(0)
    await show()
    await card('Dormant').click()
    await expect(include).not.toBeChecked()
    await card('Trim').click()
    await card('插入 Trim').click()
    await expect(assets).toHaveCount(0)
    const file = path.join(scratch.root, 'Edited.sketch')
    await exportSketch(app, page, file)
    native('migrate', file)
    inspect(unzipSync(await readFile(file)), true)
    console.log('PASS shared corner opt-in, thumbnail alpha, profile, radius, undo, redo, duplicate, apply, insert, native reopen')
  }, { fixture })
}
