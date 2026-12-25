import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, defaultTextStyle, node, type DesignDocument } from './model'
import { emptySystem } from './design-system'
import { componentFixture, originNode } from './component-fixtures'
import {
  auditDocumentFonts,
  matchSourceFontsInDocument,
  missingEditableSourceFontUsage,
  removeEmbeddedFont,
  replaceFontReferences,
  unembedFont,
  unmatchedEditableSourceFontUsage,
} from './font-management'
import { encodeDocumentBinary, decodeDocumentBinary } from './kernel/binfmt'

const sansBytes = new Uint8Array(readFileSync(new URL('../public/fonts/dejavu/DejaVuSans.ttf', import.meta.url)))
const serifBytes = new Uint8Array(readFileSync(new URL('../public/fonts/dejavu/DejaVuSerif.ttf', import.meta.url)))
const embedded = { family: 'Embedded Sans', postscript: 'EmbeddedSans-Regular', style: 'Regular', data: Buffer.from(sansBytes).toString('base64'), index: 0 }
const replacement = { family: 'Replacement Serif', postscript: 'ReplacementSerif-Regular', style: 'Regular', data: Buffer.from(serifBytes).toString('base64'), index: 0 }

function textLayer() {
  const doc = blank('Issue 6017'), layer = node('text', 0, 0, 160, 40)
  layer.text = 'Font sample'
  layer.textStyle = { ...defaultTextStyle(), fontId: 'default' }
  doc.nodes[layer.id] = layer
  doc.pages[0].children.push(layer.id)
  doc.schemaVersion = 43
  return { doc, layer }
}

test('#6017 badge, panel, and audit share the local-face-aware missing-font criterion', () => {
  const { doc, layer } = textLayer()
  doc.designSystem = emptySystem()
  doc.designSystem.fontSources = { [layer.id]: { style: 'InstalledSource-Regular' } }
  const localFace = { family: 'InstalledSource', style: 'Regular', postscript: 'InstalledSource-Regular', weight: 400 }
  expect(unmatchedEditableSourceFontUsage(doc)).toHaveLength(1)
  expect(missingEditableSourceFontUsage(doc)).toHaveLength(1)
  expect(missingEditableSourceFontUsage(doc, [localFace])).toEqual([])
  expect(auditDocumentFonts(doc).missingCount).toBe(1)
  const audit = auditDocumentFonts(doc, [localFace])
  expect(audit.missingCount).toBe(0)
  expect(audit.entries.filter(entry => entry.status === 'missing')).toEqual([])

  doc.designSystem.fontSources = { [layer.id]: { style: 'InstalledSource-Regular', digest: 'a'.repeat(40) } }
  const digestRows = missingEditableSourceFontUsage(doc, [localFace])
  expect(digestRows).toEqual([{ name: 'InstalledSource-Regular', references: 1, digestReferences: 1, requiresDigest: true }])
  expect(auditDocumentFonts(doc, [localFace]).missingCount).toBe(1)
})

test('#6017 selection replacement keeps global Sketch non-embedded font metadata while document replacement prunes it', () => {
  const { doc, layer } = textLayer()
  doc.fonts = { embedded, replacement }
  layer.textStyle = { ...defaultTextStyle(), fontId: 'embedded' }
  doc.designSystem = emptySystem()
  doc.designSystem.sketchContainers = {
    nonEmbeddedFontReferences: [
      { _class: 'fontReference', fontFamilyName: 'Embedded Sans', postscriptNames: ['EmbeddedSans-Regular'] },
      { _class: 'fontReference', fontFamilyName: 'Other Installed', postscriptNames: ['OtherInstalled-Regular'] },
    ],
  }
  const editor = new Editor(doc)
  try {
    const before = editor.authoredDocument
    expect(replaceFontReferences(editor, { kind: 'selection', ids: [layer.id] }, 'embedded', 'replacement').status).toBe('committed')
    const meta = () => editor.state.doc.designSystem?.sketchContainers?.nonEmbeddedFontReferences as Array<{ fontFamilyName: string }>
    expect(meta().map(entry => entry.fontFamilyName)).toEqual(['Embedded Sans', 'Other Installed'])
    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
    expect(replaceFontReferences(editor, { kind: 'document' }, 'embedded', 'replacement').status).toBe('committed')
    expect(meta().map(entry => entry.fontFamilyName)).toEqual(['Other Installed'])
  } finally { editor.dispose() }
})

test('#6017 source matching prunes only resolved installed-font metadata', () => {
  const { doc, layer } = textLayer()
  doc.fonts = { embedded }
  doc.designSystem = emptySystem()
  doc.designSystem.fontSources = { [layer.id]: { style: 'Source Installed' } }
  doc.designSystem.sketchContainers = {
    nonEmbeddedFontReferences: [
      { _class: 'fontReference', fontFamilyName: 'Source Installed', postscriptNames: ['SourceInstalled-Regular'] },
      { _class: 'fontReference', fontFamilyName: 'Other Installed', postscriptNames: ['OtherInstalled-Regular'] },
    ],
  }
  const editor = new Editor(doc)
  try {
    const result = editor.change('Match source', draft => {
      matchSourceFontsInDocument(draft, new Map([['Source Installed', { id: 'embedded', resource: embedded }]]))
    })
    expect(result?.status).toBe('committed')
    expect((editor.authoredDocument.designSystem!.sketchContainers!.nonEmbeddedFontReferences as Array<{ fontFamilyName: string }>)
      .map(entry => entry.fontFamilyName)).toEqual(['Other Installed'])
  } finally { editor.dispose() }
})

test('#6017 removeEmbeddedFont syncs shared-style fidelity, fallbacks, and override run axes', () => {
  const { doc, layer } = textLayer()
  doc.fonts = { embedded, replacement }
  const axis = [{ tag: 'wdth', value: 78 }]
  layer.textStyle = { ...defaultTextStyle(), fontId: 'embedded', variations: axis, fallbacks: ['embedded'] }
  layer.textRuns = [{ start: 0, end: 4, fontId: 'embedded', variations: axis }]
  doc.designSystem = emptySystem()
  doc.designSystem.styles.body = {
    kind: 'text',
    name: 'Body',
    value: { ...defaultTextStyle(), fontId: 'embedded', variations: axis, fallbacks: ['embedded'], weight: 600 },
  }
  doc.designSystem.sketchContainers = {
    sharedStyleFidelity: {
      body: { model: { value: { fontId: 'embedded', variations: axis, fallbacks: ['embedded'], weight: 600 } } },
    },
    nonEmbeddedFontReferences: [
      { _class: 'fontReference', fontFamilyName: 'Embedded Sans', postscriptNames: ['EmbeddedSans-Regular'] },
      { _class: 'fontReference', fontFamilyName: 'Other Installed', postscriptNames: ['OtherInstalled-Regular'] },
    ],
  }
  const editor = new Editor(doc)
  try {
    expect(removeEmbeddedFont(editor, 'embedded', 'replacement').status).toBe('committed')
    const after = editor.authoredDocument
    const style = after.designSystem!.styles.body.value as { fontId: string; fallbacks: string[]; variations?: unknown; weight: number }
    const fidelity = (after.designSystem!.sketchContainers!.sharedStyleFidelity as Record<string, { model: { value: typeof style } }>).body.model.value
    expect(after.nodes[layer.id].textStyle).toMatchObject({ fontId: 'replacement', fallbacks: ['replacement'] })
    expect(after.nodes[layer.id].textStyle?.variations).toBeUndefined()
    expect(after.nodes[layer.id].textRuns?.[0]).toMatchObject({ fontId: 'replacement' })
    expect(after.nodes[layer.id].textRuns?.[0].variations).toBeUndefined()
    expect(style).toMatchObject({ fontId: 'replacement', fallbacks: ['replacement'], weight: 600 })
    expect(style.variations).toBeUndefined()
    expect(fidelity).toMatchObject({ fontId: 'replacement', fallbacks: ['replacement'], weight: 600 })
    expect(fidelity.variations).toBeUndefined()
    expect((after.designSystem!.sketchContainers!.nonEmbeddedFontReferences as Array<{ fontFamilyName: string }>).map(entry => entry.fontFamilyName))
      .toEqual(['Other Installed'])
    const cold = decodeDocumentBinary(encodeDocumentBinary(after)) as DesignDocument
    expect((cold.designSystem!.styles.body.value as typeof style).fontId).toBe('replacement')
  } finally { editor.dispose() }

  const { doc: componentDoc, ids } = componentFixture()
  componentDoc.schemaVersion = 43
  componentDoc.fonts = { embedded, replacement }
  componentDoc.nodes[ids.label].textStyle = { ...defaultTextStyle(), fontId: 'replacement' }
  const componentEditor = new Editor(componentDoc)
  try {
    const key = componentEditor.state.doc.nodes[ids.label].componentKey!
    const instanceChild = originNode(componentEditor.state.doc, ids.a, key)
    componentEditor.updateProperties([instanceChild.id], n => {
      n.textRuns = [{ start: 0, end: 1, fontId: 'embedded', variations: [{ tag: 'wdth', value: 78 }], underline: true }]
    })
    expect(removeEmbeddedFont(componentEditor, 'embedded', 'replacement').status).toBe('committed')
    const fields = Object.values(componentEditor.authoredDocument.nodes[ids.a].instance!.overrides)
      .find(fields => Array.isArray(fields.textRuns))!
    expect((fields.textRuns as Array<{ fontId?: string; variations?: unknown; underline?: boolean }>)[0])
      .toMatchObject({ fontId: 'replacement', underline: true })
    expect((fields.textRuns as Array<{ variations?: unknown }>)[0].variations).toBeUndefined()
  } finally { componentEditor.dispose() }
})


test('#5879 unembedFont removes only bytes and keeps a local source reference', () => {
  const { doc, layer } = textLayer()
  doc.fonts = { embedded }
  layer.textStyle = { ...defaultTextStyle(), fontId: 'embedded' }
  layer.textRuns = [{ start: 0, end: 4, fontId: 'embedded' }]
  doc.designSystem = emptySystem()
  const editor = new Editor(doc)
  try {
    expect(unembedFont(editor, 'embedded').status).toBe('committed')
    const after = editor.authoredDocument
    expect(after.fonts).toBeUndefined()
    expect(after.nodes[layer.id].textStyle?.fontId).toBe('default')
    expect(after.nodes[layer.id].textRuns?.[0].fontId).toBe('default')
    expect(after.designSystem?.fontSources?.[layer.id]).toMatchObject({
      style: 'EmbeddedSans-Regular',
      runs: { '0': 'EmbeddedSans-Regular' },
    })
    const references = after.designSystem?.sketchContainers?.nonEmbeddedFontReferences as Array<Record<string, unknown>>
    expect(references).toContainEqual(expect.objectContaining({
      _class: 'fontReference',
      fontFamilyName: 'Embedded Sans',
      postscriptNames: ['EmbeddedSans-Regular'],
    }))
    const cold = decodeDocumentBinary(encodeDocumentBinary(after)) as DesignDocument
    expect(cold.fonts).toBeUndefined()
    expect(cold.nodes[layer.id].textStyle?.fontId).toBe('default')
    expect(cold.designSystem?.fontSources?.[layer.id]?.style).toBe('EmbeddedSans-Regular')
    editor.undo()
    expect(editor.state.doc.fonts?.embedded).toBeDefined()
    expect(editor.state.doc.nodes[layer.id].textStyle?.fontId).toBe('embedded')
  } finally { editor.dispose() }
})

test('#5879 audit lists installed unembedded source faces for opt-in embedding', () => {
  const { doc, layer } = textLayer()
  doc.designSystem = emptySystem()
  doc.designSystem.fontSources = { [layer.id]: { style: 'InstalledSource-Regular' } }
  const localFace = { family: 'InstalledSource', style: 'Regular', postscript: 'InstalledSource-Regular', weight: 400 }
  const audit = auditDocumentFonts(doc, [localFace])
  expect(audit.entries.find(entry => entry.status === 'installed')).toMatchObject({
    family: 'InstalledSource-Regular',
    sourceName: 'InstalledSource-Regular',
    embedded: false,
    layerCount: 1,
  })
})
