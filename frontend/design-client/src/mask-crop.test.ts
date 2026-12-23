import { expect, test } from 'vitest'
import { maskCropBySibling } from './mask-crop'
import { blank, node } from './model'
import { freezeOwnedDocument, projectionShape } from './immutable-document'
import { produceNodeTransformsDraft } from './document-patch'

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

test('paged documents keep sibling mask crops without materializing the node table', () => {
  const doc = blank('paged masks'), page = doc.pages[0].id
  const mask = node('rectangle', 0, 0, 100, 100); mask.id = 'mask'; mask.mask = true
  const crop = node('rectangle', 10, 10, 50, 50); crop.id = 'crop'
  doc.nodes[mask.id] = mask
  doc.nodes[crop.id] = crop
  doc.pages[0].children = [mask.id, crop.id]
  for (let i = 0; i < 600; i++) {
    const filler = node('rectangle', 0, 0, 10, 10)
    filler.id = `filler-${i}`
    doc.nodes[filler.id] = filler
    doc.pages[0].children.push(filler.id)
  }
  expect(freezeOwnedDocument(doc)).toBe(true)
  const paged = produceNodeTransformsDraft(doc, { crop: [1, 0, 0, 1, 11, 12] })
  expect(projectionShape(paged, doc)).toEqual({ copiedPages: 1, materialized: false })
  expect(maskCropBySibling(paged, page).get(crop.id)).toEqual({ maskId: mask.id })
  expect(maskCropBySibling(paged).get(crop.id)).toEqual({ maskId: mask.id })
  expect(projectionShape(paged, doc)).toEqual({ copiedPages: 1, materialized: false })
})
