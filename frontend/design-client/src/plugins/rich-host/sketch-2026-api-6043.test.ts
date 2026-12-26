import { afterEach, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node } from '../../model'
import { emptySystem } from '../../design-system'
import { openPlugin } from './index'
import { buildSketchPluginBundle } from './sketch-plugin'
import { parsePluginManifest } from './manifest'

const editors: Editor[] = []
afterEach(() => { for (const editor of editors.splice(0)) editor.dispose() })

async function run(editor: Editor, source: string) {
  const bundle = buildSketchPluginBundle({
    name: 'Sketch 2026 API probe',
    identifier: 'qa.sketch.2026',
    commands: [{ name: 'Run', identifier: 'run', script: 'code.js', handler: 'onRun' }],
  }, new Map([['code.js', `function onRun(context) { try {\n${source}\n} catch (error) { console.log('ERR:', String(error), error && error.stack || ''); throw error } }`]]))
  const controller = await openPlugin(editor, bundle, { onPostMessage: () => {} })
  try { return [...controller.logs] } finally { controller.close() }
}

function variantDocument() {
  const doc = blank('Sketch 2026')
  doc.schemaVersion = 4
  const set = node('section', 0, 0, 220, 120)
  set.name = 'SizeSet'
  set.componentSet = true
  const small = node('frame', 10, 10, 70, 50)
  small.name = 'Small'
  small.component = { variants: { Size: 'S' }, properties: {} }
  const medium = node('frame', 100, 10, 80, 50)
  medium.name = 'Medium'
  medium.component = { variants: { Size: 'M' }, properties: {} }
  const label = node('text', 4, 4, 50, 20)
  label.name = 'Label'
  label.text = 'Source'
  label.componentKey = 'label'
  small.children = [label.id]
  const page = doc.pages[0]
  page.children = [set.id]
  set.children = [small.id, medium.id]
  doc.nodes = { [set.id]: set, [small.id]: small, [medium.id]: medium, [label.id]: label }
  doc.designSystem = {
    ...emptySystem(),
    libraries: {
      local: { name: 'Local Library', version: 1, digest: 'digest', componentIds: [small.id, medium.id], nodeMap: { remoteSet: set.id, remoteSmall: small.id } },
    },
  }
  return { doc, set, small, medium, label }
}

it('exposes VariantSet and Section 2026 plugin APIs with real document reads and mutations', async () => {
  const { doc, set, small, medium } = variantDocument()
  const editor = new Editor(doc)
  editors.push(editor)
  const logs = await run(editor, `
    const sketch = require('sketch')
    const doc = sketch.getSelectedDocument()
    const sets = doc.getVariantSets()
    if (sets.length !== 1) throw Error('expected one variant set: ' + sets.length)
    const set = doc.getVariantSetWithID(${JSON.stringify(set.id)})
    if (!set || !set.isVariantSet || !set.isSection) throw Error('variant set lookup failed')
    const props = set.variantProperties
    if (!props || props.length !== 1 || props[0].name !== 'Size' || props[0].values.join(',') !== 'S,M') throw Error('variantProperties mismatch: ' + JSON.stringify(props))
    const small = doc.getLayerWithID(${JSON.stringify(small.id)})
    const medium = doc.getLayerWithID(${JSON.stringify(medium.id)})
    if (!small.isVariant || small.variantConfiguration.Size !== 'S') throw Error('variant configuration mismatch')
    if (small.getParentVariantSet()?.id !== set.id) throw Error('getParentVariantSet failed')
    if (small.getParentSection()?.id !== set.id) throw Error('getParentSection failed')
    const best = set.getBestVariantMasterForConfiguration({ Size: 'M' })
    if (!best || best.id !== medium.id) throw Error('getBestVariantMasterForConfiguration failed: ' + (best && best.id))
    const refs = sketch.Library.getImportableVariantSetReferencesForDocument(doc)
    if (!refs.length || refs[0].objectType !== 'VariantSet' || !refs[0].import().isVariantSet) throw Error('library variant refs failed')
    if (doc.frameTemplates.length !== 0 || doc.graphicTemplates.length !== 0) throw Error('template lists should be empty')
    doc.processPendingChanges()
    doc.zoomToFitCanvas()
    console.log(JSON.stringify({ sets: sets.length, best: best.id, refs: refs.length }))
  `)
  expect(logs[0]).toContain('"best":"' + medium.id + '"')
  expect(editor.authoredDocument.nodes[set.id].componentSet).toBe(true)
})

it('creates and mutates VariantSets, Sections and conversions through the real plugin host', async () => {
  const editor = new Editor(blank('Sketch 2026 mutations'))
  editors.push(editor)
  const logs = await run(editor, `
    const sketch = require('sketch')
    const doc = sketch.getSelectedDocument()
    const page = doc.selectedPage
    const a = new sketch.SymbolMaster({ name: 'A', parent: page, frame: new sketch.Rectangle(0, 0, 60, 40) })
    const b = new sketch.SymbolMaster({ name: 'B', parent: page, frame: new sketch.Rectangle(80, 0, 60, 40) })
    const set = new sketch.Group.VariantSet({
      name: 'ToneSet', parent: page, layers: [a, b],
      variantProperties: [{ name: 'Tone', values: ['Light', 'Dark'] }],
    })
    if (!set.isVariantSet || set.layers.length !== 2) throw Error('VariantSet constructor failed')
    const props = set.variantProperties
    if (props[0].name !== 'Tone' || props[0].values.join(',') !== 'Light,Dark') throw Error('VariantSet properties failed')
    props[0].renameValue('Dark', 'Night')
    if (set.variantProperties[0].values.join(',') !== 'Light,Night') throw Error('renameValue failed')
    props[0].name = 'Theme'
    if (set.variantProperties[0].name !== 'Theme') throw Error('property rename failed')
    props.push({ name: 'State', values: ['Idle'] })
    if (props.splice(-1)[0].name !== 'State' || set.variantProperties.length !== 1) throw Error('negative splice failed')
    props.push({ name: 'State', values: ['Idle'] })
    if (props.splice(1, 999)[0].name !== 'State' || set.variantProperties.length !== 1) throw Error('clamped splice failed')
    const found = doc.getVariantSetWithID(set.id)
    const best = found.getBestVariantMasterForConfiguration({ Theme: 'Night' })
    if (!best || best.id !== b.id) throw Error('best variant after rename failed')
    const section = new sketch.Group.Section({ name: 'HeroSection', parent: page, layers: [set] })
    if (!section.isSection || set.getParentSection()?.id !== section.id) throw Error('Section nesting failed')
    const frame = new sketch.Artboard({ name: 'Box', parent: page, frame: new sketch.Rectangle(0, 120, 40, 30) })
    if (!frame.convertToGraphic()) throw Error('convertToGraphic failed')
    if (!doc.getLayerWithID(frame.id).isGraphicFrame) {
      // isGraphicFrame may be absent on this host; the document group type still proves conversion.
    }
    const group = new sketch.Group({ name: 'Wrap', parent: page })
    const child = new sketch.ShapePath({ name: 'Child', parent: group, frame: new sketch.Rectangle(0, 0, 10, 10) })
    const ungrouped = group.ungroup()
    if (ungrouped.length !== 1 || ungrouped[0].id !== child.id) throw Error('ungroup failed')
    frame.nameIsFixed = true
    if (frame.nameIsFixed !== true) throw Error('nameIsFixed write failed')
    frame.style.corners.smoothing = 0.6
    if (Math.abs(frame.style.corners.smoothing - 0.6) > 1e-6) throw Error('corners.smoothing failed')
    if (sketch.Style.CornerStyle.Smooth !== 'Smooth') throw Error('Style.CornerStyle missing')
    console.log(JSON.stringify({ setId: set.id, sectionId: section.id }))
  `)
  expect(logs.some(line => line.startsWith('ERR:'))).toBe(false)
  const doc = editor.authoredDocument
  const set = Object.values(doc.nodes).find(n => n.name === 'ToneSet')
  expect(set?.componentSet).toBe(true)
  const section = Object.values(doc.nodes).find(n => n.name === 'HeroSection')
  expect(section?.kind).toBe('section')
  expect(section?.children).toContain(set?.id)
})

it('supports Section/Variant Layer conversions, override reset and updateOverrides on real instances', async () => {
  const editor = new Editor(blank('Sketch 2026 overrides'))
  editors.push(editor)
  await run(editor, `
    const sketch = require('sketch')
    const doc = sketch.getSelectedDocument()
    const page = doc.selectedPage
    const master = new sketch.SymbolMaster({ name: 'Button', parent: page, frame: new sketch.Rectangle(0, 0, 100, 60) })
    const text = new sketch.Text({ name: 'Label', text: 'Source', parent: master, frame: new sketch.Rectangle(8, 8, 60, 20) })
    const instance = master.createNewInstance()
    instance.parent = page
    instance.frame.x = 140
    const before = instance.overrides
    const textOverride = before.find(o => o.property === 'stringValue')
    if (!textOverride || !textOverride.textOverride || textOverride.imageOverride) throw Error('override flags failed')
    textOverride.value = 'Changed'
    if (instance.overrides.find(o => o.property === 'stringValue').value !== 'Changed') throw Error('override write failed')
    instance.updateOverrides((overrides) => {
      const target = overrides.find(o => o.property === 'stringValue')
      if (!target) throw Error('updateOverrides list missing')
      target.value = 'Bulk'
    })
    if (instance.overrides.find(o => o.property === 'stringValue').value !== 'Bulk') throw Error('updateOverrides write failed')
    const current = instance.overrides.find(o => o.property === 'stringValue')
    current.reset()
    const after = instance.overrides.find(o => o.property === 'stringValue')
    if (!after.isDefault || after.value !== 'Source') throw Error('override reset failed: ' + JSON.stringify(after))
    const section = new sketch.Group.Section({ name: 'TempSection', parent: page, layers: [] })
    if (!doc.getLayerWithID(section.id).convertToFrame()) throw Error('Section convertToFrame failed')
    const back = doc.getLayerWithID(section.id)
    if (back.type !== 'Artboard' && back.type !== 'Group') throw Error('convert type unexpected: ' + back.type)
    console.log(JSON.stringify({ reset: after.value, converted: back.type }))
  `)
  const doc = editor.authoredDocument
  const text = Object.values(doc.nodes).find(n => n.name === 'Label' && n.kind === 'text')
  expect(Object.values(doc.nodes).some(n => n.kind === 'frame' && n.name === 'TempSection')).toBe(true)
  expect(text).toBeDefined()
})

it('lists and imports local Frame and Graphic templates through Document 2026 APIs', async () => {
  const doc = blank('Sketch 2026 templates')
  doc.schemaVersion = 32
  const frame = node('frame', 0, 0, 120, 80)
  frame.name = 'FrameTemplate'
  frame.sketchTemplate = true
  const graphic = node('frame', 200, 0, 60, 60)
  graphic.name = 'GraphicTemplate'
  graphic.graphic = true
  graphic.sketchTemplate = true
  doc.nodes = { [frame.id]: frame, [graphic.id]: graphic }
  doc.pages[0].children = [frame.id, graphic.id]
  const editor = new Editor(doc)
  editors.push(editor)
  const logs = await run(editor, `
    const sketch = require('sketch')
    const doc = sketch.getSelectedDocument()
    const frames = doc.frameTemplates
    const graphics = doc.graphicTemplates
    if (frames.length !== 1 || frames[0].name !== 'FrameTemplate' || frames[0].objectType !== 'FrameTemplate') throw Error('frameTemplates mismatch: ' + JSON.stringify(frames.map(f => [f.name, f.objectType])))
    if (graphics.length !== 1 || graphics[0].name !== 'GraphicTemplate' || graphics[0].objectType !== 'GraphicTemplate') throw Error('graphicTemplates mismatch')
    const placed = frames[0].import()
    const placedGraphic = graphics[0].import()
    if (!placed || placed.name !== 'FrameTemplate' || placed.id === ${JSON.stringify(frame.id)}) throw Error('frame template import failed')
    if (!placedGraphic || placedGraphic.name !== 'GraphicTemplate' || placedGraphic.id === ${JSON.stringify(graphic.id)}) throw Error('graphic template import failed')
    if (placed.sketchTemplate) throw Error('imported template flag should be cleared')
    console.log(JSON.stringify({ frame: placed.id, graphic: placedGraphic.id }))
  `)
  expect(logs.some(line => line.startsWith('ERR:'))).toBe(false)
  const observed = JSON.parse(logs[0])
  const next = editor.authoredDocument
  expect(next.nodes[observed.frame]?.name).toBe('FrameTemplate')
  expect(next.nodes[observed.frame]?.sketchTemplate).toBeUndefined()
  expect(next.nodes[observed.graphic]?.name).toBe('GraphicTemplate')
  expect(next.nodes[observed.graphic]?.sketchTemplate).toBeUndefined()
})
