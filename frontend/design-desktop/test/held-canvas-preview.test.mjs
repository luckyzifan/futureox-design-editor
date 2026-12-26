import { test } from 'node:test'
import assert from 'node:assert/strict'
import { acceptedHold } from '../scripts/lib/held-canvas-preview.mjs'

test('a worker acknowledgement must match the latest submitted drag before sampling', () => {
  const old = {moves: 6, shown: 4, samples: 3, active: false, box: [5, 9, 62, 84]}
  const next = {moves: 12, shown: 12, active: true, box: [4, 8, 62, 84]}
  for (const change of [{shown: 11}, {shown: 13}, {active: false}, {failed: true}, {warming: true}])
    assert.equal(acceptedHold(old, {...next, ...change}), false)
  assert.equal(acceptedHold(old, next), true)
  assert.equal(acceptedHold(old, old), false)
  const resize = {...old, active: true, box: [5, 9, 63, 84]}
  assert.equal(acceptedHold(old, resize), false)
  assert.equal(acceptedHold(old, {...resize, samples: 4}), true)
  assert.equal(acceptedHold(old, {...resize, samples: 4, active: false}), false)
  assert.equal(acceptedHold(old, {...old, box: [5, 9, Infinity, 84]}), false)
})
