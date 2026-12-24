// Regression coverage for #6210: dynamic text limits and linear batch replace.
// Pure-local unit/document tests, not Electron GUI acceptance.
import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { replaceLayerFindTextDetailed } from './layer-find'
import { MAX_TEXT_CODE_UNITS, blank, node, type DesignDocument } from './model'

const editors: Editor[] = []
afterEach(() => editors.splice(0).forEach(editor => editor.dispose()))
function editorFor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}
function textNode(doc: DesignDocument, content: string, name = 'content') {
  const text = node('text')
  text.name = name
  text.text = content
  doc.nodes[text.id] = text
  doc.pages[0].children.push(text.id)
  return text
}
test.skipIf(MAX_TEXT_CODE_UNITS <= 100_000)('find/replace accepts a replacement above the old 100000 cap up to MAX_TEXT_CODE_UNITS', () => {
  const doc = blank('Dynamic replace cap')
  const text = textNode(doc, 'x')
  const editor = editorFor(doc)
  const replacement = 'y'.repeat(Math.min(105_000, MAX_TEXT_CODE_UNITS))
  const outcome = replaceLayerFindTextDetailed(editor, [{ id: text.id }], 'x', replacement, true, false)
  expect(outcome).toMatchObject({ changed: 1, editable: 1 })
  expect(editor.state.doc.nodes[text.id].text).toBe(replacement)
})

test('find/replace-all validates and remaps a large Unicode layer with bounded segmentation calls', () => {
  const doc = blank('Linear replace')
  const text = textNode(doc, '中'.repeat(4000))
  text.textRuns = [{ start: 0, end: 4000, color: '#ff00aa' }]
  const editor = editorFor(doc)
  const segment = vi.spyOn(Intl.Segmenter.prototype, 'segment')
  try {
    const outcome = replaceLayerFindTextDetailed(editor, [{ id: text.id }], '中', '文', true, false)
    expect(outcome).toMatchObject({ changed: 1, editable: 1 })
    expect(editor.state.doc.nodes[text.id].text).toBe('文'.repeat(4000))
    expect(editor.state.doc.nodes[text.id].textRuns).toEqual([{ start: 0, end: 4000, color: '#ff00aa' }])
    // One old-text pass, one new-text pass, and one validation pass; the
    // previous per-match full-string segmentation made thousands of calls.
    expect(segment.mock.calls.length).toBeLessThanOrEqual(8)
  } finally {
    segment.mockRestore()
  }
})

test('find/replace-all still rejects a cross-grapheme deletion atomically', () => {
  const doc = blank('Cross grapheme')
  const text = textNode(doc, '🇯X🇵')
  const editor = editorFor(doc)
  const before = editor.state.doc
  const outcome = replaceLayerFindTextDetailed(editor, [{ id: text.id }], 'X', '', true, false)
  expect(outcome.changed).toBe(0)
  expect(outcome.editable).toBe(1)
  expect(outcome.rejection).toContain('字素')
  expect(editor.state.doc).toBe(before)
  expect(editor.canUndo).toBe(false)
})
