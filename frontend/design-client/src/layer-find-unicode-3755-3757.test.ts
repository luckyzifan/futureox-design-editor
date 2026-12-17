// Regression coverage for #3755 (Unicode case folding) and #3757 (partial
// grapheme spans). These are pure-local unit/document tests, not Electron GUI.
import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { layerFindResults, layerFindTextSpans, replaceLayerFindText, replaceLayerFindTextDetailed, type LayerFindOptions } from './layer-find'
import { blank, node, type DesignDocument } from './model'

const editors: Editor[] = []
afterEach(() => editors.splice(0).forEach(editor => editor.dispose()))
function editorFor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}
function textNode(doc: DesignDocument, content: string, name = content) {
  const text = node('text')
  text.name = name
  text.text = content
  doc.nodes[text.id] = text
  doc.pages[0].children.push(text.id)
  return text
}
function options(doc: DesignDocument, patch: Partial<LayerFindOptions> = {}): LayerFindOptions {
  return {
    query: '', scope: 'page', pageId: doc.pages[0].id, matchCase: false,
    wholeWords: false, types: new Set(), textOnly: true, ...patch,
  }
}

test('#3755: case-insensitive list and replacement spans agree on Unicode folding', () => {
  const sigma = '🐈 Ος │ Ος' // final sigma U+03C2
  const longS = '🐈 ſ │ ſ' // long s U+017F
  expect(layerFindTextSpans(sigma, 'Σ', false, false)).toEqual([[4, 5], [9, 10]])
  expect(layerFindTextSpans(longS, 'S', false, false)).toEqual([[3, 4], [7, 8]])
  expect(layerFindTextSpans(longS, 'S', false, true)).toEqual([[3, 4], [7, 8]])

  const doc = blank('Unicode fold')
  const sigmaLayer = textNode(doc, sigma, 'Sigma witness')
  const longSLayer = textNode(doc, longS, 'Long s witness')
  expect(layerFindResults(doc, options(doc, { query: 'Σ' })).map(hit => hit.id)).toContain(sigmaLayer.id)
  expect(layerFindResults(doc, options(doc, { query: 'S' })).map(hit => hit.id)).toContain(longSLayer.id)
  expect(layerFindResults(doc, options(doc, { query: 'S', wholeWords: true })).map(hit => hit.id)).toContain(longSLayer.id)
})

test('#3757: find spans exclude matches that cut a grapheme cluster', () => {
  expect(layerFindTextSpans('か\u3099', 'か', true, false)).toEqual([])
  expect(layerFindTextSpans('a\u0301', 'a', true, false)).toEqual([])
  expect(layerFindTextSpans('👩\u200d💻', '👩', true, false)).toEqual([])
  // Complete graphemes and plain ASCII still match.
  expect(layerFindTextSpans('か', 'か', true, false)).toEqual([[0, 1]])
  expect(layerFindTextSpans('a b a', 'a', true, false)).toEqual([[0, 1], [4, 5]])
})

test('#3757: replace-all never lists or rolls back a partial-grapheme target', () => {
  const doc = blank('Grapheme replace')
  const valid = textNode(doc, 'か', 'valid')
  const partial = textNode(doc, 'か\u3099', 'partial')
  const editor = editorFor(doc)
  const hits = layerFindResults(doc, options(doc, { query: 'か', matchCase: true }))
  expect(hits.map(hit => hit.id)).toEqual([valid.id])
  const beforeVersion = editor.state.version
  const changed = replaceLayerFindText(editor, [valid, partial], 'か', '■', true, false)
  expect(changed).toBe(1)
  expect(editor.state.doc.nodes[valid.id].text).toBe('■')
  expect(editor.state.doc.nodes[partial.id].text).toBe('か\u3099')
  expect(editor.state.version).toBeGreaterThan(beforeVersion)
  expect(editor.canUndo).toBe(true)
})

test('#3757: cross-edge grapheme protection stays and its reason is reported', () => {
  const doc = blank('Cross-edge')
  const flag = textNode(doc, '🇯X🇵', 'flag')
  const editor = editorFor(doc)
  expect(layerFindTextSpans('🇯X🇵', 'X', true, false)).toEqual([[2, 3]])
  const before = editor.state.doc
  const changed = replaceLayerFindText(editor, [flag], 'X', '', true, false)
  expect(changed).toBe(0)
  expect(editor.state.doc).toBe(before)
  expect(editor.canUndo).toBe(false)
  expect(editor.state.message).toContain('字素')
  // The detailed outcome keeps the structured reason apart from a lock/no-op.
  const detailed = replaceLayerFindTextDetailed(editor, [flag], 'X', '', true, false)
  expect(detailed.changed).toBe(0)
  expect(detailed.rejection).toContain('字素')
  const locked = node('text'); locked.name = 'locked'; locked.text = 'X'; locked.locked = true
  doc.nodes[locked.id] = locked
  doc.pages[0].children.push(locked.id)
  const lockedOutcome = replaceLayerFindTextDetailed(editor, [locked], 'X', '', true, false)
  expect(lockedOutcome).toEqual({ changed: 0 })
})

test('a partial flag match cannot hide a complete overlapping flag in this or the next layer', () => {
  const doc = blank('Overlapping clusters')
  const first = textNode(doc, '🇧🇦🇦🇦', 'first')
  const next = textNode(doc, '🇦🇦', 'next')
  const query = '🇦🇦'
  expect(layerFindTextSpans(first.text, query, true, false)).toEqual([[4, 8]])
  const hits = layerFindResults(doc, options(doc, { query }))
  expect(new Set(hits.map(hit => hit.id))).toEqual(new Set([first.id, next.id]))
  const editor = editorFor(doc)
  expect(replaceLayerFindText(editor, [first, next], query, 'X', true, false)).toBe(2)
  expect(editor.state.doc.nodes[first.id].text).toBe('🇧🇦X')
  expect(editor.state.doc.nodes[next.id].text).toBe('X')
  editor.undo()
  expect(editor.state.doc.nodes[first.id].text).toBe(first.text)
})
