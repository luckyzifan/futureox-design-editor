import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node } from '../../model'
import { worldMatrix } from '../../geometry'
import { openPlugin } from './index'
import { parsePluginManifest, pluginBundleFromSources } from './manifest'
import { buildSketchPluginBundle } from './sketch-plugin'

function bundle(code: string) {
  return buildSketchPluginBundle({
    name: 'Sketch page frame enumeration', identifier: 'local.qa.sketch.page-frames',
    commands: [{ identifier: 'run', name: 'Run', script: 'probe.js', handler: 'onRun' }],
  }, new Map([['probe.js', `const sketch = require('sketch'); function onRun() { ${code} }`]]))
}

it('reads page-level Frames and Graphics in order without changing document, selection or redo', async () => {
  if (process.env.FUTUREOX_EXPECT_KERNEL_SHA256) {
    const bytes = readFileSync(new URL('../../generated/design-kernel/design_kernel_bg.wasm', import.meta.url))
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(process.env.FUTUREOX_EXPECT_KERNEL_SHA256)
  }
  const doc = blank('Sketch page frame enumeration')
  doc.schemaVersion = 23
  const mixed = doc.pages[0]
  mixed.name = 'Mixed'
  const other = { ...blank().pages[0], name: 'Other' }
  const empty = { ...blank().pages[0], name: 'Empty' }
  doc.pages.push(other, empty)
  const outer = node('frame', 30, 40, 100, 100)
  const nested = node('frame', 5, 8, 20, 20)
  const nestedGraphic = node('frame', 5, 35, 12, 12)
  const graphic = node('frame', 160, 44, 64, 64)
  const rect = node('rectangle', 250, 50, 20, 20)
  const group = node('group', 5, 5, 35, 35)
  const child = node('rectangle', 0, 0, 12, 12)
  const foreign = node('frame', 325, 65, 100, 100)
  graphic.graphic = true
  nestedGraphic.graphic = true
  for (const [name, value] of Object.entries({ outer, nested, nestedGraphic, graphic, rect, group, child, foreign })) {
    doc.nodes[value.id] = value
    value.name = name
  }
  outer.children.push(nested.id, nestedGraphic.id)
  group.children.push(child.id)
  mixed.children.push(graphic.id, rect.id, group.id, outer.id)
  other.children.push(foreign.id)
  const editor = new Editor(doc)
  try {
    const manifest = parsePluginManifest({ name: 'History seed', id: 'local.qa.history.seed', api: '1.0.0', main: 'seed.js' })
    const seed = await openPlugin(editor, pluginBundleFromSources(manifest, new Map([['seed.js', `
      figma.getNodeById(${JSON.stringify(outer.id)}).name = 'Temporary rename'
      figma.closePlugin()
    `]])))
    seed.close()
    editor.undo()
    editor.select([outer.id])
    expect(editor.canRedo).toBe(true)
    expect(editor.authoredDocument.nodes[graphic.id].graphic).toBe(true)
    expect(editor.authoredDocument.nodes[nestedGraphic.id].graphic).toBe(true)
    expect(worldMatrix(editor.authoredDocument, nested.id)).toEqual([1, 0, 0, 1, 35, 48])
    const snapshot = () => ({
      json: JSON.stringify(editor.authoredDocument),
      revision: editor.state.version, page: editor.state.page, selection: [...editor.state.selection],
      history: [editor.canUndo, editor.canRedo, editor.undoLabel, editor.redoLabel, editor.historyFrameBytes],
    })
    const before = snapshot()
    const result = await openPlugin(editor, bundle(`
      const doc = sketch.getSelectedDocument()
      for (const page of doc.pages) {
        const rows = []
        page.canvasLevelFrames.forEach((container) => {
          rows.push([container.name, container.id, doc.getLayerWithID(container.id).id === container.id, container.parent.id === page.id])
        })
        console.log(JSON.stringify({ page: page.name, rows, repeat: page.canvasLevelFrames.map(container => container.id) }))
      }
    `))
    try {
      const observations = result.logs.map(line => JSON.parse(line))
      expect(observations).toEqual([
        { page: 'Mixed', repeat: [graphic.id, outer.id], rows: [['graphic', graphic.id, true, true], ['outer', outer.id, true, true]] },
        { page: 'Other', repeat: [foreign.id], rows: [['foreign', foreign.id, true, true]] },
        { page: 'Empty', repeat: [], rows: [] },
      ])
      console.log('SKETCH_PAGE_QUERY ' + JSON.stringify(observations.map(({ page, rows }) =>
        [page, rows.map((row: [string, string, boolean, boolean]) => row[0])])))
    } finally { result.close() }
    expect(snapshot()).toEqual(before)
    editor.redo()
    expect(editor.authoredDocument.nodes[outer.id].name).toBe('Temporary rename')
  } finally { editor.dispose() }
})

it('does not return an Artboard newly nested under an ordinary Group in the same turn', async () => {
  const editor = new Editor(blank('Sketch Page nested artboard'))
  try {
    const result = await openPlugin(editor, bundle(`
      const page = sketch.getSelectedDocument().selectedPage
      const group = new sketch.Group({ parent:page, name:'regular group' })
      new sketch.Artboard({ parent:group, name:'nested Artboard' })
      const top = new sketch.Artboard({ parent:page, name:'root Artboard' })
      const actual = page.canvasLevelFrames.map(container => container.id)
      if (actual.length !== 1 || actual[0] !== top.id) throw Error('nested Artboard misclassified')
      console.log(JSON.stringify({ direct: page.canvasLevelFrames.map(layer => layer.name),
        legacy: sketch.find('Artboard', page).map(layer => layer.name) }))
    `))
    try {
      expect(result.logs.map(line => JSON.parse(line))).toEqual([
        { direct: ['root Artboard'], legacy: ['nested Artboard', 'root Artboard'] },
      ])
      console.log('SKETCH_PAGE_SAME_TURN ' + result.logs[0])
    } finally { result.close() }
  } finally { editor.dispose() }
})
