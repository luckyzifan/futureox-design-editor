import assert from 'node:assert/strict'
import test from 'node:test'
import {
  navigationPreviewContinues,
  navigationPreviewScheduleKey,
} from './navigation-preview-schedule.ts'

function input(patch = {}) {
  return {
    holdEnabled: true,
    active: true,
    suspended: false,
    sampleSequence: 4,
    zoomingIn: true,
    zoomingOut: false,
    panAfterZoomOut: false,
    panGestureActive: false,
    identity: 'doc|page|webgpu',
    revision: 3,
    width: 1280,
    height: 820,
    dpr: 2,
    x: -40,
    y: -24,
    zoom: 1.2,
    ...patch,
  }
}

test('an active wheel sample keeps one preview key across nearby cameras', () => {
  const first = navigationPreviewScheduleKey(input())
  const nudged = navigationPreviewScheduleKey(input({ x: -48, y: -30, zoom: 1.24 }))
  assert.equal(first, nudged)
  assert.equal(navigationPreviewContinues(first, nudged), true)
})

test('a new sample, a reversal, a pan cell, or a settle each starts a new turn', () => {
  const owned = navigationPreviewScheduleKey(input())
  assert.equal(navigationPreviewContinues(owned, navigationPreviewScheduleKey(input({ sampleSequence: 5 }))), false)
  assert.equal(navigationPreviewContinues(owned, navigationPreviewScheduleKey(input({
    zoomingIn: false, zoomingOut: true,
  }))), false)
  assert.equal(navigationPreviewContinues(owned, navigationPreviewScheduleKey(input({ x: -400 }))), false)
  assert.equal(navigationPreviewContinues(owned, navigationPreviewScheduleKey(input({ active: false }))), false)
  assert.equal(navigationPreviewScheduleKey(input({ active: false })), null)
})

test('stillness, suspension, and the kill switch never hold a preview turn', () => {
  assert.equal(navigationPreviewScheduleKey(input({ holdEnabled: false })), null)
  assert.equal(navigationPreviewScheduleKey(input({ suspended: true })), null)
  assert.equal(navigationPreviewScheduleKey(input({ active: false, zoomingIn: false })), null)
  assert.equal(navigationPreviewContinues(null, null), false)
  assert.equal(navigationPreviewContinues(null, navigationPreviewScheduleKey(input())), false)
})

test('identity, revision, viewport, and gesture edges are part of the turn', () => {
  const owned = navigationPreviewScheduleKey(input())
  for (const patch of [
    { identity: 'other' },
    { revision: 4 },
    { width: 1000 },
    { height: 700 },
    { dpr: 1 },
    { panGestureActive: true },
    { zoomingIn: false, panAfterZoomOut: true },
    { zoom: 0 },
    { width: Number.NaN },
    { sampleSequence: -1 },
    { revision: 1.5 },
  ]) {
    assert.equal(navigationPreviewContinues(owned, navigationPreviewScheduleKey(input(patch))), false, JSON.stringify(patch))
  }
})
