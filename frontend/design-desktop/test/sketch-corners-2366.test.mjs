import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { ghentUIFixture, layerId } from './ghent-ui-fixture.mjs'

const { unzipSync } = createRequire(new URL('../../design-client/package.json', import.meta.url))('fflate')

test('a rounded Figma rectangle exports native style.corners the Sketch inspector can edit (#2366)', async () => {
  const files = unzipSync(await ghentUIFixture())
  const pageName = Object.keys(files).find(name => /^pages\/.+\.json$/.test(name))
  assert.ok(pageName, 'the exported archive has a page')
  const page = JSON.parse(new TextDecoder().decode(files[pageName]))
  const find = (layers, id) => {
    for (const layer of layers ?? []) {
      if (layer.do_objectID === id) return layer
      const nested = find(layer.layers, id)
      if (nested) return nested
    }
  }
  const panel = find(page.layers, layerId(3))
  assert.ok(panel, 'Panel rectangle was exported')
  assert.equal(panel.isClosed, true)
  assert.equal(panel.fixedRadius, 12)
  assert.deepEqual(panel.points.map(point => point.cornerRadius), [12, 12, 12, 12])
  assert.deepEqual(panel.style.corners, {
    _class: 'MSImmutableStyleCorners',
    style: 0,
    radii: [12],
    smoothing: 0,
    prefersConcentric: false,
  })
})
