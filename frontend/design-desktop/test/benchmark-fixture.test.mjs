import assert from 'node:assert/strict'
import test from 'node:test'
import { benchmarkFixture } from '../scripts/lib/benchmark-fixture.mjs'

const layer = (id, kind, children = []) => ({ id, name: id, kind, width: 40, height: 25, children })
const sample = () => ({
  pages: [{ children: ['r', 'f'] }],
  nodes: { f: layer('f', 'frame', ['g']), r: layer('r', 'rectangle'), g: layer('g', 'group') },
})

test('desktop benchmark derives the count and uses the same target with arbitrary layer names', () => {
  const doc = sample()
  assert.deepEqual(benchmarkFixture(doc), {id: 'g', name: 'g', count: 3})
  assert.equal(benchmarkFixture(doc, 'r').id, 'r')
  doc.nodes.f.visible = false
  assert.equal(benchmarkFixture(doc).id, 'r')
  assert.throws(() => benchmarkFixture(doc, 'g'), /No visible/)
  doc.nodes.r.locked = true
  assert.throws(() => benchmarkFixture(doc), /No visible/)
})

test('desktop benchmark refuses an empty or broken hierarchy', () => {
  assert.throws(() => benchmarkFixture({}), /first page/)
  const doc = sample()
  doc.nodes.f.children = ['f']
  assert.throws(() => benchmarkFixture(doc), /hierarchy/)
  assert.throws(() => benchmarkFixture(sample(), 'missing'), /No visible/)
})

test('a visible child cannot steal a fallback drag from the selected frame', () => {
  const doc = sample()
  doc.pages[0].children.reverse()
  doc.nodes.g.kind = 'rectangle'
  assert.equal(benchmarkFixture(doc).id, 'r')
  assert.equal(benchmarkFixture(doc, 'f').id, 'f')
})
