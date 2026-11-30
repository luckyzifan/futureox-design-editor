import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, node, paint, stroke, validateDocument, type DesignDocument } from './model'
import { applyShapeBuilder, previewShapeBuilder } from './shape-builder'
import { createEditorDesignAutomation } from './automation'
import { encodeDocumentBinary, decodeDocumentBinary } from './kernel/binfmt'

const editors: Editor[] = []
afterEach(() => editors.splice(0).forEach((e) => e.dispose()))

function fixture() {
  const d = blank('Shape Builder')
  const a = node('rectangle', 0, 0, 100, 100)
  const b = node('rectangle', 50, 0, 100, 100)
  d.nodes[a.id] = a
  d.nodes[b.id] = b
  d.pages[0].children = [a.id, b.id]
  const editor = new Editor(d)
  editors.push(editor)
  editor.select([a.id, b.id])
  return { editor, a, b }
}

test('connected overlap regions are genuine independently selectable curve networks', () => {
  const { editor, a, b } = fixture()
  const p = previewShapeBuilder(editor.state.doc, [a.id, b.id])
  expect(p.regions.map((r) => r.id)).toEqual(['1:0', '2:0', '3:0'])
  expect(p.regions.every((r) => r.network.edges.length > 0)).toBe(true)
})

test('region gesture is one undo, redo and FD save/reopen retains authored vectors', () => {
  const { editor, a, b } = fixture()
  const before = editor.state.doc
  const p = previewShapeBuilder(before, [a.id, b.id])
  const ids: string[] = []
  const result = editor.change(
    'Shape Builder',
    (draft) => {
      ids.push(...applyShapeBuilder(draft, p, ['1:0', '3:0'], 'merge'))
    },
    ids,
  )
  expect(result.status).toBe('committed')
  expect(ids).toHaveLength(2)
  const after = editor.state.doc
  expect(after.nodes[a.id]).toBeUndefined()
  expect(after.nodes[b.id]).toBeUndefined()
  expect(after.pages[0].children).toEqual(ids)
  expect(editor.state.selection).toEqual(ids)
  const reopened = decodeDocumentBinary(encodeDocumentBinary(after)) as DesignDocument
  for (const id of ids) expect(reopened.nodes[id].network).toEqual(after.nodes[id].network)
  editor.undo()
  expect(editor.state.doc).toBe(before)
  expect(editor.canUndo).toBe(false)
  editor.redo()
  expect(editor.state.doc).toBe(after)
})

test('typed MCP batch uses identical region operation and rolls back a later failure', () => {
  const { editor, a, b } = fixture()
  const api = createEditorDesignAutomation(editor)
  const preview = api.execute({ method: 'vector.shapeBuilder.preview', params: { ids: [a.id, b.id] } })
  expect(preview.ok).toBe(true)
  if (!preview.ok) throw Error(preview.error.message)
  const { fingerprint } = preview.result as { fingerprint: string }
  const action = {
    method: 'vector.shapeBuilder.apply',
    params: { ids: [a.id, b.id], regionIds: ['3:0'], mode: 'erase', fingerprint },
  }
  const call = (operations: unknown[]) =>
    api.execute({
      method: 'batch.apply',
      params: { operations },
      documentId: editor.state.doc.id,
      session: editor.sessionGeneration,
      expectedRevision: editor.state.version,
    })
  const before = editor.state.doc
  expect(call([action, { method: 'node.move', params: { ids: ['missing'], parentId: 'missing' } }]).ok).toBe(false)
  expect(editor.state.doc).toBe(before)
  expect(editor.canUndo).toBe(false)
  const result = call([action])
  expect(result.ok, JSON.stringify(result)).toBe(true)
  expect(editor.state.doc.pages[0].children).toHaveLength(2)
  editor.undo()
  expect(editor.state.doc).toBe(before)
})

test('locked ancestors, masks, hidden shapes and stale previews preserve originals', () => {
  const { editor, a, b } = fixture()
  const before = editor.state.doc
  const p = previewShapeBuilder(before, [a.id, b.id])
  const stale = structuredClone(before)
  stale.nodes[a.id].width++
  expect(() => applyShapeBuilder(stale, p, ['3:0'], 'erase')).toThrow(/过期/)
  for (const patch of [{ locked: true }, { mask: true }, { visible: false }]) {
    const d = structuredClone(before)
    Object.assign(d.nodes[a.id], patch)
    expect(() => previewShapeBuilder(d, [a.id, b.id])).toThrow()
  }
  expect(editor.state.doc).toBe(before)
})

test('admits visible strokes, open divider lines, gradients, images and >16 shapes', () => {
  const d = blank('Rich Shape Builder')
  const circle = node('ellipse', 0, 0, 100, 100)
  circle.fills = [
    {
      ...paint('#2563eb'),
      kind: 'linear',
      angle: 45,
      stops: [
        { offset: 0, color: '#2563eb' },
        { offset: 1, color: '#ec4899' },
      ],
    },
  ]
  circle.strokes = [{ ...stroke('#0f172a', 8), align: 'outside', visible: true }]
  const divider = node('line', -10, 50, 120, 0)
  divider.fills = []
  divider.strokes = [stroke('#ef4444', 2)]
  d.nodes = { [circle.id]: circle, [divider.id]: divider }
  d.pages[0].children = [circle.id, divider.id]

  const preview = previewShapeBuilder(d, [circle.id, divider.id])
  expect(preview.regions.length).toBeGreaterThanOrEqual(4)
  expect(preview.warnings.length).toBeGreaterThan(0)

  const created = applyShapeBuilder(d, preview, [preview.regions[0].id], 'merge')
  expect(created.length).toBe(preview.regions.length)
  expect(() => validateDocument(d)).not.toThrow()
  expect(d.schemaVersion).toBeGreaterThanOrEqual(4)

  // >16 shapes admission (28 overlapping rectangles)
  const manyDoc = blank('Many Shapes')
  const manyIds: string[] = []
  for (let i = 0; i < 28; i++) {
    const r = node('rectangle', i * 12, (i % 4) * 8, 36, 36)
    manyDoc.nodes[r.id] = r
    manyIds.push(r.id)
  }
  manyDoc.pages[0].children = [...manyIds]
  const manyPreview = previewShapeBuilder(manyDoc, manyIds)
  expect(manyPreview.regions.length).toBeGreaterThan(28)
})

test('transformed parent keeps result curves in correct local space', () => {
  const { editor, a, b } = fixture()
  const d = structuredClone(editor.state.doc)
  const g = node('group', 30, 40, 300, 300)
  g.transform = [0, 2, -2, 0, 30, 40]
  g.children = [a.id, b.id]
  g.fills = []
  d.nodes[g.id] = g
  d.pages[0].children = [g.id]
  const p = previewShapeBuilder(d, [a.id, b.id])
  const ids = applyShapeBuilder(d, p, ['3:0'], 'erase')
  expect(d.nodes[g.id].children).toEqual(ids)
  expect(ids.map((id) => d.nodes[id].transform[4]).sort((x, y) => x - y)).toEqual([0, 100])
})
