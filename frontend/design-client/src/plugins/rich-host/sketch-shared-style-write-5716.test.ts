import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { emptySystem } from '../../design-system'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, defaultTextStyle, node, paint, validateDocument, type DesignDocument } from '../../model'
import { openPlugin } from './index'
import { buildSketchPluginBundle } from './sketch-plugin'

const fontData = readFileSync(new URL('../../../public/fonts/inter/Inter-Regular.ttf', import.meta.url)).toString('base64')

function fixture(options: { overridden?: boolean } = {}) {
  const doc = blank('Sketch shared text write')
  doc.schemaVersion = 38
  doc.fonts = { bodyFont: { family: 'Body Sans', data: fontData, index: 0 } }
  const system = doc.designSystem = emptySystem()
  const bodyValue = {
    ...defaultTextStyle(),
    fontId: 'bodyFont',
    fontSize: 20,
    weight: 600,
    letterSpacing: 1.5,
    lineHeight: 1.5,
    align: 'center',
    color: '#123456',
  }
  const altValue = {
    ...defaultTextStyle(),
    fontSize: 13,
    weight: 400,
    lineHeight: 1.2,
    align: 'start',
    color: '#abcdef',
  }
  system.styles.body = { kind: 'text', name: 'Body', value: bodyValue }
  system.styles.alt = { kind: 'text', name: 'Alt', value: altValue }
  system.styles.paint = { kind: 'paint', name: 'Paint', value: [] }
  system.styles.foreign = { kind: 'text', name: 'Foreign', value: bodyValue }
  system.styles['lib/foreign'] = { kind: 'text', name: 'Namespaced foreign', value: bodyValue }
  system.sketchContainers = {
    foreignTextStyles: [{ libraryID: 'lib', remoteStyleID: 'foreign', localSharedStyle: { do_objectID: 'foreign' } }],
  }
  const text = node('text', 10, 10, 200, 40)
  text.name = 'Linked'
  text.text = 'Shared text'
  text.fontSize = 12
  text.textStyle = { ...defaultTextStyle(), wrap: true, lineBoxBaseline: 'nearest-point' }
  text.fills = [paint('#000000')]
  text.styleRefs = { textStyle: 'body' }
  if (options.overridden) {
    text.sketchTextStyleOverridden = true
    text.fontSize = 31
    text.textStyle = { ...defaultTextStyle(), wrap: true }
    text.fills = [paint('#000000')]
  }
  const unlinked = node('text', 10, 70, 140, 24)
  unlinked.name = 'Unlinked'
  unlinked.text = 'Plain'
  unlinked.fontSize = 11
  unlinked.textStyle = { ...defaultTextStyle() }
  unlinked.fills = [paint('#222222')]
  doc.nodes[text.id] = text
  doc.nodes[unlinked.id] = unlinked
  doc.pages[0].children = [text.id, unlinked.id]
  return { doc, text, unlinked }
}

async function runSetter(editor: Editor, nodeId: string, action: 'null' | 'same' | 'id', target: unknown = null) {
  const source = buildSketchPluginBundle(
    {
      name: 'Shared text writer', identifier: 'qa.sketch.shared-text-write-5716',
      commands: [{ identifier: 'run', name: 'Run', script: 'main.js', handler: 'onRun' }],
    },
    new Map([['main.js', `
      function onRun() {
        const sketch = require('sketch')
        const layer = sketch.getSelectedDocument().selectedLayers.layers[0]
        const read = () => ({
          id: layer.sharedStyleId,
          style: layer.sharedStyle ? layer.sharedStyle.id : null,
          fontSize: layer.style.fontSize,
          fontFamily: layer.style.fontFamily,
          textColor: layer.style.textColor,
          kerning: layer.style.kerning,
        })
        const before = read()
        const action = ${JSON.stringify(action)}
        const target = ${JSON.stringify(target)}
        layer.sharedStyleId = action === 'same' ? layer.sharedStyleId : action === 'null' ? null : target
        const after = read()
        console.log(JSON.stringify({ before, after }))
      }`]]),
  )
  editor.select([nodeId])
  const run = await openPlugin(editor, source)
  const logs = [...run.logs]
  run.close()
  return JSON.parse(logs.join(''))
}

it('detaches a local shared text style preserving resolved display, undo/redo, and cold FD/JSON reopen', async () => {
  const f = fixture()
  const editor = new Editor(f.doc)
  try {
    const beforeDoc = editor.authoredDocument
    const beforeFd = encodeDocumentBinary(beforeDoc)
    const beforeNode = beforeDoc.nodes[f.text.id]
    expect(beforeNode.styleRefs?.textStyle).toBe('body')
    expect(beforeNode.fontSize).toBe(20)
    expect(beforeNode.fills[0]?.color).toBe('#123456')

    const result = await runSetter(editor, f.text.id, 'null')
    expect(result.before).toMatchObject({
      id: 'body', style: 'body', fontSize: 20, fontFamily: 'Body Sans', textColor: '#123456ff', kerning: 1.5,
    })
    expect(result.after).toEqual({ ...result.before, id: null, style: null })

    const afterDoc = editor.authoredDocument
    const afterNode = afterDoc.nodes[f.text.id]
    expect(afterNode.styleRefs).toBeUndefined()
    expect(afterNode.fontSize).toBe(20)
    expect(afterNode.textStyle).toMatchObject({
      fontId: 'bodyFont', weight: 600, letterSpacing: 1.5, lineHeight: 1.5, align: 'center',
      wrap: true, lineBoxBaseline: 'nearest-point',
    })
    expect(afterNode.fills[0]?.kind).toBe('solid')
    expect(afterNode.fills[0]?.color).toBe('#123456')
    expect(afterNode.text).toBe('Shared text')
    expect(afterDoc.nodes[f.unlinked.id]).toEqual(beforeDoc.nodes[f.unlinked.id])
    const afterFd = encodeDocumentBinary(afterDoc)
    expect(afterFd).not.toEqual(beforeFd)

    const fdReopened = new Editor(validateDocument(decodeDocumentBinary(afterFd) as DesignDocument))
    try {
      const cold = fdReopened.authoredDocument.nodes[f.text.id]
      expect(cold.styleRefs).toBeUndefined()
      expect(cold.fontSize).toBe(20)
      expect(cold.textStyle).toMatchObject({ fontId: 'bodyFont', weight: 600, align: 'center', wrap: true })
      expect(cold.fills[0]?.color).toBe('#123456')
    } finally { fdReopened.dispose() }
    const jsonReopened = new Editor(validateDocument(JSON.parse(JSON.stringify(afterDoc))))
    try {
      const cold = jsonReopened.authoredDocument.nodes[f.text.id]
      expect(cold.styleRefs).toBeUndefined()
      expect(cold.fontSize).toBe(20)
      expect(cold.textStyle).toMatchObject({ fontId: 'bodyFont', weight: 600, align: 'center', wrap: true })
      expect(cold.fills[0]?.color).toBe('#123456')
    } finally { jsonReopened.dispose() }

    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
    expect(editor.authoredDocument.nodes[f.text.id].styleRefs?.textStyle).toBe('body')
    editor.redo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(afterFd)
    expect(editor.authoredDocument.nodes[f.text.id].styleRefs).toBeUndefined()
  } finally { editor.dispose() }
})

it('sets a valid local text style and another style with undo/redo and cold FD reopen', async () => {
  const f = fixture()
  const editor = new Editor(f.doc)
  try {
    const beforeFd = encodeDocumentBinary(editor.authoredDocument)
    const result = await runSetter(editor, f.text.id, 'id', 'alt')
    expect(result.before).toMatchObject({ id: 'body', fontSize: 20, fontFamily: 'Body Sans' })
    expect(result.after).toMatchObject({
      id: 'alt', style: 'alt', fontSize: 13, fontFamily: 'Noto Sans SC', textColor: '#abcdefff', kerning: 0,
    })
    const afterDoc = editor.authoredDocument
    const nodeAfter = afterDoc.nodes[f.text.id]
    expect(nodeAfter.styleRefs?.textStyle).toBe('alt')
    expect(nodeAfter.fontSize).toBe(13)
    expect(nodeAfter.textStyle).toMatchObject({ fontId: 'default', weight: 400, align: 'start', wrap: true })
    expect(nodeAfter.fills[0]?.color).toBe('#abcdef')
    const afterFd = encodeDocumentBinary(afterDoc)
    expect(afterFd).not.toEqual(beforeFd)
    const fdReopened = new Editor(validateDocument(decodeDocumentBinary(afterFd) as DesignDocument))
    try {
      expect(fdReopened.authoredDocument.nodes[f.text.id]).toMatchObject({
        fontSize: 13, styleRefs: { textStyle: 'alt' },
      })
    } finally { fdReopened.dispose() }

    await runSetter(editor, f.text.id, 'id', 'body')
    expect(editor.authoredDocument.nodes[f.text.id]).toMatchObject({
      fontSize: 20, styleRefs: { textStyle: 'body' },
      textStyle: { fontId: 'bodyFont', weight: 600, align: 'center', wrap: true },
    })
    expect(editor.authoredDocument.nodes[f.text.id].fills[0]?.color).toBe('#123456')
    editor.undo()
    expect(editor.authoredDocument.nodes[f.text.id].styleRefs?.textStyle).toBe('alt')
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(afterFd)
    editor.redo()
    expect(editor.authoredDocument.nodes[f.text.id].styleRefs?.textStyle).toBe('body')
  } finally { editor.dispose() }
})

it('keeps unlinked sharedStyleId null and links an unlinked text layer through the setter', async () => {
  const f = fixture()
  const editor = new Editor(f.doc)
  try {
    const before = await runSetter(editor, f.unlinked.id, 'null')
    expect(before).toEqual({
      before: { id: null, style: null, fontSize: 11, fontFamily: 'Noto Sans SC', textColor: '#222222ff', kerning: 0 },
      after: { id: null, style: null, fontSize: 11, fontFamily: 'Noto Sans SC', textColor: '#222222ff', kerning: 0 },
    })
    expect(editor.canUndo).toBe(false)

    const beforeFd = encodeDocumentBinary(editor.authoredDocument)
    const linked = await runSetter(editor, f.unlinked.id, 'id', 'alt')
    expect(linked.after).toMatchObject({
      id: 'alt', style: 'alt', fontSize: 13, fontFamily: 'Noto Sans SC', textColor: '#abcdefff',
    })
    expect(editor.authoredDocument.nodes[f.unlinked.id].styleRefs).toEqual({ textStyle: 'alt' })
    expect(editor.authoredDocument.nodes[f.unlinked.id].fills[0]?.color).toBe('#abcdef')
    const linkedFd = encodeDocumentBinary(editor.authoredDocument)
    expect(linkedFd).not.toEqual(beforeFd)
    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
    editor.redo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(linkedFd)
  } finally { editor.dispose() }
})

it('cancels setting the same sharedStyleId without changing the document or undo history', async () => {
  const f = fixture()
  const editor = new Editor(f.doc)
  try {
    const before = encodeDocumentBinary(editor.authoredDocument)
    const result = await runSetter(editor, f.text.id, 'same')
    expect(result.before).toMatchObject({ id: 'body' })
    expect(result.after).toEqual(result.before)
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    expect(editor.canUndo).toBe(false)
  } finally { editor.dispose() }
})

it('detaches an overridden Sketch text style without overwriting local overrides', async () => {
  const f = fixture({ overridden: true })
  const editor = new Editor(f.doc)
  try {
    const beforeNode = editor.authoredDocument.nodes[f.text.id]
    expect(beforeNode.fontSize).toBe(31)
    const result = await runSetter(editor, f.text.id, 'null')
    expect(result.before).toMatchObject({ id: 'body', style: 'body', fontSize: 31, textColor: '#000000ff' })
    expect(result.after).toEqual({ ...result.before, id: null, style: null })
    const afterNode = editor.authoredDocument.nodes[f.text.id]
    expect(afterNode.styleRefs).toBeUndefined()
    expect(afterNode.fontSize).toBe(31)
    expect(afterNode.fills[0]?.color).toBe('#000000')
  } finally { editor.dispose() }
})

it.each([
  ['missing', 'not_found'],
  ['paint', 'invalid_value'],
  ['foreign', 'unsupported_api'],
  ['lib/foreign', 'unsupported_api'],
  ['', 'invalid_value'],
  [42, 'invalid_value'],
] as const)('rejects invalid or foreign sharedStyleId target %j without writing', async (target, code) => {
  const f = fixture()
  const editor = new Editor(f.doc)
  try {
    const before = encodeDocumentBinary(editor.authoredDocument)
    await expect(runSetter(editor, f.text.id, 'id', target)).rejects.toMatchObject({ code })
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    expect(editor.canUndo).toBe(false)
  } finally { editor.dispose() }
})

it('rejects detaching a foreign shared text style without writing', async () => {
  const f = fixture()
  f.doc.nodes[f.text.id].styleRefs = { textStyle: 'foreign' }
  const editor = new Editor(f.doc)
  try {
    const before = encodeDocumentBinary(editor.authoredDocument)
    await expect(runSetter(editor, f.text.id, 'null')).rejects.toMatchObject({ code: 'unsupported_api' })
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    expect(editor.canUndo).toBe(false)
  } finally { editor.dispose() }
})
