import { expect, test } from 'vitest'
import { insertInstance, stampKeys } from './components'
import { emptySystem, installLibrary, publishLibrary, uninstallLibrary } from './design-system'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, uid, validateDocument } from './model'
import { previewLibraryResources, replaceLibraryInstances } from './sketch-library-replacement'
import { detachAndUninstallLibrary } from './sketch-library-operations'

async function libraryPackage() {
  const libId = uid()
  const doc = blank('Lib')
  doc.id = libId
  doc.schemaVersion = 38
  const comp = node('frame', 0, 0, 100, 40)
  comp.name = 'Button'
  comp.component = { variants: {}, properties: {} }
  doc.nodes[comp.id] = comp
  doc.pages[0].children = [comp.id]
  stampKeys(doc, comp.id)
  const pkg = await publishLibrary(doc, 1)
  return { pkg, comp }
}

test('detach uninstalls materialized nested library instance under local component instance', async () => {
  const { pkg, comp: libComp } = await libraryPackage()
  const consumer = blank('Consumer')
  consumer.schemaVersion = 38
  installLibrary(consumer, pkg)
  const libMaster = consumer.designSystem!.libraries[pkg.id].nodeMap[libComp.id]
  const local = node('frame', 100, 0, 120, 60)
  local.name = 'Local'
  local.component = { variants: {}, properties: {} }
  consumer.nodes[local.id] = local
  consumer.pages[0].children.push(local.id)
  insertInstance(consumer, libMaster, consumer.pages[0].id, { x: 0, y: 0 }, local.id)
  stampKeys(consumer, local.id)
  const outerId = insertInstance(consumer, local.id, consumer.pages[0].id, { x: 10, y: 10 })
  validateDocument(consumer)
  const editor = new Editor(consumer)
  try {
    const base = editor.authoredDocument
    const derived = Object.values(base.nodes).filter(n => n.instanceOrigin)
    expect(derived.length).toBeGreaterThan(0)
    expect(derived.some(n => n.instance?.componentId === libMaster)).toBe(true)
    expect(detachAndUninstallLibrary(editor, base, pkg.id, 'en')).toBe(true)
    const doc = editor.authoredDocument
    expect(doc.designSystem?.libraries[pkg.id]).toBeUndefined()
    expect(doc.nodes[outerId]?.instance).toBeTruthy()
    expect(Object.values(doc.nodes).some(n => n.instance?.componentId === libMaster)).toBe(false)
    expect(() => validateDocument(doc)).not.toThrow()
  } finally {
    editor.dispose()
  }
})

test('detach uninstalls materialized nested library instance from a local swap override', async () => {
  const { pkg, comp: libComp } = await libraryPackage()
  const consumer = blank('Consumer')
  consumer.schemaVersion = 38
  installLibrary(consumer, pkg)
  const libMaster = consumer.designSystem!.libraries[pkg.id].nodeMap[libComp.id]
  const inner = node('frame', 0, 0, 40, 20)
  inner.name = 'Inner'
  inner.component = { variants: {}, properties: {} }
  consumer.nodes[inner.id] = inner
  consumer.pages[0].children.push(inner.id)
  stampKeys(consumer, inner.id)
  const local = node('frame', 100, 0, 120, 60)
  local.name = 'Local'
  local.component = { variants: {}, properties: {} }
  consumer.nodes[local.id] = local
  consumer.pages[0].children.push(local.id)
  const nestedId = insertInstance(consumer, inner.id, consumer.pages[0].id, { x: 0, y: 0 }, local.id)
  stampKeys(consumer, local.id)
  const outerId = insertInstance(consumer, local.id, consumer.pages[0].id, { x: 10, y: 10 })
  const childKey = consumer.nodes[nestedId].componentKey ?? nestedId
  consumer.nodes[outerId].instance!.overrides = { [childKey]: { swapComponent: libMaster } }
  const editor = new Editor(consumer)
  try {
    const base = editor.authoredDocument
    expect(Object.values(base.nodes).some(n => n.instanceOrigin?.owner === outerId && n.instance?.componentId === libMaster)).toBe(true)
    expect(detachAndUninstallLibrary(editor, base, pkg.id, 'en')).toBe(true)
    const doc = editor.authoredDocument
    expect(doc.designSystem?.libraries[pkg.id]).toBeUndefined()
    expect(doc.nodes[outerId]?.instance).toBeTruthy()
    expect(Object.values(doc.nodes).some(n => n.instance?.componentId === libMaster)).toBe(false)
    expect(() => validateDocument(doc)).not.toThrow()
  } finally {
    editor.dispose()
  }
})

test('batch replacement applies nested swap and child style overrides without crashing', () => {
  const build = (id: string, name: string, childKey: string) => {
    const doc = blank(name)
    doc.id = id
    doc.schemaVersion = 4
    doc.designSystem = emptySystem()
    doc.designSystem.styles.surface = { name: 'Surface', kind: 'paint', value: [paint('#112233')], strokes: [] }
    const make = (componentName: string, childName: string, key: string) => {
      const master = node('frame', 0, 0, 80, 40)
      master.name = componentName
      master.component = { variants: {}, properties: {} }
      const part = node('rectangle', 0, 0, 80, 40)
      part.name = childName
      part.componentKey = key
      master.children = [part.id]
      doc.nodes[master.id] = master
      doc.nodes[part.id] = part
      doc.pages[0].children.push(master.id)
      stampKeys(doc, master.id)
      return master
    }
    const outer = make('Outer', 'Leaf', 'leaf')
    const inner = make('Inner', 'Part', childKey)
    const icon = make('Icon', 'Glyph', 'glyph')
    return { doc, outer, inner, icon }
  }
  const libAId = uid(), libBId = uid()
  const a = build(libAId, 'Lib A', 'oldChild')
  const b = build(libBId, 'Lib B', 'newChild')
  const consumer = blank('Nested swap style')
  consumer.schemaVersion = 38
  installLibrary(consumer, { format: 'forma-library', id: libAId, name: 'Lib A', version: 1, digest: 'a1', document: a.doc })
  installLibrary(consumer, { format: 'forma-library', id: libBId, name: 'Lib B', version: 1, digest: 'b1', document: b.doc })
  const mapA = consumer.designSystem!.libraries[libAId].nodeMap
  const mapB = consumer.designSystem!.libraries[libBId].nodeMap
  const instanceId = insertInstance(consumer, mapA[a.outer.id], consumer.pages[0].id, { x: 10, y: 10 })
  consumer.nodes[instanceId].instance!.overrides = {
    leaf: { swapComponent: mapA[a.inner.id] },
    'leaf/oldChild': { styleRefs: { fills: `${libAId}/surface` } },
  }
  const editor = new Editor(consumer)
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  try {
    const base = editor.authoredDocument
    const rows = previewLibraryResources(base, libAId, libBId, 'all')
    expect(rows.some(row => row.kind === 'layer' && row.overrideKey === 'leaf/oldChild')).toBe(true)
    expect(rows.some(row => row.kind === undefined && row.overrideKey === 'leaf')).toBe(true)
    // Deliberately put the outer and inner swap rows before the nested style override.
    const orderedInput = [
      ...rows.filter(row => row.overrideKey === 'leaf'),
      ...rows.filter(row => row.kind === 'layer'),
      ...rows.filter(row => row.overrideKey === undefined && row.kind === undefined),
    ]
    expect(replaceLibraryInstances(editor, base, libAId, libBId, orderedInput)).toBe(true)
    const instance = editor.authoredDocument.nodes[instanceId].instance!
    expect(instance.componentId).toBe(mapB[b.outer.id])
    expect(instance.overrides.leaf.swapComponent).toBe(mapB[b.inner.id])
    expect(instance.overrides['leaf/oldChild']).toBeUndefined()
    expect((instance.overrides['leaf/newChild'] as { styleRefs?: { fills?: string } } | undefined)?.styleRefs?.fills).toBe(`${libBId}/surface`)
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
  } finally {
    editor.dispose()
    interfacePreference.reset()
  }
})

test('prototype references to library variables/collections block uninstall and detach cleans them', async () => {
  const { pkg, comp: libComp } = await libraryPackage()
  const consumer = blank('Consumer')
  consumer.schemaVersion = 38
  installLibrary(consumer, pkg)
  const system = consumer.designSystem!
  const libVar = `${pkg.id}/accent`
  const libDuration = `${pkg.id}/duration`
  const libCollection = `${pkg.id}/col`
  system.collections[libCollection] = { name: 'Colors', modes: ['Default'], defaultMode: 'Default' }
  system.activeModes[libCollection] = 'Default'
  system.variables[libVar] = { name: 'Accent', collection: libCollection, kind: 'color', values: { Default: '#ff0000' } }
  system.variables[libDuration] = { name: 'Duration', collection: libCollection, kind: 'number', values: { Default: 100 } }
  const frame = node('frame', 0, 0, 100, 100)
  consumer.nodes[frame.id] = frame
  consumer.pages[0].children.push(frame.id)
  consumer.prototype = { interactions: { [frame.id]: [
    { trigger: 'click', condition: { variable: libVar, equals: '#ff0000' }, actions: [{ kind: 'navigate', target: frame.id, transitionDurationVar: libDuration }] },
    { trigger: 'click', actions: [
      { kind: 'set-variable', target: libVar, value: '#000000', targetVariableSetId: libCollection },
      { kind: 'navigate', target: frame.id },
    ] },
  ] } }
  validateDocument(consumer)
  expect(() => uninstallLibrary(structuredClone(consumer), pkg.id)).toThrow(/原型/)
  const editor = new Editor(consumer)
  try {
    const base = editor.authoredDocument
    expect(detachAndUninstallLibrary(editor, base, pkg.id, 'en')).toBe(true)
    const doc = editor.authoredDocument
    expect(doc.designSystem?.libraries[pkg.id]).toBeUndefined()
    const events = doc.prototype?.interactions[frame.id] ?? []
    expect(events).toHaveLength(1)
    expect(events[0].condition).toBeUndefined()
    expect(events[0].actions).toEqual([{ kind: 'navigate', target: frame.id }])
    expect(JSON.stringify(doc.prototype)).not.toContain(pkg.id)
    expect(() => validateDocument(doc)).not.toThrow()
  } finally {
    editor.dispose()
  }
})
