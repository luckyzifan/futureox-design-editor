import { expect, test } from 'vitest'
import { withPreviewNode } from './canvas-preview-document'
import { defaultBrush, freehandNode, type FreehandSample } from './freehand'
import { validate_document_json } from './generated/design-kernel/design_kernel'
import { blank, node, uid } from './model'

function newDocumentStroke(samples: FreehandSample[] = [
  { x: 40, y: 100, pressure: 0.5 },
  { x: 120, y: 100, pressure: 0.5 },
  { x: 200, y: 100, pressure: 0.5 },
]) {
  return freehandNode(uid(), samples, { ...defaultBrush(), style: 'heist', width: 16, color: '#2b59c3' }, 1, 'brush', 'figma')
}

test('#3074 a schema-2 new document submits a vector-brush preview at schema 15', () => {
  const doc = blank('preview schema')
  const stroke = newDocumentStroke()
  expect(doc.schemaVersion).toBe(2)

  // The same injected node without the schema promotion is exactly what the
  // kernel rejects while the first Draw stroke is dragged.
  const rejected = { ...doc, nodes: { ...doc.nodes, [stroke.id]: stroke } }
  expect(() => validate_document_json(JSON.stringify(rejected))).toThrow(/schema 15/)

  const preview = withPreviewNode(doc, doc.pages[0].id, stroke)
  expect(preview.schemaVersion).toBe(15)
  expect(preview.nodes[stroke.id]).toBe(stroke)
  expect(preview.pages[0].children).toEqual([stroke.id])
  expect(doc.nodes[stroke.id]).toBeUndefined()
  expect(doc.pages[0].children).toEqual([])
  expect(() => validate_document_json(JSON.stringify(preview))).not.toThrow()
})

test('#3074 brush tilt keeps the preview at schema 38 and slices keep their schema-10 floor', () => {
  const doc = blank('preview schema 38')
  const stroke = newDocumentStroke([
    { x: 40, y: 100, pressure: 0.5, tiltX: 20, tiltY: -10 },
    { x: 120, y: 100, pressure: 0.5, tiltX: 30, tiltY: -5 },
    { x: 200, y: 100, pressure: 0.5, tiltX: 10, tiltY: 0 },
  ])
  expect(stroke.vectorBrush?.tiltSamples?.length).toBeGreaterThan(0)
  const preview = withPreviewNode(doc, doc.pages[0].id, stroke)
  expect(preview.schemaVersion).toBe(38)
  expect(() => validate_document_json(JSON.stringify(preview))).not.toThrow()

  const slice = node('slice', 0, 0, 10, 10)
  const sliceDoc = blank('slice preview')
  const withSlice = withPreviewNode(sliceDoc, sliceDoc.pages[0].id, slice, 10)
  expect(withSlice.schemaVersion).toBe(10)
  expect(() => validate_document_json(JSON.stringify(withSlice))).not.toThrow()
})
