import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { emptySystem } from '../../design-system'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { initializeKernelModule } from '../../kernel/module'
import { blank, defaultTextStyle, node, paint, type DesignDocument, type TextStyle } from '../../model'
import { buildSketchPluginBundle, openPlugin, type PluginPromptResult } from './index'

await initializeKernelModule(readFileSync(new URL('../../../public/kernel/design_kernel_bg.wasm', import.meta.url)))

function plugin(script: string) {
  return buildSketchPluginBundle({
    name: 'Issue 5716 shared style probe',
    identifier: 'qa.sketch.shared-style-write-5716',
    version: '1.0.0',
    commands: [{ identifier: 'run', name: 'Run', script: 'main.js', handler: 'onRun' }],
  }, new Map([['main.js', script]]))
}

function fixture(name = 'Issue 5716') {
  const doc = blank(name)
  doc.schemaVersion = 38
  const system = doc.designSystem = emptySystem()
  const textStyle = (fontSize: number, color: string) => ({
    ...defaultTextStyle(), fontId: 'default', weight: 400, fontSize, color,
  })
  system.styles.Body = { kind: 'text', name: 'Body', value: textStyle(18, '#123456') }
  system.styles.Caption = { kind: 'text', name: 'Caption', value: textStyle(12, '#654321') }
  system.styles.PrimaryFill = { kind: 'paint', name: 'PrimaryFill', value: [paint('#ff5500')] }
  system.styles.AccentFill = { kind: 'paint', name: 'AccentFill', value: [paint('#0055ff')] }

  const linked = node('text', 10, 10, 160, 30)
  linked.name = 'Linked'
  linked.text = 'Text stays'
  linked.fontSize = 18
  linked.textStyle = { ...defaultTextStyle(), fontId: 'default', weight: 400 }
  linked.fills = [paint('#123456')]
  linked.styleRefs = { textStyle: 'Body' }

  const caption = node('text', 10, 50, 160, 30)
  caption.name = 'CaptionLinked'
  caption.text = 'Caption stays'
  caption.fontSize = 12
  caption.textStyle = { ...defaultTextStyle(), fontId: 'default', weight: 400 }
  caption.fills = [paint('#654321')]
  caption.styleRefs = { textStyle: 'Caption' }

  const unlinked = node('text', 10, 90, 160, 30)
  unlinked.name = 'Unlinked'
  unlinked.text = 'Local stays'
  unlinked.fontSize = 16
  unlinked.textStyle = { ...defaultTextStyle(), fontId: 'default', weight: 400 }
  unlinked.fills = [paint('#333333')]

  const shape = node('rectangle', 200, 10, 60, 40)
  shape.name = 'Shape'
  shape.fills = [paint('#ff5500')]
  shape.styleRefs = { fills: 'PrimaryFill' }

  for (const layer of [linked, caption, unlinked, shape]) doc.nodes[layer.id] = layer
  doc.pages[0].children = [linked.id, caption.id, unlinked.id, shape.id]
  return { doc, linked, caption, unlinked, shape }
}

it('detaches a linked local text style from a real Sketch plugin run, preserving appearance, undo/redo, FD reopen and isolation', async () => {
  const a = fixture('Project A'), b = fixture('Project B')
  const editor = new Editor(a.doc), other = new Editor(b.doc)
  let reopened: Editor | undefined
  try {
    const before = encodeDocumentBinary(editor.authoredDocument)
    const otherBefore = encodeDocumentBinary(other.authoredDocument)
    const siblingBefore = structuredClone(editor.authoredDocument.nodes[a.caption.id])
    const unlinkedBefore = structuredClone(editor.authoredDocument.nodes[a.unlinked.id])
    const systemBefore = structuredClone(editor.authoredDocument.designSystem)
    const linkedBefore = editor.authoredDocument.nodes[a.linked.id]
    const visualBefore = {
      text: linkedBefore.text,
      fontSize: linkedBefore.fontSize,
      textStyle: structuredClone(linkedBefore.textStyle),
      fills: structuredClone(linkedBefore.fills),
    }
    editor.select([a.linked.id])
    const run = await openPlugin(editor, plugin(`
      const sketch = require('sketch')
      function onRun() {
        const text = sketch.getSelectedDocument().selectedLayers.layers.find(layer => layer.type === 'Text')
        const before = { id: text.sharedStyleId, fontSize: text.style.fontSize, color: text.style.textColor, hasStyle: !!text.sharedStyle }
        text.sharedStyleId = null
        const after = { id: text.sharedStyleId, fontSize: text.style.fontSize, color: text.style.textColor, hasStyle: !!text.sharedStyle }
        const output = JSON.stringify({ before, after })
        for (let i = 0; i < output.length; i += 200) console.log(output.slice(i, i + 200))
      }
    `), { command: 'run' })
    run.close()
    const observed = JSON.parse(run.logs.join(''))
    expect(observed.before).toMatchObject({ id: 'Body', fontSize: 18, hasStyle: true })
    expect(observed.after).toMatchObject({ id: null, fontSize: 18, hasStyle: false })
    expect(observed.after.color).toBe(observed.before.color)

    const detached = editor.authoredDocument.nodes[a.linked.id]
    expect(detached.styleRefs).toBeUndefined()
    expect({
      text: detached.text,
      fontSize: detached.fontSize,
      textStyle: detached.textStyle,
      fills: detached.fills,
    }).toEqual(visualBefore)
    expect(editor.authoredDocument.nodes[a.caption.id]).toEqual(siblingBefore)
    expect(editor.authoredDocument.nodes[a.unlinked.id]).toEqual(unlinkedBefore)
    expect(editor.authoredDocument.designSystem).toEqual(systemBefore)
    expect(encodeDocumentBinary(other.authoredDocument)).toEqual(otherBefore)

    const after = encodeDocumentBinary(editor.authoredDocument)
    expect(after).not.toEqual(before)
    reopened = new Editor(decodeDocumentBinary(after) as DesignDocument)
    const coldNode = reopened.authoredDocument.nodes[a.linked.id]
    expect(coldNode.styleRefs).toBeUndefined()
    expect({
      text: coldNode.text,
      fontSize: coldNode.fontSize,
      textStyle: coldNode.textStyle,
      fills: coldNode.fills,
    }).toEqual(visualBefore)
    reopened.select([a.linked.id])
    const coldRun = await openPlugin(reopened, plugin(`
      const sketch = require('sketch')
      function onRun() {
        const text = sketch.getSelectedDocument().selectedLayers.layers[0]
        console.log(JSON.stringify({ id: text.sharedStyleId, hasStyle: text.sharedStyle !== undefined }))
      }
    `), { command: 'run' })
    coldRun.close()
    expect(JSON.parse(coldRun.logs.join(''))).toEqual({ id: null, hasStyle: false })

    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    editor.redo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(after)
  } finally {
    reopened?.dispose(); editor.dispose(); other.dispose()
  }
})

it('reads and writes local sharedStyleId for text and shape layers with real style application and preserved detach', async () => {
  const f = fixture('Shared style set get')
  const editor = new Editor(f.doc)
  try {
    const before = encodeDocumentBinary(editor.authoredDocument)
    const run = await openPlugin(editor, plugin(`
      const sketch = require('sketch')
      function onRun() {
        const doc = sketch.getSelectedDocument()
        const shape = doc.getLayerWithID(${JSON.stringify(f.shape.id)})
        const text = doc.getLayerWithID(${JSON.stringify(f.linked.id)})
        const unlinked = doc.getLayerWithID(${JSON.stringify(f.unlinked.id)})
        const observed = {
          shapeBefore: shape.sharedStyleId,
          shapeStyleId: shape.sharedStyle && shape.sharedStyle.id,
          shapeFrozen: Object.isFrozen(shape.sharedStyle),
          textBefore: text.sharedStyleId,
          unlinked: unlinked.sharedStyleId,
        }
        text.sharedStyleId = 'Caption'
        observed.textAfterSet = text.sharedStyleId
        observed.textStyleName = text.sharedStyle && text.sharedStyle.name
        observed.textFontSize = text.style.fontSize
        observed.textColor = text.style.textColor
        shape.sharedStyleId = 'AccentFill'
        observed.shapeAfterSet = shape.sharedStyleId
        observed.shapeColor = shape.style.fills[0].color
        const output = JSON.stringify(observed)
        for (let i = 0; i < output.length; i += 200) console.log(output.slice(i, i + 200))
      }
    `), { command: 'run' })
    run.close()
    expect(JSON.parse(run.logs.join(''))).toEqual({
      shapeBefore: 'PrimaryFill',
      shapeStyleId: 'PrimaryFill',
      shapeFrozen: true,
      textBefore: 'Body',
      unlinked: null,
      textAfterSet: 'Caption',
      textStyleName: 'Caption',
      textFontSize: 12,
      textColor: '#654321ff',
      shapeAfterSet: 'AccentFill',
      shapeColor: '#0055ffff',
    })
    expect(editor.authoredDocument.nodes[f.linked.id].styleRefs).toEqual({ textStyle: 'Caption' })
    expect(editor.authoredDocument.nodes[f.linked.id].fontSize).toBe(12)
    expect(editor.authoredDocument.nodes[f.linked.id].fills).toMatchObject([{ kind: 'solid', color: '#654321' }])
    const captionStyle = editor.authoredDocument.designSystem!.styles.Caption.value as TextStyle
    expect(editor.authoredDocument.nodes[f.linked.id].textStyle).toMatchObject({ fontId: captionStyle.fontId, weight: captionStyle.weight })
    expect(editor.authoredDocument.nodes[f.shape.id].styleRefs).toEqual({ fills: 'AccentFill' })
    expect(editor.authoredDocument.nodes[f.shape.id].fills).toMatchObject([{ kind: 'solid', color: '#0055ff' }])

    const styled = encodeDocumentBinary(editor.authoredDocument)
    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    editor.redo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(styled)

    const detach = await openPlugin(editor, plugin(`
      const sketch = require('sketch')
      function onRun() {
        const doc = sketch.getSelectedDocument()
        const text = doc.getLayerWithID(${JSON.stringify(f.linked.id)})
        const shape = doc.getLayerWithID(${JSON.stringify(f.shape.id)})
        text.sharedStyleId = null
        shape.sharedStyleId = null
        const output = JSON.stringify({
          textId: text.sharedStyleId, textFontSize: text.style.fontSize, textColor: text.style.textColor,
          shapeId: shape.sharedStyleId, shapeColor: shape.style.fills[0].color,
        })
        for (let i = 0; i < output.length; i += 200) console.log(output.slice(i, i + 200))
      }
    `), { command: 'run' })
    detach.close()
    expect(JSON.parse(detach.logs.join(''))).toEqual({
      textId: null, textFontSize: 12, textColor: '#654321ff',
      shapeId: null, shapeColor: '#0055ffff',
    })
    expect(editor.authoredDocument.nodes[f.linked.id].styleRefs).toBeUndefined()
    expect(editor.authoredDocument.nodes[f.linked.id].fontSize).toBe(12)
    expect(editor.authoredDocument.nodes[f.linked.id].fills).toMatchObject([{ kind: 'solid', color: '#654321' }])
    expect(editor.authoredDocument.nodes[f.shape.id].styleRefs).toBeUndefined()
    expect(editor.authoredDocument.nodes[f.shape.id].fills).toMatchObject([{ kind: 'solid', color: '#0055ff' }])

    const detached = encodeDocumentBinary(editor.authoredDocument)
    const reopened = new Editor(decodeDocumentBinary(detached) as DesignDocument)
    try {
      expect(reopened.authoredDocument.nodes[f.linked.id].styleRefs).toBeUndefined()
      expect(reopened.authoredDocument.nodes[f.linked.id].fontSize).toBe(12)
      expect(reopened.authoredDocument.nodes[f.shape.id].styleRefs).toBeUndefined()
      expect(reopened.authoredDocument.nodes[f.shape.id].fills).toMatchObject([{ kind: 'solid', color: '#0055ff' }])
    } finally { reopened.dispose() }
    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(styled)
    editor.redo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(detached)
  } finally { editor.dispose() }
})

it('keeps unlinked text and cancelled detach unchanged with no undo entry', async () => {
  const f = fixture('Unlinked and cancel')
  const editor = new Editor(f.doc)
  try {
    const before = encodeDocumentBinary(editor.authoredDocument)
    editor.select([f.unlinked.id])
    const unlinkedRun = await openPlugin(editor, plugin(`
      const sketch = require('sketch')
      function onRun() {
        const text = sketch.getSelectedDocument().selectedLayers.layers[0]
        text.sharedStyleId = null
        console.log(JSON.stringify({ id: text.sharedStyleId }))
      }
    `), { command: 'run' })
    unlinkedRun.close()
    expect(JSON.parse(unlinkedRun.logs.join(''))).toEqual({ id: null })
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    expect(editor.canUndo).toBe(false)

    editor.select([f.linked.id])
    const cancelBundle = plugin(`
      const sketch = require('sketch')
      function onRun() {
        const text = sketch.getSelectedDocument().selectedLayers.layers[0]
        sketch.UI.getInputFromUser('Detach shared style?', { initialValue: 'yes' }, function (err) {
          if (!err) text.sharedStyleId = null
        })
      }
    `)
    const cancelled = await openPlugin(editor, cancelBundle, {
      command: 'run',
      onPromptInput: async (): Promise<PluginPromptResult> => ({ cancelled: true }),
    })
    cancelled.close()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    expect(editor.canUndo).toBe(false)

    const confirmed = await openPlugin(editor, cancelBundle, {
      command: 'run',
      onPromptInput: async (): Promise<PluginPromptResult> => ({ cancelled: false, value: 'yes' }),
    })
    confirmed.close()
    expect(editor.authoredDocument.nodes[f.linked.id].styleRefs).toBeUndefined()
    expect(editor.canUndo).toBe(true)
    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
  } finally { editor.dispose() }
})

it('fails closed for unknown, wrong-kind and cross-project shared styles without mutating documents', async () => {
  const f = fixture('Fail closed')
  const foreign = fixture('Foreign project')
  const system = f.doc.designSystem!
  system.styles.ForeignBody = { kind: 'text', name: 'ForeignBody', value: { ...defaultTextStyle(), fontId: 'default', fontSize: 20 } }
  system.sketchContainers = { foreignTextStyles: [{ libraryID: 'lib', remoteStyleID: 'x', localSharedStyle: { do_objectID: 'ForeignBody' } }] }
  const editor = new Editor(f.doc), other = new Editor(foreign.doc)
  try {
    const before = encodeDocumentBinary(editor.authoredDocument)
    const otherBefore = encodeDocumentBinary(other.authoredDocument)
    const run = await openPlugin(editor, plugin(`
      const sketch = require('sketch')
      function onRun() {
        const doc = sketch.getSelectedDocument()
        const text = doc.getLayerWithID(${JSON.stringify(f.linked.id)})
        const shape = doc.getLayerWithID(${JSON.stringify(f.shape.id)})
        const attempts = [
          () => { text.sharedStyleId = 'Missing' },
          () => { text.sharedStyleId = 'PrimaryFill' },
          () => { shape.sharedStyleId = 'Body' },
          () => { text.sharedStyleId = 'ForeignBody' },
          () => { text.sharedStyleId = undefined },
          () => { text.sharedStyleId = 42 },
        ]
        const results = attempts.map(function (attempt) {
          try { attempt(); return 'ok' }
          catch (error) { return String(error && error.message || error) }
        })
        const output = JSON.stringify(results)
        for (let i = 0; i < output.length; i += 200) console.log(output.slice(i, i + 200))
      }
    `), { command: 'run' })
    run.close()
    const results = JSON.parse(run.logs.join('')) as string[]
    expect(results).toHaveLength(6)
    expect(results.every(result => result !== 'ok' && result.includes('sharedStyleId'))).toBe(true)
    expect(results[0]).toContain('invalid_value')
    expect(results[1]).toContain('local text style')
    expect(results[2]).toContain('local layer style')
    expect(results[3]).toContain('local text style')
    expect(results[4]).toContain('shared style id or null')
    expect(results[5]).toContain('shared style id or null')
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    expect(encodeDocumentBinary(other.authoredDocument)).toEqual(otherBefore)
    expect(editor.canUndo).toBe(false)
  } finally { editor.dispose(); other.dispose() }
})
