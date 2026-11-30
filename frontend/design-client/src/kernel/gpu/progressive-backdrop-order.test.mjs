import assert from 'node:assert/strict'
import test from 'node:test'
import { progressiveBackdropAxes, progressiveGaussianAnchors } from './progressive-backdrop-order.ts'

test('a vertical backdrop segment filters columns before rows', () => {
  assert.deepEqual(progressiveBackdropAxes(0, 1 / 31), [1, 0])
  assert.deepEqual(progressiveBackdropAxes(0, -0.2), [1, 0])
  assert.deepEqual(progressiveBackdropAxes(0.1, 0.4), [1, 0])
})

test('a horizontal backdrop segment keeps the historical pass order', () => {
  assert.deepEqual(progressiveBackdropAxes(1 / 63, 0), [0, 1])
  assert.deepEqual(progressiveBackdropAxes(-0.4, 0.1), [0, 1])
  assert.deepEqual(progressiveBackdropAxes(0.5, 0.5), [0, 1])
  assert.deepEqual(progressiveBackdropAxes(0, 0), [0, 1])
})

test('progressive Gaussian anchors preserve sub-f32 world endpoints under large translations', () => {
  const anchors = progressiveGaussianAnchors([1, 0, 0, 1, 50000.125, 25000.375], [0.5, 16], [63.5, 16])
  assert.ok(Math.abs((anchors.p0[0] + anchors.p0[2]) - 50000.625) < 1e-9)
  assert.ok(Math.abs((anchors.p0[1] + anchors.p0[3]) - 25016.375) < 1e-9)
  assert.ok(Math.abs((anchors.p1Hi[0] + anchors.p1Lo[0]) - 50063.625) < 1e-9)
  assert.ok(Math.abs((anchors.p1Hi[1] + anchors.p1Lo[1]) - 25016.375) < 1e-9)
})
