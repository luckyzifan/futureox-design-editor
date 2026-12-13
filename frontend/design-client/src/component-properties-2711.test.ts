import { beforeAll, expect, test } from 'vitest'
import { readFile } from 'node:fs/promises'
import { initializePicking, prepareDocumentForEditing } from './kernel/picking'
import { importFigComponents } from './import-fig-components'
import { Editor } from './engine'
import { blank, node, paint } from './model'

beforeAll(async () => {
  await initializePicking({
    wasm: new Uint8Array(await readFile(new URL('../public/kernel/design_kernel_bg.wasm', import.meta.url))),
    font: new Uint8Array(await readFile(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url))),
  })
})

/** #2711: a text property whose ref uses the variable-facing CHARACTERS name
 * must still bind, and a stale explicit text override must not shadow it. */
test('CHARACTERS text property refs bind and property edits replace stale overrides', () => {
  const doc = blank('Text property')
  const main = node('frame', 0, 0, 120, 80)
  main.name = 'Card/Base'
  const label = node('text', 8, 8, 80, 20)
  label.text = 'Card label'
  const iconSlot = node('frame', 8, 40, 16, 16)
  iconSlot.name = 'Icons/Blue'
  const blue = node('frame', 0, 0, 16, 16)
  blue.component = { variants: {}, properties: {} }
  blue.name = 'Icons/Blue'
  const coral = node('frame', 0, 0, 16, 16)
  coral.component = { variants: {}, properties: {} }
  coral.name = 'Icons/Coral'
  const instance = node('frame', 0, 120, 120, 80)
  instance.name = 'Native named instance'
  main.children = [label.id, iconSlot.id]
  Object.assign(doc.nodes, {
    [main.id]: main, [label.id]: label, [iconSlot.id]: iconSlot,
    [blue.id]: blue, [coral.id]: coral, [instance.id]: instance,
  })
  doc.pages[0].children = [main.id, blue.id, coral.id, instance.id]
  const records = new Map<string, any>([
    ['main', { type: 'SYMBOL', name: 'Card/Base', componentPropDefs: [
      { id: 'qa', name: 'QA label', type: 'TEXT', initialValue: { textValue: { characters: 'Card label' } } },
      { id: 'icons', name: 'Icon', type: 'INSTANCE_SWAP', initialValue: { guidValue: 'blue' } },
    ] }],
    ['label', { type: 'TEXT', name: 'Card label', parentIndex: { guid: 'main' }, componentPropRefs: [
      { defID: 'qa', componentPropNodeField: 'CHARACTERS' },
    ] }],
    ['iconSlot', { type: 'INSTANCE', name: 'Icons/Blue', parentIndex: { guid: 'main' }, symbolData: { symbolID: 'blue' }, componentPropRefs: [
      { defID: 'icons', componentPropNodeField: 'OVERRIDDEN_SYMBOL_ID' },
    ] }],
    ['blue', { type: 'SYMBOL', name: 'Icons/Blue' }],
    ['coral', { type: 'SYMBOL', name: 'Icons/Coral' }],
    ['inst', { type: 'INSTANCE', name: 'Native named instance', symbolData: { symbolID: 'main', symbolOverrides: [
      { guidPath: { guids: ['label'] }, textData: { characters: 'Native overridden label' } },
      { guidPath: { guids: ['iconSlot'] }, symbolID: 'coral' },
    ] }, componentPropAssignments: [
      { defID: 'qa', value: { textValue: { characters: 'Native overridden label' } } },
      { defID: 'icons', value: { guidValue: 'coral' } },
    ] }],
  ])
  const ids = new Map([
    ['main', main.id], ['label', label.id], ['iconSlot', iconSlot.id],
    ['blue', blue.id], ['coral', coral.id], ['inst', instance.id],
  ])
  const warnings = new Set<string>()
  importFigComponents(doc, records, ids, () => paint('#000'), () => [], { add: (message) => warnings.add(message) })
  const properties = doc.nodes[main.id].component!.properties
  expect(properties.qa).toMatchObject({ kind: 'text', targetKey: label.id })
  expect(warnings.has('FIG 组件属性 TEXT 缺少可执行的目标')).toBe(false)
  expect(doc.nodes[instance.id].instance!.propertyValues.qa).toBe('Native overridden label')

  const editor = new Editor(doc)
  const occurrence = () => {
    const prepared = prepareDocumentForEditing(editor.state.doc)
    return Object.values(prepared.nodes).find(n => n.instanceOrigin?.owner === instance.id && n.instanceOrigin.source === label.id)!
  }
  try {
    expect(occurrence().text).toBe('Native overridden label')
    editor.setComponentProperty(instance.id, 'qa', 'QA updated label 1213')
    expect(editor.authoredDocument.nodes[instance.id].instance!.propertyValues.qa).toBe('QA updated label 1213')
    expect(editor.authoredDocument.nodes[instance.id].instance!.overrides[label.id]?.text).toBeUndefined()
    expect(occurrence().text).toBe('QA updated label 1213')
    // The nested icon swap remains current.
    const prepared = prepareDocumentForEditing(editor.state.doc)
    const icon = Object.values(prepared.nodes).find(n => n.instanceOrigin?.owner === instance.id && n.instanceOrigin.source === iconSlot.id)!
    expect(icon.instance?.componentId).toBe(coral.id)
    editor.undo()
    expect(occurrence().text).toBe('Native overridden label')
  } finally { editor.dispose() }
})

/** A FIG override may carry the property value at a component-key path while
 * the property targets the same node by id. Editing must clear both spellings. */
test('property edits clear overrides stored under an alternate component key', () => {
  const doc = blank('Alternate key')
  const main = node('frame', 0, 0, 120, 80)
  const label = node('text', 8, 8, 80, 20)
  label.text = 'Card label'
  label.componentKey = 'card-label'
  main.children = [label.id]
  main.component = { variants: {}, properties: {
    qa: { name: 'QA label', kind: 'text', targetKey: 'card-label', defaultValue: label.text },
  } }
  const instance = node('frame', 0, 120, 120, 80)
  instance.instance = {
    componentId: main.id,
    overrides: { [label.id]: { text: 'Stale override' } },
    propertyValues: { qa: 'Stale override' },
  }
  Object.assign(doc.nodes, { [main.id]: main, [label.id]: label, [instance.id]: instance })
  doc.pages[0].children = [main.id, instance.id]
  const editor = new Editor(doc)
  try {
    editor.setComponentProperty(instance.id, 'qa', 'Fresh value')
    expect(editor.authoredDocument.nodes[instance.id].instance!.overrides[label.id]).toBeUndefined()
    const prepared = prepareDocumentForEditing(editor.state.doc)
    expect(Object.values(prepared.nodes).find(n => n.instanceOrigin?.owner === instance.id && n.instanceOrigin.source === label.id)!.text)
      .toBe('Fresh value')
  } finally { editor.dispose() }
})
