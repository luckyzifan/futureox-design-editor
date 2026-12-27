import { expect, test } from 'vitest'
import { heldWheelZoom, releasedWheelZoom, transferWheelEnd, WheelModifierHistory } from './wheel-camera-gesture'

test('only a held physical wheel can re-arm Windows zoom on the latest accepted camera', () => {
  const keys = new WheelModifierHistory()
  const target = { x: -2, y: -1, zoom: 1.1 }
  const key = { ctrlKey: true, metaKey: false, timeStamp: 10 }
  const wheel = { ...key, timeStamp: 11 }
  keys.acceptZoom(wheel, target, true)
  expect(heldWheelZoom(target)).toBe(false)
  keys.record(key)
  keys.acceptZoom(wheel, target, false)
  expect(heldWheelZoom(target)).toBe(false)
  keys.acceptZoom(wheel, target, true)
  const copy = { ...target }
  const different = { ...target, x: 1 }
  transferWheelEnd(target, copy)
  transferWheelEnd(target, different)
  expect(heldWheelZoom(copy)).toBe(true)
  expect(heldWheelZoom(different)).toBe(false)
  keys.acceptZoom({ ...wheel, timeStamp: 12 }, different, true)
  expect(heldWheelZoom(copy)).toBe(false)
  expect(releasedWheelZoom(copy)).toBe(false)
  expect(heldWheelZoom(different)).toBe(true)
  keys.record({ ...key, ctrlKey: false, timeStamp: 13 })
  expect(heldWheelZoom(different)).toBe(false)
  expect(releasedWheelZoom(different)).toBe(true)
  keys.record({ ...key, timeStamp: 14 })
  keys.acceptZoom({ ...wheel, timeStamp: 15 }, target, true)
  expect(heldWheelZoom(target)).toBe(true)
  keys.reset()
  expect(heldWheelZoom(target)).toBe(false)
  expect(releasedWheelZoom(target)).toBe(false)
})
