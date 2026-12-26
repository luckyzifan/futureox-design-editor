import { expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, node, type DesignDocument } from './model'
import { decodeDocumentBinary, encodeDocumentBinary } from './kernel/binfmt'
import { prepareSketchTextSupplier } from './sketch-data'

function editorWithSelection() {
  const doc = blank('Sketch Text Supply')
  const first = node('text',0,0,80,20), second = node('text',0,40,80,20)
  const sentinel = node('text',0,80,80,20), nonText = node('rectangle',0,120,80,20)
  const locked = node('text',0,160,80,20)
  locked.locked = true
  for (const item of [first, second, sentinel, nonText, locked]) {
    doc.nodes[item.id]=item
    doc.pages[0].children.push(item.id)
  }
  const editor = new Editor(doc)
  editor.select([nonText.id, second.id, first.id])
  return { editor, first, second, sentinel, nonText, locked }
}

test('supplier owns one ordered transaction and preserves selection-excluded text after FD reopen', () => {
  const { editor, first, second, sentinel, locked } = editorWithSelection()
  try {
    const begin = editor.authoredDocument
    const request = prepareSketchTextSupplier(editor)
    expect(request.count).toBe(2)
    request.apply(['甲😀', 'Scotland'])
    const after = editor.authoredDocument
    const cold = decodeDocumentBinary(encodeDocumentBinary(after)) as DesignDocument
    expect(cold.nodes[first.id].text).toBe('甲😀')
    expect(cold.nodes[second.id].text).toBe('Scotland')
    expect(cold.nodes[sentinel.id].text).toBe(sentinel.text)
    expect(cold.nodes[locked.id].text).toBe(locked.text)
    expect(()=>request.apply(['other','again'])).toThrow('request has ended')
    editor.undo()
    expect(editor.authoredDocument.nodes).toEqual(begin.nodes)
  } finally { editor.dispose() }
})

test.each([['short',['first']], ['nonstring',['first',1]], ['huge',['first','a'.repeat(4097)]], ['hole',Array(2)]])('supplier does not change any layers if the reply is %s', (_label, values) => {
  const { editor } = editorWithSelection()
  try {
    const before = editor.authoredDocument
    expect(()=>prepareSketchTextSupplier(editor).apply(values)).toThrow('one string')
    expect(editor.authoredDocument).toEqual(before)
  } finally { editor.dispose() }
})

test('changing the selection invalidates the request before any writes', () => {
  const { editor, sentinel } = editorWithSelection()
  try {
    const before = editor.authoredDocument
    const request = prepareSketchTextSupplier(editor)
    editor.select([sentinel.id])
    expect(()=>request.apply(['one','two'])).toThrow('selection changed')
    expect(editor.authoredDocument).toEqual(before)
  } finally { editor.dispose() }
})


test('mixed locked supplier requests are rejected before opening a transaction', () => {
  const { editor, first, locked } = editorWithSelection()
  try {
    editor.select([first.id, locked.id])
    const before = editor.authoredDocument
    expect(() => prepareSketchTextSupplier(editor)).toThrow(/锁定|locked/i)
    expect(editor.authoredDocument).toBe(before)
    expect(editor.canUndo).toBe(false)
  } finally { editor.dispose() }
})
