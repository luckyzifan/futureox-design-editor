import { parseDocumentJson } from './document-compact-json'
import { expect, test } from 'vitest'
import { Editor } from './engine'
import { emptySystem } from './design-system'
import { validateDocument, blank, node, paint, defaultTextStyle, stroke, effect } from './model'
import { applyAssetTextStyle, editAssetStyles, styleSpecimen, type Typography } from './sketch-shared-style'
import { export_sketch_json, import_sketch_json } from './generated/design-kernel/design_kernel'

function example() {
  const doc = blank('Local styles'), title = node('text', 5, 6, 160, 90), side = node('rectangle', 350, 10, 80, 80)
  const system = doc.designSystem = emptySystem()
  const type = crypto.randomUUID(), surface = crypto.randomUUID(), foreign = crypto.randomUUID()
  doc.schemaVersion = 38
  title.text = 'A B'
  title.fontSize = 16
  title.textStyle = defaultTextStyle()
  title.textRuns = [{ start: 0, end: 1, color: '#000000', fontSize: 16 }, { start: 2, end: 3, color: '#ff0000', fontSize: 38 }]
  title.fills = [paint('#000000')]
  system.styles[type] = { name: 'Caption', kind: 'text', value: { ...title.textStyle, fontSize: 16, color: '#000000' } }
  system.styles[surface] = { name: 'Surface', kind: 'paint', value: side.fills, strokes: [stroke()], effects: [effect('shadow')] }
  system.styles[foreign] = structuredClone(system.styles[surface])
  system.sketchContainers = { foreignLayerStyles: [{ localSharedStyle: { do_objectID: foreign } }] }
  title.styleRefs = { textStyle: type }; side.styleRefs = { fills: surface }
  doc.nodes[title.id] = title; doc.nodes[side.id] = side
  doc.pages[0].children = [title.id, side.id]
  return { editor: new Editor(doc), type, surface, foreign, title: title.id, side: side.id }
}

test('one local style edit follows inherited range values and restores them on undo', () => {
  const { editor, type, title } = example()
  try {
    const prior = editor.authoredDocument
    const change = (s: { value: unknown }) => Object.assign(s.value as Typography, { color: '#1876ba', fontSize: 25 })
    expect(editAssetStyles(editor, prior, [type], change)).toBe(true)
    const doc = editor.authoredDocument, n = doc.nodes[title]
    expect(n.fontSize).toBe(25)
    expect(n.textRuns!.map(run => [run.fontSize, run.color])).toEqual([[25, '#1876ba'], [38, '#ff0000']])
    expect(editAssetStyles(editor, prior, [type], change)).toBe(false)
    const preview = styleSpecimen(doc, type)
    expect(preview.doc.nodes[preview.id].fills[0].color).toBe('#1876ba')
    expect(() => validateDocument(preview.doc)).not.toThrow()
    const {document} = parseDocumentJson(import_sketch_json(export_sketch_json(JSON.stringify(doc))))
    const value = Object.values(document.designSystem.styles).find((s: any) => s.name === 'Caption') as { value: Typography }
    expect(value.value.fontSize).toBe(25)
    expect(value.value.color).toBeTruthy()
    editor.undo()
    expect(editor.authoredDocument.nodes[title].fontSize).toBe(16)
  } finally { editor.dispose() }
})

test('layer effects can be removed; other references, manual changes and foreign styles remain independent', () => {
  const { editor, surface, foreign, side } = example()
  try {
    const snapshot = editor.authoredDocument, clear = (s: { effects?: unknown[] }) => { s.effects = [] }
    expect(editAssetStyles(editor, snapshot, [surface, foreign], clear)).toBe(false)
    expect(editor.authoredDocument).toBe(snapshot)
    expect(editAssetStyles(editor, snapshot, [surface], clear)).toBe(true)
    expect(editor.authoredDocument.nodes[side].effects).toEqual([])
    expect(editor.authoredDocument.designSystem!.styles[foreign].effects).toHaveLength(1)
    editor.change('Local appearance', draft => {
      draft.nodes[side].sketchLayerStyleOverridden = true
      draft.nodes[side].fills = [paint('#ffffff')]
    })
    expect(editAssetStyles(editor, editor.authoredDocument, [surface], s => { s.value = [paint('#abcdef')] })).toBe(true)
    expect(editor.authoredDocument.nodes[side].fills[0].color).toBe('#ffffff')
  } finally { editor.dispose() }
})

test('applying imported typography unwraps the nested font settings inside an editor transaction', () => {
  const { editor, type } = example()
  try {
    const r = node('text', 0, 0, 120, 36)
    const edit = editor.change('Insert Caption', draft => {
      const shared = draft.designSystem!.styles[type].value as Typography
      shared.variations = [{ tag: 'wdth', value: 91 }]
      shared.features = ['kern']
      applyAssetTextStyle(draft, r, type, shared)
      draft.nodes[r.id] = r
      draft.pages[0].children.push(r.id)
    })
    expect(edit.status).toBe('committed')
    expect(editor.authoredDocument.nodes[r.id].textStyle?.variations).toEqual([{ tag: 'wdth', value: 91 }])
    expect(editor.authoredDocument.nodes[r.id].fills[0].color).toBe('#000000')
  } finally { editor.dispose() }
})
