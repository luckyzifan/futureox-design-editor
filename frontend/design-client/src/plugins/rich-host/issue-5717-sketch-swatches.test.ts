import { afterEach, describe, expect, it } from 'vitest'
import { emptySystem } from '../../design-system'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, paint, type DesignDocument } from '../../model'
import { openPlugin } from './index'
import { buildSketchPluginBundle } from './sketch-plugin'

const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

function makeEditor(doc = blank('Issue 5717')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function pluginBundle(script: string) {
  return buildSketchPluginBundle({
    name: 'Issue 5717 Swatch probe',
    identifier: 'qa.sketch.issue-5717',
    version: '1.0.0',
    commands: [{ identifier: 'run', name: 'Run', script: 'main.js', handler: 'onRun' }],
  }, new Map([['main.js', script]]))
}

function emit(script: string, expression: string) {
  return `
    const sketch = require('sketch')
    function onRun() {
      ${script}
      const text = JSON.stringify(${expression})
      for (let i = 0; i < text.length; i += 180) console.log(text.slice(i, i + 180))
    }
  `
}

async function runScript(editor: Editor, script: string) {
  const run = await openPlugin(editor, pluginBundle(script))
  try {
    return run.logs.join('')
  } finally {
    run.close()
  }
}

function localSwatchDoc(options: {
  activeMode?: string
  modes?: string[]
  values?: Record<string, string>
  bound?: boolean
  fill?: string
} = {}) {
  const doc = blank('Local swatches')
  doc.schemaVersion = 38
  const system = doc.designSystem = emptySystem()
  const modes = options.modes ?? ['Default']
  system.collections.Theme = { name: 'Theme', modes, defaultMode: modes[0] }
  system.activeModes.Theme = options.activeMode ?? modes[0]
  system.variables.primary = {
    name: 'primary',
    collection: 'Theme',
    kind: 'color',
    values: options.values ?? { Default: '#ff5500' },
  }
  const rect = node('rectangle', 0, 0, 80, 60)
  rect.name = 'Bound'
  rect.fills = [paint(options.fill ?? (options.bound === false ? '#000000' : '#ff5500'))]
  if (options.bound !== false) rect.bindings = { 'fills.0.color': 'primary' }
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  return { doc, rect }
}

describe('#5717 Sketch Document.swatches local color variables', () => {
  it('exposes local variable names, resolved colors, referencingColor and fill swatch identity', async () => {
    const { doc, rect } = localSwatchDoc()
    const editor = makeEditor(doc)
    editor.select([rect.id])
    const before = encodeDocumentBinary(editor.authoredDocument)
    const output = await runScript(editor, emit(`
      const doc = sketch.getSelectedDocument()
      const swatches = doc.swatches
      const swatch = swatches.find(function (item) { return item.name === 'primary' })
      const fill = doc.getLayersNamed('Bound')[0].style.fills[0]
      const ref = swatch.referencingColor
      const observed = {
        isArray: Array.isArray(swatches),
        length: swatches.length,
        swatch: { id: swatch.id, name: swatch.name, color: swatch.color, type: swatch.type },
        ref: {
          object: typeof ref === 'object',
          red: ref.red(),
          alpha: ref.alpha(),
          color: String(ref),
          swatchID: ref.swatchID(),
        },
        fill: {
          color: fill.color,
          swatchId: fill.swatch && fill.swatch.id,
          swatchName: fill.swatch && fill.swatch.name,
          swatchColor: fill.swatch && fill.swatch.color,
        },
        constructorType: typeof sketch.Swatch,
        instantiateId: sketch.Swatch.instantiate(swatch.id, doc.getLayersNamed('Bound')[0]).id,
      }
    `, 'observed'))
    expect(JSON.parse(output)).toEqual({
      isArray: true,
      length: 1,
      swatch: { id: 'primary', name: 'primary', color: '#ff5500ff', type: 'Swatch' },
      ref: { object: true, red: 1, alpha: 1, color: '#ff5500ff', swatchID: 'primary' },
      fill: { color: '#ff5500ff', swatchId: 'primary', swatchName: 'primary', swatchColor: '#ff5500ff' },
      constructorType: 'function',
      instantiateId: 'primary',
    })
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    expect(editor.canUndo).toBe(false)
  })

  it('resolves multi-mode swatch colors per active mode and rejects multi-mode color writes', async () => {
    const values = { Default: '#ff5500', Dark: '#112233' }
    const modes = ['Default', 'Dark']
    for (const [activeMode, expected] of [['Default', '#ff5500ff'], ['Dark', '#112233ff']] as const) {
      const { doc, rect } = localSwatchDoc({ modes, values, activeMode, fill: expected.slice(0, 7) })
      const editor = makeEditor(doc)
      editor.select([rect.id])
      const output = await runScript(editor, emit(`
        const doc = sketch.getSelectedDocument()
        const swatch = doc.swatches[0]
        const fill = doc.getLayersNamed('Bound')[0].style.fills[0]
        const observed = { swatchColor: swatch.color, fillColor: fill.color, swatchId: fill.swatch && fill.swatch.id }
      `, 'observed'))
      expect(JSON.parse(output)).toEqual({ swatchColor: expected, fillColor: expected, swatchId: 'primary' })
    }
    const { doc } = localSwatchDoc({ modes, values, activeMode: 'Dark' })
    const editor = makeEditor(doc)
    const before = encodeDocumentBinary(editor.authoredDocument)
    await expect(openPlugin(editor, pluginBundle(`
      const sketch = require('sketch')
      function onRun() {
        sketch.getSelectedDocument().swatches[0].color = '#00ff00ff'
      }
    `))).rejects.toMatchObject({
      code: 'unsupported_api',
      message: expect.stringContaining('multi-mode'),
    })
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    expect(editor.canUndo).toBe(false)
  })

  it('binds referencingColor and fill.swatch writes to the original variable identity', async () => {
    const { doc, rect } = localSwatchDoc({ bound: false })
    const live = node('rectangle', 100, 0, 80, 60)
    live.name = 'Live'
    live.fills = [paint('#000000')]
    doc.nodes[live.id] = live
    doc.pages[0].children.push(live.id)
    const editor = makeEditor(doc)
    const output = await runScript(editor, emit(`
      const doc = sketch.getSelectedDocument()
      const swatch = doc.swatches[0]
      const arrayBound = doc.getLayersNamed('Bound')[0]
      arrayBound.style.fills = [{ fillType: 'Color', color: swatch.referencingColor }]
      const arrayFill = arrayBound.style.fills[0]
      const liveBound = doc.getLayersNamed('Live')[0]
      liveBound.style.fills[0].swatch = swatch
      const liveFill = liveBound.style.fills[0]
      liveBound.style.fills[0].color = swatch.referencingColor
      const recoloredFill = liveBound.style.fills[0]
      const observed = {
        arrayFill: { color: arrayFill.color, swatchId: arrayFill.swatch && arrayFill.swatch.id },
        liveFill: { color: liveFill.color, swatchId: liveFill.swatch && liveFill.swatch.id },
        recoloredFill: { color: recoloredFill.color, swatchId: recoloredFill.swatch && recoloredFill.swatch.id },
      }
    `, 'observed'))
    expect(JSON.parse(output)).toEqual({
      arrayFill: { color: '#ff5500ff', swatchId: 'primary' },
      liveFill: { color: '#ff5500ff', swatchId: 'primary' },
      recoloredFill: { color: '#ff5500ff', swatchId: 'primary' },
    })
    for (const id of [rect.id, live.id]) {
      expect(editor.authoredDocument.nodes[id].bindings).toEqual({ 'fills.0.color': 'primary' })
      expect(editor.authoredDocument.nodes[id].fills[0].color).toBe('#ff5500')
    }
    const readback = await runScript(editor, emit(`
      const doc = sketch.getSelectedDocument()
      const observed = ['Bound', 'Live'].map(function (name) {
        const fill = doc.getLayersNamed(name)[0].style.fills[0]
        return { name: name, color: fill.color, swatchId: fill.swatch && fill.swatch.id }
      })
    `, 'observed'))
    expect(JSON.parse(readback)).toEqual([
      { name: 'Bound', color: '#ff5500ff', swatchId: 'primary' },
      { name: 'Live', color: '#ff5500ff', swatchId: 'primary' },
    ])
  })

  it('propagates swatch name/color mutations, persists them, and round-trips undo atomically', async () => {
    const { doc, rect } = localSwatchDoc()
    const editor = makeEditor(doc)
    const before = encodeDocumentBinary(editor.authoredDocument)
    const output = await runScript(editor, emit(`
      const doc = sketch.getSelectedDocument()
      const swatch = doc.swatches.find(function (item) { return item.name === 'primary' })
      const rect = doc.getLayersNamed('Bound')[0]
      const before = { color: swatch.color, fill: rect.style.fills[0].color }
      swatch.color = '#00aa55ff'
      swatch.name = 'Brand/Primary'
      const after = {
        color: swatch.color,
        name: swatch.name,
        fill: rect.style.fills[0].color,
        fillSwatchId: rect.style.fills[0].swatch && rect.style.fills[0].swatch.id,
      }
      const observed = { before: before, after: after }
    `, 'observed'))
    expect(JSON.parse(output)).toEqual({
      before: { color: '#ff5500ff', fill: '#ff5500ff' },
      after: { color: '#00aa55ff', name: 'Brand/Primary', fill: '#00aa55ff', fillSwatchId: 'primary' },
    })
    expect(editor.authoredDocument.designSystem!.variables.primary).toMatchObject({
      name: 'Brand/Primary',
      collection: 'Theme',
      kind: 'color',
      values: { Default: '#00aa55' },
    })
    expect(editor.authoredDocument.nodes[rect.id].bindings).toEqual({ 'fills.0.color': 'primary' })
    expect(editor.authoredDocument.nodes[rect.id].fills[0].color).toBe('#00aa55')
    expect(editor.canUndo).toBe(true)
    const after = encodeDocumentBinary(editor.authoredDocument)
    expect(after).not.toEqual(before)

    const reopened = new Editor(decodeDocumentBinary(after) as DesignDocument)
    editors.push(reopened)
    const persisted = await runScript(reopened, emit(`
      const doc = sketch.getSelectedDocument()
      const swatch = doc.swatches[0]
      const fill = doc.getLayersNamed('Bound')[0].style.fills[0]
      const observed = {
        id: swatch.id,
        name: swatch.name,
        color: swatch.color,
        fillColor: fill.color,
        fillSwatchId: fill.swatch && fill.swatch.id,
      }
    `, 'observed'))
    expect(JSON.parse(persisted)).toEqual({
      id: 'primary',
      name: 'Brand/Primary',
      color: '#00aa55ff',
      fillColor: '#00aa55ff',
      fillSwatchId: 'primary',
    })

    expect(editor.undo()?.status).toBe('committed')
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    expect(editor.authoredDocument.designSystem!.variables.primary.name).toBe('primary')
    expect(editor.authoredDocument.designSystem!.variables.primary.values.Default).toBe('#ff5500')
    expect(editor.authoredDocument.nodes[rect.id].fills[0].color).toBe('#ff5500')
    expect(editor.redo()?.status).toBe('committed')
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(after)
  })

  it('fails closed for external swatches unsupported array writes and new Swatch creation', async () => {
    const external = localSwatchDoc()
    external.doc.designSystem!.sketchContainers = {
      foreignSwatches: [{
        libraryID: 'LIBRARY',
        remoteSwatchID: 'REMOTE',
        localSwatch: { do_objectID: 'WIRE', name: 'Remote', value: {} },
      }],
    }
    const externalEditor = makeEditor(external.doc)
    const beforeExternal = encodeDocumentBinary(externalEditor.authoredDocument)
    await expect(openPlugin(externalEditor, pluginBundle(`
      const sketch = require('sketch')
      function onRun() { sketch.getSelectedDocument().swatches }
    `))).rejects.toMatchObject({
      code: 'unsupported_api',
      message: expect.stringContaining('external libraries'),
    })
    expect(encodeDocumentBinary(externalEditor.authoredDocument)).toEqual(beforeExternal)
    expect(externalEditor.canUndo).toBe(false)

    const local = localSwatchDoc()
    const localEditor = makeEditor(local.doc)
    const beforeLocal = encodeDocumentBinary(localEditor.authoredDocument)
    for (const operation of [
      "sketch.getSelectedDocument().swatches.push({ name: 'New', color: '#ffffff' })",
      "sketch.getSelectedDocument().swatches = []",
      "sketch.Swatch.from({ name: 'New', color: '#ffffff' })",
    ]) {
      await expect(openPlugin(localEditor, pluginBundle(`
        const sketch = require('sketch')
        function onRun() { ${operation} }
      `))).rejects.toMatchObject({
        code: 'unsupported_api',
        message: expect.stringContaining('not supported'),
      })
      expect(encodeDocumentBinary(localEditor.authoredDocument)).toEqual(beforeLocal)
      expect(localEditor.canUndo).toBe(false)
    }
  })
})
