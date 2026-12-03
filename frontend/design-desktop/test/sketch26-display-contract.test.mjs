import assert from 'node:assert/strict'
import test from 'node:test'
import { admitSketchDisplay } from '../src/sketch-display-contract.mjs'

function fixture(schemaVersion = 38) {
  const owner = { kernel_id: 'sketch', document_schema: 'sketch-native-v1', document_id: 'd', session_epoch: 2 }
  const rect = {
    id: 'r', kind: 'rectangle', children: [], fills: [{ kind: 'linear' }],
    strokes: [{ paint: { kind: 'radial' }, width: 8 }],
  }
  const snapshot = {
    owner, revision: 4, pageId: 'p', artboards: ['f'], sourceFonts: [], warnings: [], assets: {},
    document: {
      id: 'd', schemaVersion, pages: [{ id: 'p', children: ['f'] }],
      nodes: { f: { id: 'f', kind: 'frame', children: ['r'], fills: [], strokes: [] }, r: rect },
    },
  }
  return { rect, snapshot, admit: () => admitSketchDisplay(snapshot, owner, 4) }
}

const fade = { enabled: true, radial: false, from: [0, 0], to: [0, 1], ellipse: 0,
  stops: [{ position: 0, alpha: 0.5 }, { position: 1, alpha: 0 }] }
const fields = [
  ['Fade', (n,v) => { n.sketchFade = v }, [fade],
    [null, { ...fade, from: [NaN,0] }, { ...fade, to: [0,0] }, { ...fade, ellipse: Infinity },
      { ...fade, stops: Array(3) }, { ...fade, stops: [...fade.stops].reverse() }]],
  ['side weights', (n, v) => { n.strokes[0].sideWeights = v },
    [[0, 10000, 1.25, 8]], [null, Array(4), [0, 1, 2], [1, 2, 3, 4, 5], [-1, 0, 0, 0], [10001, 0, 0, 0], [0, NaN, 0, 0], [0, 0, Infinity, 0]]],
  ['mixed corners', (n,v) => { n.cornerStyles = v },
    [[null, 'angled', 'inside-square', 'inside-arc']], [null,Array(4),['angled'],[0,1,2,3]]],
  ['corner style', (n, v) => { n.cornerStyle = v },
    ['angled', 'inside-square', 'inside-arc'], [null, 2, 'rounded', 'unknown']],
  ['Auto corners', (n, v) => { n.autoCorners = v },
    [true], [null, false, 1, 'true']],
  ['fill interpolation', (n, v) => { n.fills[0].colorInterpolation = v },
    ['rgb', 'oklab', 'oklch'], [null, 1, 'OKLAB', 'unknown']],
  ['border interpolation', (n, v) => { n.strokes[0].paint.colorInterpolation = v },
    ['rgb', 'oklab', 'oklch'], [null, 2, 'other']],
]

for (const [name, write, supported, invalid] of fields) {
  test(`detached Sketch ${name} independently requires schema 38 and a valid value`, () => {
    for (const value of supported) {
      const { rect, snapshot, admit } = fixture()
      write(rect, value)
      const before = structuredClone(snapshot)
      assert.deepEqual(admit(), before)
      assert.deepEqual(snapshot, before)
      snapshot.document.schemaVersion = 11
      assert.throws(admit, /Sketch display snapshot/)
    }
    for (const value of invalid) {
      const { rect, snapshot, admit } = fixture()
      snapshot.document.nodes.f.autoCorners = true
      write(rect, value)
      assert.throws(admit, /Sketch display snapshot/)
    }
  })
}

test('combined modern fields retain the existing owner, hierarchy and resource checks', () => {
  const { rect, snapshot, admit } = fixture()
  for (const [, write, values] of fields) write(rect, values[0])
  assert.deepEqual(admit(), snapshot)
  assert.throws(() => admitSketchDisplay(snapshot, { ...snapshot.owner, session_epoch: 3 }, 4))
  assert.throws(() => admitSketchDisplay(snapshot, snapshot.owner, 3))
  rect.children.push('f')
  assert.throws(admit)
  rect.children.pop()
  rect.strokes[0].paint.image = 'sketch-asset:images/missing.png'
  assert.throws(admit)
})

test('a legacy display still uses schema 11 and cannot claim schema 38 without a modern field', () => {
  const { snapshot, admit } = fixture(11)
  assert.deepEqual(admit(), snapshot)
  snapshot.document.schemaVersion = 38
  assert.throws(admit)
})
