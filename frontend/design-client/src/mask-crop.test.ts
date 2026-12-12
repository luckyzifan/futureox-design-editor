import { expect, test } from 'vitest'
import { maskCropBySibling } from './mask-crop'
import { blank, node } from './model'

test('a mask crops the siblings in front of it until a chain break', () => {
  const doc = blank('masks')
  const back = node('ellipse', 10, 10, 80, 60)
  const front = node('rectangle', 20, 16, 70, 40)
  const after = node('rectangle', 30, 20, 20, 20)
  back.mask = true
  back.maskType = 'alpha'
  back.maskChain = 'start'
  after.maskChain = 'break'
  doc.nodes = { [back.id]: back, [front.id]: front, [after.id]: after }
  doc.pages[0].children = [back.id, front.id, after.id]
  const crops = maskCropBySibling(doc)
  expect(crops.get(front.id)).toEqual({ maskId: back.id })
  expect(crops.has(back.id)).toBe(false)
  expect(crops.has(after.id)).toBe(false)
})
