import { afterEach, expect, it } from 'vitest'
import { Editor } from '../engine'
import { blank, node } from '../model'
import { readNativeDocument, writeNativeDocument } from './native-plugin-rpc'

const editors: Editor[] = []
afterEach(() => { for (const editor of editors.splice(0)) editor.dispose() })

function createEditor() {
  const document = blank('Native RPC')
  const rect = node('rectangle', 10, 20, 30, 40)
  rect.name = 'Original'
  const text = node('text', 50, 60, 80, 24)
  text.text = 'Hello'
  document.nodes[rect.id] = rect
  document.nodes[text.id] = text
  document.pages[0].children.push(rect.id, text.id)
  const editor = new Editor(document)
  editors.push(editor)
  return { editor, rect, text }
}

it('reads bounded document snapshots without embedding image payloads', () => {
  const { editor, rect, text } = createEditor()
  editor.select([rect.id])
  const snapshot = readNativeDocument(editor, { limit: 1 })
  expect(snapshot).toMatchObject({ id: editor.state.doc.id, pageId: editor.state.page, selection: [rect.id], truncated: true })
  expect(snapshot.nodes).toHaveLength(1)
  expect(snapshot.nodes[0]).toMatchObject({ id: rect.id, kind: 'rectangle', name: 'Original', width: 30, height: 40 })
  const byId = readNativeDocument(editor, { nodeIds: [text.id] })
  expect(byId.nodes[0]).toMatchObject({ id: text.id, kind: 'text', text: 'Hello', fontSize: 28 })
  expect(JSON.stringify(snapshot)).not.toContain('data:image')
})

it('#5935 document.read fails closed with PAGE_NOT_FOUND for an unknown explicit pageId', () => {
  const { editor } = createEditor()
  expect(readNativeDocument(editor, {}).pageId).toBe(editor.state.page)
  expect(readNativeDocument(editor, { pageId: editor.state.page }).pageId).toBe(editor.state.page)
  let rejection: unknown
  try { readNativeDocument(editor, { pageId: 'does-not-exist-page-xyz' }) } catch (error) { rejection = error }
  expect(rejection).toMatchObject({ code: 'PAGE_NOT_FOUND' })
})

it('writes node updates and creates shapes atomically with undo support', () => {
  const { editor, rect, text } = createEditor()
  const before = editor.authoredDocument
  const result = writeNativeDocument(editor, {
    operations: [
      { type: 'update', id: rect.id, changes: { name: 'Renamed', x: 15, y: 25, width: 44, height: 55, opacity: 0.5 } },
      { type: 'update', id: text.id, changes: { text: 'Updated' } },
      { type: 'create', kind: 'rectangle', name: 'Created', x: 100, y: 110, width: 20, height: 30 },
    ],
  })
  expect(result).toMatchObject({ applied: 3 })
  const updated = editor.authoredDocument.nodes[rect.id]
  expect(updated).toMatchObject({ name: 'Renamed', width: 44, height: 55, opacity: 0.5 })
  expect(updated.transform.slice(4)).toEqual([15, 25])
  expect(editor.authoredDocument.nodes[text.id].text).toBe('Updated')
  expect(editor.authoredDocument.nodes[result.createdIds[0]]).toMatchObject({ name: 'Created', width: 20, height: 30 })
  expect(editor.authoredDocument.pages[0].children).toContain(result.createdIds[0])
  editor.undo()
  expect(editor.authoredDocument).toEqual(before)

  const rejected = (() => {
    try {
      writeNativeDocument(editor, {
        operations: [
          { type: 'update', id: rect.id, changes: { name: 'Should Not Apply' } },
          { type: 'update', id: 'missing-node', changes: { name: 'bad' } },
        ],
      })
      return false
    } catch { return true }
  })()
  expect(rejected).toBe(true)
  expect(editor.authoredDocument.nodes[rect.id].name).toBe('Original')
})
