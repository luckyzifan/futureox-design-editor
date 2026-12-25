import { expect, test } from 'vitest'
import { unzipSync, strFromU8 } from 'fflate'
import { buildAppMenuBarModel } from './app-menu-bar'
import { designTemplateSummaries } from './design-templates'
import { documentFromTemplate } from './figma-templates'
import { blank, node, paint, validateDocument } from './model'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { export_fig_json, export_sketch_json } from './generated/design-kernel/design_kernel'
import { importFig } from './import-fig'
import { importFigVariableNodes } from './import-fig-document'
import { buildTemplatePreview } from './home-template-preview'
import {
  applyBuiltinSketchLibraries,
  builtinSketchLibraries,
  builtinSketchLibraryName,
} from './sketch-builtin-libraries'
import { duplicateSwatches, localSwatches, setSketchColorModeValue } from './SketchSwatchActions'
import { sketchTemplateTargetGate, sketchTemplates, replaceSketchTemplateWith } from './sketch-templates'

test('#5883 shipped product templates are real editable designs resolved by documentFromTemplate', () => {
  const summaries = designTemplateSummaries('en')
  expect(summaries.length).toBeGreaterThanOrEqual(4)
  for (const summary of summaries) {
    const document = documentFromTemplate(summary.id, 'en')
    validateDocument(document)
    const nodes = Object.values(document.nodes)
    expect(nodes.filter(item => item.kind === 'text').length, summary.id).toBeGreaterThan(2)
    expect(nodes.length, summary.id).toBeGreaterThan(12)
    expect(Object.keys(document.designSystem?.variables ?? {}).length, summary.id).toBeGreaterThan(0)
    const preview = buildTemplatePreview(summary.id, 'en')
    expect(preview.shapes.length, summary.id).toBeGreaterThan(6)
    expect(preview.shapes.some(shape => shape.kind === 'text'), summary.id).toBe(true)
  }
})

test('#5883 bundled iOS, macOS and Material libraries install offline with components, templates and color tokens', () => {
  expect(builtinSketchLibraries.map(item => item.name)).toEqual(['iOS UI Kit', 'macOS UI Kit', 'Material UI Kit'])
  expect(builtinSketchLibraries.map(item => builtinSketchLibraryName(item.id, 'zh-CN'))).toEqual([
    'iOS 界面组件库', 'macOS 界面组件库', 'Material 界面组件库',
  ])
  for (const library of builtinSketchLibraries) {
    validateDocument(library.package.document)
    expect(Object.values(library.package.document.nodes).some(item => item.component)).toBe(true)
    expect(Object.values(library.package.document.nodes).some(item => item.sketchTemplate)).toBe(true)
    expect(Object.keys(library.package.document.designSystem?.variables ?? {}).length).toBeGreaterThan(0)
    expect((library.package.document.designSystem?.sketchContainers?.sharedSwatches as { objects?: unknown[] } | undefined)?.objects?.length).toBeGreaterThan(0)
  }
  const editor = new Editor(blank('Built-in libraries'))
  try {
    expect(applyBuiltinSketchLibraries(editor)).toBe(3)
    expect(Object.keys(editor.authoredDocument.designSystem?.libraries ?? {})).toHaveLength(3)
    expect(sketchTemplates(editor.authoredDocument, false).length).toBeGreaterThanOrEqual(3)
    expect(sketchTemplates(editor.authoredDocument, true).length).toBeGreaterThanOrEqual(3)
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
    expect(applyBuiltinSketchLibraries(editor)).toBe(0)
  } finally {
    editor.dispose()
  }
})

test('#5883 imported .fig color variables bridge to Sketch swatches and export with layer swatchID bindings', () => {
  const doc = blank('FIG color bridge')
  doc.schemaVersion = 4
  const card = node('rectangle', 0, 0, 120, 80)
  card.name = 'Card'
  card.fills = [paint('#ff0000')]
  doc.nodes[card.id] = card
  doc.pages[0].children = [card.id]
  const records = new Map<string, Record<string, unknown>>([
    ['set', { type: 'VARIABLE_SET', name: 'Theme', key: 'theme', variableSetModes: [
      { name: 'Light', id: { sessionID: 9, localID: 1 } },
      { name: 'Dark', id: { sessionID: 9, localID: 2 } },
    ] }],
    ['brand', { type: 'VARIABLE', name: 'Brand/Accent', key: 'brand', variableResolvedType: 'COLOR', variableSetID: { assetRef: { key: 'theme' } },
      variableDataValues: { entries: [
        { modeID: { sessionID: 9, localID: 1 }, variableData: { value: { colorValue: { r: 1, g: 0, b: 0, a: 1 } } } },
        { modeID: { sessionID: 9, localID: 2 }, variableData: { value: { colorValue: { r: 0, g: 0, b: 1, a: 1 } } } },
      ] } }],
    ['card', { type: 'RECTANGLE', fillPaints: [{ type: 'SOLID', colorVar: { value: { alias: { assetRef: { key: 'brand' } } } } }] }],
  ])
  importFigVariableNodes(doc, records, new Map([['card', card.id]]))
  const system = doc.designSystem!
  expect(system.variables.brand.collection).toBe('theme')
  expect(system.variables.brand.values).toMatchObject({ Light: '#ff0000', Dark: '#0000ff' })
  const wires = system.sketchContainers?.sketchSwatchVariables as Record<string, string>
  const wire = wires.brand
  expect(wire).toMatch(/^[0-9a-f-]{36}$/i)
  const swatches = system.sketchContainers?.sharedSwatches as { objects: Array<{ do_objectID: string; name: string; value?: unknown }> }
  expect(swatches.objects).toEqual(expect.arrayContaining([
    expect.objectContaining({ do_objectID: wire, name: 'Brand/Accent' }),
  ]))
  expect(localSwatches(doc, [{ id: 'brand', name: 'Brand/Accent', color: '#ff0000' }])).toBe(true)

  const editor = new Editor(doc)
  try {
    expect(setSketchColorModeValue(editor, editor.authoredDocument, 'brand', 'Dark', '#00ff00')).toBe(true)
    expect(editor.authoredDocument.designSystem?.variables.brand.values.Dark).toBe('#00ff00')
    expect(duplicateSwatches(editor, editor.authoredDocument, [{ id: 'brand', name: 'Brand/Accent', color: '#ff0000' }])).toBe(true)
    expect(Object.values(editor.authoredDocument.designSystem?.variables ?? {}).some(variable => variable.name === 'Brand/Accent 2')).toBe(true)
    editor.undo()
    editor.undo()
  } finally {
    editor.dispose()
  }

  validateDocument(doc)
  const archive = unzipSync(export_sketch_json(JSON.stringify(doc)))
  const documentJson = strFromU8(archive['document.json'])
  const exported = JSON.parse(documentJson) as {
    sharedSwatches?: { objects?: Array<{ do_objectID: string; name: string }> }
    layers?: unknown
  }
  expect(exported.sharedSwatches?.objects).toEqual(expect.arrayContaining([
    expect.objectContaining({ do_objectID: wire, name: 'Brand/Accent' }),
  ]))
  const pageJson = Object.entries(archive)
    .filter(([name]) => name.startsWith('pages/'))
    .map(([, data]) => strFromU8(data))
    .join('\n')
  expect(pageJson).toContain(`"swatchID":"${wire}"`)
})

test('#5883 a full .fig archive roundtrip keeps color variables as bridgeable Sketch swatches', () => {
  const source = blank('FIG archive colors')
  source.schemaVersion = 38
  const system = (source.designSystem = emptySystem())
  system.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  system.activeModes.theme = 'Light'
  system.variables.brand = {
    name: 'Brand/Accent',
    collection: 'theme',
    kind: 'color',
    values: { Light: '#ff0000', Dark: '#0000ff' },
  }
  const card = node('rectangle', 0, 0, 120, 80)
  card.name = 'Card'
  card.fills = [paint('#ff0000')]
  card.bindings = { 'fills.0.color': 'brand' }
  source.nodes[card.id] = card
  source.pages[0].children = [card.id]
  validateDocument(source)
  const bytes = new Uint8Array(export_fig_json(JSON.stringify(source)))
  const imported = importFig(bytes, 'FIG archive colors').document
  validateDocument(imported)
  const variable = Object.entries(imported.designSystem?.variables ?? {}).find(([, value]) => value.kind === 'color')
  expect(variable).toBeTruthy()
  const [variableId] = variable!
  const ids = imported.designSystem?.sketchContainers?.sketchSwatchVariables as Record<string, string>
  expect(ids[variableId]).toMatch(/^[0-9a-f-]{36}$/i)
  expect(localSwatches(imported, [{ id: variableId, name: variable![1].name, color: '#ff0000' }])).toBe(true)
  const archive = unzipSync(export_sketch_json(JSON.stringify(imported)))
  const exported = JSON.parse(strFromU8(archive['document.json'])) as { sharedSwatches?: { objects?: Array<{ do_objectID: string }> } }
  expect(exported.sharedSwatches?.objects?.some(item => item.do_objectID === ids[variableId])).toBe(true)
})

test('#5883 replacing a selected Graphic container uses a matching Graphic template and stays atomic', () => {
  const doc = blank('Template replacement')
  doc.schemaVersion = 38
  const target = node('frame', 100, 200, 80, 80)
  target.name = 'Selected Graphic'
  target.graphic = true
  target.fills = [paint('#ff0000')]
  const template = node('frame', 0, 0, 64, 64)
  template.name = 'App Icon Template'
  template.graphic = true
  template.sketchTemplate = true
  const glyph = node('rectangle', 8, 8, 24, 24)
  template.children = [glyph.id]
  doc.nodes[target.id] = target
  doc.nodes[template.id] = template
  doc.nodes[glyph.id] = glyph
  doc.pages[0].children = [target.id, template.id]
  const editor = new Editor(doc)
  try {
    editor.select([target.id])
    expect(sketchTemplateTargetGate(editor.state.doc, editor.state.page, editor.state.selection, editor.parentMap())).toBe('ready')
    const placedId = replaceSketchTemplateWith(editor, template.id)
    expect(placedId).toBeTruthy()
    expect(editor.authoredDocument.nodes[target.id]).toBeUndefined()
    const placed = editor.authoredDocument.nodes[placedId!]
    expect(placed).toMatchObject({ graphic: true, width: 80, height: 80, name: 'App Icon Template' })
    expect(placed.transform.slice(4)).toEqual([100, 200])
    expect(placed.sketchTemplate).toBeUndefined()
    expect(editor.state.selection).toEqual([placedId])
    expect(editor.authoredDocument.pages[0].children).toEqual([placedId, template.id])
    editor.undo()
    expect(editor.authoredDocument.nodes[target.id]).toBeTruthy()
    expect(editor.authoredDocument.nodes[placedId!]).toBeUndefined()
  } finally {
    editor.dispose()
  }
})

test('#5883 Sketch menus expose New from Template and Replace Graphic Template commands', () => {
  const menus = buildAppMenuBarModel('sketch')
  const file = menus.find(menu => menu.id === 'file')
  expect(file?.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ label: { 'zh-CN': '从模板新建…', en: 'New from Template…' }, command: 'sketch-new-from-template' }),
  ]))
  const layer = menus.find(menu => menu.id === 'layer')
  expect(layer?.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ label: { 'zh-CN': '替换图形模板…', en: 'Replace Graphic Template…' }, command: 'sketch-replace-graphic-template' }),
  ]))
})
