// @vitest-environment jsdom
import { expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, defaultTextStyle, node, paint, uid, validateDocument } from './model'
import { emptySystem, installLibrary, prepareSketchLibrary, uninstallLibrary, type LibraryPackage } from './design-system'
import { insertInstance, stampKeys } from './components'
import { variantOwner } from './sketch-variants'
import { assetLink, unlinkAsset } from './sketch-library-links'
import { interfacePreference } from './interface-preference'
import { registerSketchLibrary, reloadSketchLibraryRegistryFromStorage, resetSketchLibraryRegistryForTests } from './sketch-library-registry'
import { export_sketch_json, import_sketch_json } from './generated/design-kernel/design_kernel'
import { parseDocumentJson } from './document-compact-json'
import type { DesignDocument } from './model'
import { unzipSync, strFromU8 } from 'fflate'

function simpleLibrary(name: string, id: string) {
  const doc = blank(name)
  doc.id = id
  doc.schemaVersion = 38
  const sys = doc.designSystem = emptySystem()
  sys.collections.col = { name: 'Colors', modes: ['Default'], defaultMode: 'Default' }
  sys.activeModes.col = 'Default'
  sys.variables.swatch = { name: 'Accent', collection: 'col', kind: 'color', values: { Default: '#3366ff' } }
  const wire = uid().toUpperCase()
  sys.sketchContainers = {
    sharedSwatches: { _class: 'swatchContainer', objects: [{ _class: 'swatch', do_objectID: wire, name: 'Accent', value: { _class: 'color', red: 0.2, green: 0.4, blue: 1, alpha: 1 } }] },
    sketchSwatchVariables: { swatch: wire },
    sharedStyleFidelity: { layerStyle: { userDescription: 'Card surface' } },
  }
  sys.styles.layerStyle = { name: 'Card', kind: 'paint', value: [paint('#eef2ff')], sketchCorners: { enabled: true, radii: [6, 6, 6, 6], style: 0, smoothing: 0, prefersConcentric: false } }
  sys.styles.textStyle = { name: 'Heading', kind: 'text', value: { ...defaultTextStyle(), fontSize: 24, color: '#112233' } }
  const comp = node('frame', 0, 0, 120, 60)
  comp.name = 'Card'
  comp.component = { variants: {}, properties: {} }
  const child = node('rectangle', 0, 0, 120, 60)
  child.name = 'Surface'
  child.styleRefs = { fills: 'layerStyle' }
  child.bindings = { 'fills.0.color': 'swatch' }
  comp.children = [child.id]
  sys.sketchContainers!.nodeMetadata = {
    [comp.id]: { bindings: { symbolID: uid().toUpperCase() } },
    [child.id]: { bindings: { sketchSourceOverrides: JSON.stringify({ layer: child.id }) } },
  }
  doc.nodes[comp.id] = comp
  doc.nodes[child.id] = child
  doc.pages[0].children = [comp.id]
  stampKeys(doc, comp.id)
  return { doc, comp, child, wire }
}

async function packageOf(doc: ReturnType<typeof simpleLibrary>['doc'], version = 1): Promise<LibraryPackage> {
  const release = await prepareSketchLibrary(doc, blank('consumer'))
  return { ...release, version }
}

test('#6056 nested library shared node can be uninstalled without permanent deadlock', async () => {
  const libBId = uid(), libAId = uid()
  const b = simpleLibrary('LibB', libBId)
  const bPkg = await packageOf(b.doc, 1)
  const a = simpleLibrary('LibA', libAId)
  const bComp = b.comp
  const bSym = (b.doc.designSystem!.sketchContainers!.nodeMetadata as Record<string, { bindings: Record<string, string> }>)[bComp.id].bindings.symbolID + ''
  // Lib A embeds Lib B's foreign symbol copy.
  const embedded = node('frame', 200, 0, 120, 60)
  embedded.name = 'Embedded B'
  embedded.component = { variants: {}, properties: {} }
  const embeddedMeta = { bindings: { sketchForeignLibraryID: libBId.toUpperCase(), symbolID: bSym, sketchForeignSymbolRaw: JSON.stringify({ _class: 'MSImmutableForeignSymbol', libraryID: libBId.toUpperCase(), sourceLibraryName: 'LibB', remoteToLocalIDMap: {} }) } }
  ;(a.doc.designSystem!.sketchContainers!.nodeMetadata as Record<string, unknown>)[embedded.id] = embeddedMeta
  a.doc.nodes[embedded.id] = embedded
  a.doc.pages[0].children.push(embedded.id)
  const aPkg = await packageOf(a.doc, 1)

  const consumer = blank('Consumer')
  consumer.schemaVersion = 38
  installLibrary(consumer, aPkg)
  installLibrary(consumer, bPkg)
  const libA = consumer.designSystem!.libraries[libAId]
  const libB = consumer.designSystem!.libraries[libBId]
  const shared = libB.nodeMap[bComp.id]
  expect(shared).toBeTruthy()
  expect(shared).toBe(libA.nodeMap[embedded.id])
  expect(() => validateDocument(consumer)).not.toThrow()
  const clone = structuredClone(consumer)
  uninstallLibrary(clone, libAId)
  expect(clone.designSystem?.libraries[libBId]).toBeTruthy()
  expect(clone.nodes[shared!]).toBeTruthy()
  uninstallLibrary(clone, libBId)
  expect(clone.designSystem?.libraries[libBId]).toBeUndefined()
  expect(clone.nodes[shared!]).toBeUndefined()
})

test('#6056 nested Lib B styles and swatches keep foreign ownership and do not leak locally', async () => {
  const libBId = uid(), libAId = uid()
  const a = simpleLibrary('LibA', libAId)
  const source = a.doc
  source.id = libAId
  const sys = source.designSystem!
  const foreignStyle = uid().toUpperCase()
  const remoteStyle = uid().toUpperCase()
  const remoteSwatch = uid().toUpperCase()
  const swatchWire = uid().toUpperCase()
  const foreignKey = `${libBId.toLowerCase()}/${remoteSwatch}`
  const foreignCollection = `${libBId.toLowerCase()}/SketchColors`
  sys.collections = { [foreignCollection]: { name: 'LibB', modes: ['Default'], defaultMode: 'Default' } }
  sys.activeModes = { [foreignCollection]: 'Default' }
  sys.variables = { [foreignKey]: { name: 'Nested Accent', collection: foreignCollection, kind: 'color', values: { Default: '#ff8800' } } }
  sys.styles = { [foreignStyle]: { name: 'Nested Style', kind: 'paint', value: [paint('#abcdef')], sketchCorners: { enabled: true, radii: [9, 9, 9, 9], style: 0, smoothing: 0, prefersConcentric: false } } }
  sys.sketchContainers = {
    foreignSwatches: [{ _class: 'MSImmutableForeignSwatch', libraryID: libBId.toUpperCase(), remoteSwatchID: remoteSwatch, sourceLibraryName: 'LibB', localSwatch: { do_objectID: swatchWire, name: 'Nested Accent', value: { _class: 'color', red: 1, green: 0.53, blue: 0, alpha: 1 } } }],
    sketchSwatchVariables: { [foreignKey]: swatchWire },
    foreignLayerStyles: [{ _class: 'MSImmutableForeignLayerStyle', libraryID: libBId.toUpperCase(), sourceLibraryName: 'LibB', remoteStyleID: remoteStyle, localSharedStyle: { _class: 'sharedStyle', do_objectID: foreignStyle, name: 'Nested Style', value: { _class: 'style', fills: [] } } }],
    sharedStyleFidelity: { [foreignStyle]: { nativeCornerSettings: { corners: { radii: [9, 9, 9, 9] } }, userDescription: 'Nested style description' } },
    nodeMetadata: {},
  }
  // Component uses the nested foreign style and swatch.
  const comp = a.comp
  const child = a.child
  child.styleRefs = { fills: foreignStyle }
  child.bindings = { 'fills.0.color': foreignKey }
  source.nodes[comp.id] = comp
  source.nodes[child.id] = child
  source.pages[0].children = [comp.id]
  const pkg = await packageOf(source, 1)

  const consumer = blank('Consumer')
  consumer.schemaVersion = 38
  installLibrary(consumer, pkg)
  const cs = consumer.designSystem!
  const containers = cs.sketchContainers as Record<string, any>
  expect(containers.foreignLayerStyles).toEqual([
    expect.objectContaining({ libraryID: libBId.toUpperCase(), remoteStyleID: remoteStyle }),
  ])
  expect(cs.styles[foreignStyle]).toBeTruthy()
  expect(cs.styles[`${libAId}/${foreignStyle}`]).toBeUndefined()
  expect(containers.sketchInstalledStyles?.[`${libAId}/${foreignStyle}`]).toBeUndefined()
  expect(containers.sharedStyleFidelity?.[foreignStyle]).toBeTruthy()
  expect(containers.foreignSwatches).toEqual([
    expect.objectContaining({ libraryID: libBId.toUpperCase(), remoteSwatchID: remoteSwatch }),
  ])
  expect(cs.variables[foreignKey]).toBeTruthy()
  expect(cs.variables[`${libAId}/${foreignKey}`]).toBeUndefined()
  expect(containers.sketchSwatchVariables?.[foreignKey]).toBeTruthy()
  expect(assetLink(consumer, 'layer', foreignStyle)?.library).toBe(libBId.toLowerCase())
  expect(assetLink(consumer, 'color', foreignKey)?.library).toBe(libBId.toLowerCase())
  const installedComp = cs.libraries[libAId].nodeMap[comp.id]
  const installedChild = consumer.nodes[installedComp].children[0]
  expect(consumer.nodes[installedChild].styleRefs?.fills).toBe(foreignStyle)
  expect(consumer.nodes[installedChild].bindings?.['fills.0.color']).toBe(foreignKey)
  expect(() => validateDocument(consumer)).not.toThrow()
  const raw = JSON.parse(strFromU8(unzipSync(export_sketch_json(JSON.stringify(consumer)))['document.json']))
  expect(raw.foreignLayerStyles?.[0]?.libraryID).toBe(libBId.toUpperCase())
  expect(raw.layerStyles?.objects ?? []).toEqual([])
})

test('#6057 cross-document paste keeps shared library instance, styles, variables and nodeMetadata', async () => {
  const libId = uid()
  const lib = simpleLibrary('LibL', libId)
  const pkg = await packageOf(lib.doc, 1)
  const docA = blank('Doc A')
  docA.schemaVersion = 38
  installLibrary(docA, pkg)
  const docB = blank('Doc B')
  docB.schemaVersion = 38
  installLibrary(docB, pkg)
  const masterA = docA.designSystem!.libraries[libId].nodeMap[lib.comp.id]
  const inst = insertInstance(docA, masterA, docA.pages[0].id, { x: 10, y: 10 })
  const styleKey = `${libId}/layerStyle`
  const varKey = `${libId}/swatch`
  const shape = node('rectangle', 40, 10, 40, 20)
  shape.styleRefs = { fills: styleKey }
  shape.bindings = { 'fills.0.color': varKey }
  docA.nodes[shape.id] = shape
  docA.pages[0].children.push(shape.id)
  const metadata = docA.designSystem!.sketchContainers!.nodeMetadata as Record<string, { bindings?: Record<string, string> }>
  metadata[inst] = { bindings: { sketchVariantProperties: '[{"name":"Tone"}]', sketchSmartLayout: '{"mode":"stack"}' } }
  const sourceEditor = new Editor(docA)
  const targetEditor = new Editor(docB)
  try {
    sourceEditor.select([inst, shape.id])
    const packet = sourceEditor.exportClipboard()!
    targetEditor.importClipboard(packet)
    targetEditor.paste(false)
    const pasted = Object.values(targetEditor.authoredDocument.nodes).filter(n => n.instance && n.instance.componentId)
    const pastedInst = pasted.find(n => n.id !== inst)
    expect(pastedInst).toBeTruthy()
    const targetMaster = targetEditor.authoredDocument.designSystem!.libraries[libId].nodeMap[lib.comp.id]
    expect(pastedInst!.instance!.componentId).toBe(targetMaster)
    const targetMeta = targetEditor.authoredDocument.designSystem!.sketchContainers!.nodeMetadata as Record<string, { bindings?: Record<string, string> }>
    expect(targetMeta[pastedInst!.id]?.bindings?.sketchVariantProperties).toContain('Tone')
    expect(targetMeta[pastedInst!.id]?.bindings?.sketchSmartLayout).toContain('stack')
    const pastedShape = Object.values(targetEditor.authoredDocument.nodes).find(n => n.kind === 'rectangle' && n.styleRefs?.fills === styleKey)
    expect(pastedShape).toBeTruthy()
    expect(pastedShape!.bindings?.['fills.0.color']).toBe(varKey)
    expect((targetEditor.authoredDocument.designSystem!.sketchContainers as Record<string, any>)?.sketchSwatchVariables?.[varKey]).toBeTruthy()
    expect((targetEditor.authoredDocument.designSystem!.sketchContainers as Record<string, any>)?.sharedStyleFidelity?.[styleKey]).toBeTruthy()
  } finally {
    sourceEditor.dispose()
    targetEditor.dispose()
  }
})

test('#6057 cross-document paste without the library clones local resources with swatch/fidelity intact', async () => {
  const libId = uid()
  const lib = simpleLibrary('LibL', libId)
  const pkg = await packageOf(lib.doc, 1)
  const docA = blank('Doc A')
  docA.schemaVersion = 38
  installLibrary(docA, pkg)
  const shape = node('rectangle', 40, 10, 40, 20)
  const styleKey = `${libId}/layerStyle`
  const varKey = `${libId}/swatch`
  shape.styleRefs = { fills: styleKey }
  shape.bindings = { 'fills.0.color': varKey }
  docA.nodes[shape.id] = shape
  docA.pages[0].children.push(shape.id)
  const sourceEditor = new Editor(docA)
  const docC = blank('Doc C')
  docC.schemaVersion = 38
  const targetEditor = new Editor(docC)
  try {
    sourceEditor.select([shape.id])
    targetEditor.importClipboard(sourceEditor.exportClipboard()!)
    targetEditor.paste(false)
    const pasted = Object.values(targetEditor.authoredDocument.nodes).find(n => n.id !== shape.id)
    expect(pasted).toBeTruthy()
    const styleId = pasted!.styleRefs!.fills
    const variableId = pasted!.bindings!['fills.0.color']
    expect(styleId.startsWith(libId)).toBe(false)
    expect(variableId.startsWith(libId)).toBe(false)
    expect(targetEditor.authoredDocument.designSystem!.styles[styleId]).toBeTruthy()
    expect(targetEditor.authoredDocument.designSystem!.variables[variableId]).toBeTruthy()
    expect((targetEditor.authoredDocument.designSystem!.sketchContainers as Record<string, any>)?.sketchSwatchVariables?.[variableId]).toBeTruthy()
    expect((targetEditor.authoredDocument.designSystem!.sketchContainers as Record<string, any>)?.sharedStyleFidelity?.[styleId]).toBeTruthy()
    expect(validateDocument(targetEditor.authoredDocument)).toBeTruthy()
  } finally {
    sourceEditor.dispose()
    targetEditor.dispose()
  }
})

test('#6057 library variant rename/delete migrates or removes instance axis bindings atomically', async () => {
  const libId = uid()
  const ids = { set: uid(), a: uid(), b: uid() }
  function variantLibrary(axis: string | null) {
    const doc = blank('Variants')
    doc.id = libId
    doc.schemaVersion = 38
    const sys = doc.designSystem = emptySystem()
    sys.collections.mode = { name: 'Modes', modes: ['Default'], defaultMode: 'Default' }
    sys.activeModes.mode = 'Default'
    sys.variables.tone = { name: 'Tone', collection: 'mode', kind: 'string', values: { Default: 'Dark' } }
    const set = node('section', 0, 0, 300, 200)
    set.id = ids.set
    set.name = 'Button'
    set.componentSet = true
    set.fills = []
    const a = node('frame', 0, 0, 100, 40)
    a.id = ids.a
    a.name = 'Button'
    a.component = { variants: { ...(axis ? { [axis]: 'Compact' } : {}), State: 'Default' }, properties: {} }
    const b = node('frame', 120, 0, 100, 40)
    b.id = ids.b
    b.name = 'Button'
    b.component = { variants: { ...(axis ? { [axis]: 'Large' } : {}), State: 'Active' }, properties: {} }
    set.children = [a.id, b.id]
    doc.nodes[set.id] = set
    doc.nodes[a.id] = a
    doc.nodes[b.id] = b
    doc.pages[0].children = [set.id]
    stampKeys(doc, set.id)
    return { doc, set, a, b }
  }
  const v1 = variantLibrary('Size')
  const pkg1 = await packageOf(v1.doc, 1)
  const consumer = blank('Consumer')
  consumer.schemaVersion = 38
  installLibrary(consumer, pkg1)
  consumer.designSystem!.collections.mode = { name: 'Modes', modes: ['Default'], defaultMode: 'Default' }
  consumer.designSystem!.activeModes.mode = 'Default'
  consumer.designSystem!.variables.tone = { name: 'Tone', collection: 'mode', kind: 'string', values: { Default: 'Dark' } }
  const masterA = consumer.designSystem!.libraries[libId].nodeMap[v1.a.id]
  const inst = insertInstance(consumer, masterA, consumer.pages[0].id, { x: 0, y: 0 })
  consumer.nodes[inst].bindings = { ...(consumer.nodes[inst].bindings ?? {}), 'componentVariants.Size': 'tone' }
  const editor = new Editor(consumer)
  try {
    const v2 = variantLibrary('Dimension')
    const pkg2 = await packageOf(v2.doc, 2)
    expect(editor.change('Rename variant axis', draft => installLibrary(draft, pkg2)).status).toBe('committed')
    expect(editor.authoredDocument.nodes[inst].bindings?.['componentVariants.Dimension']).toBe('tone')
    expect(editor.authoredDocument.nodes[inst].bindings?.['componentVariants.Size']).toBeUndefined()
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
    const v3 = variantLibrary(null)
    const pkg3 = await packageOf(v3.doc, 3)
    expect(editor.change('Delete variant axis', draft => installLibrary(draft, pkg3)).status).toBe('committed')
    expect(editor.authoredDocument.nodes[inst].bindings?.['componentVariants.Dimension']).toBeUndefined()
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
  } finally { editor.dispose() }
})

test('#6057 deleted variant retains a named local variant family in an English Components page', async () => {
  const libId = uid()
  const ids = { set: uid(), a: uid(), b: uid() }
  function variantLibrary(removeSecond: boolean) {
    const doc = blank('Variants')
    doc.id = libId
    doc.schemaVersion = 38
    const set = node('section', 0, 0, 300, 200)
    set.id = ids.set
    set.name = 'Button'
    set.componentSet = true
    set.fills = []
    const a = node('frame', 0, 0, 100, 40)
    a.id = ids.a
    a.name = 'Button'
    a.component = { variants: { Size: 'Compact' }, properties: {} }
    const b = node('frame', 120, 0, 100, 40)
    b.id = ids.b
    b.name = 'Button'
    b.component = { variants: { Size: 'Large' }, properties: {} }
    set.children = removeSecond ? [a.id] : [a.id, b.id]
    doc.nodes[set.id] = set; doc.nodes[a.id] = a
    if (!removeSecond) doc.nodes[b.id] = b
    doc.pages[0].children = [set.id]
    stampKeys(doc, set.id)
    return { doc, a, b }
  }
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  const v1 = variantLibrary(false)
  const pkg1 = await packageOf(v1.doc, 1)
  const consumer = blank('Consumer')
  consumer.schemaVersion = 38
  installLibrary(consumer, pkg1)
  const masterB = consumer.designSystem!.libraries[libId].nodeMap[v1.b.id]
  const inst = insertInstance(consumer, masterB, consumer.pages[0].id, { x: 0, y: 0 })
  const editor = new Editor(consumer)
  try {
    const v2 = variantLibrary(true)
    const pkg2 = await packageOf(v2.doc, 2)
    expect(editor.change('Delete variant', draft => installLibrary(draft, pkg2)).status).toBe('committed')
    const doc = editor.authoredDocument
    expect(doc.nodes[masterB]?.component).toBeTruthy()
    expect(doc.nodes[inst]?.instance?.componentId).toBe(masterB)
    const owner = variantOwner(doc, masterB)
    expect(owner?.componentSet).toBe(true)
    const page = doc.pages.find(p => p.children.includes(owner!.id))
    expect(page?.name).toBe('Components')
    expect(doc.pages.some(p => p.name === '组件')).toBe(false)
    expect(() => validateDocument(doc)).not.toThrow()
  } finally {
    editor.dispose()
    interfacePreference.reset()
  }
})

test('#6057 persisted library package enables Edit in Library after registry reload; templates unlink cleanly', async () => {
  resetSketchLibraryRegistryForTests()
  const libId = uid()
  const lib = simpleLibrary('Persisted', libId)
  const pkg = await packageOf(lib.doc, 1)
  const consumer = blank('Consumer')
  consumer.schemaVersion = 38
  installLibrary(consumer, pkg)
  const editor = new Editor(consumer)
  try {
    registerSketchLibrary({ id: pkg.id, name: pkg.name, version: pkg.version, digest: pkg.digest, package: pkg, enabled: true })
    reloadSketchLibraryRegistryFromStorage()
    interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
    const master = editor.authoredDocument.designSystem!.libraries[libId].nodeMap[lib.comp.id]
    const link = assetLink(editor.authoredDocument, 'symbols', master)!
    expect(link.library).toBe(libId)
    const { bindLibraryActions, librarySource, visitSketchSource } = await import('./sketch-library-links')
    expect(librarySource(editor, libId)?.packageJson).toBeTruthy()
    const edit = (await import('vitest')).vi.fn()
    const unbind = bindLibraryActions(editor, { edit, visit: () => {} })
    expect(visitSketchSource(editor, master, '')).toBe(true)
    expect(edit).toHaveBeenCalledTimes(1)
    unbind()
  } finally { editor.dispose(); resetSketchLibraryRegistryForTests() }

  // Template unlink must not throw unsupported resource.
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  const libDoc = blank('Templates')
  libDoc.id = uid()
  libDoc.schemaVersion = 38
  const tpl = node('frame', 0, 0, 100, 50)
  tpl.name = 'Card Template'
  tpl.sketchTemplate = true
  libDoc.nodes[tpl.id] = tpl
  libDoc.pages[0].children = [tpl.id]
  const tplPkg = await packageOf(libDoc, 1)
  const target = blank('Target')
  target.schemaVersion = 38
  installLibrary(target, tplPkg)
  const editor2 = new Editor(target)
  try {
    const localTpl = editor2.authoredDocument.designSystem!.libraries[tplPkg.id].nodeMap[tpl.id]
    const link = assetLink(editor2.authoredDocument, 'frames', localTpl)!
    expect(link).toBeTruthy()
    expect(unlinkAsset(editor2, editor2.authoredDocument, link)).toBe(localTpl)
    expect(editor2.authoredDocument.designSystem!.libraries[tplPkg.id]?.nodeMap[tpl.id]).toBeUndefined()
    expect(editor2.authoredDocument.nodes[localTpl]).toBeTruthy()
  } finally { editor2.dispose(); interfacePreference.reset() }
})

test('#6056 reopened sketch updates foreign layer and text styles on export', async () => {
  const libId = uid()
  const lib = simpleLibrary('SyncLib', libId)
  const pkg = await packageOf(lib.doc, 1)
  const consumer = blank('Consumer')
  consumer.schemaVersion = 38
  installLibrary(consumer, pkg)
  const editor = new Editor(consumer)
  let first: Uint8Array
  try {
    first = export_sketch_json(JSON.stringify(editor.authoredDocument))
  } finally { editor.dispose() }
  const reopened = parseDocumentJson(import_sketch_json(first)).document as DesignDocument
  const sys = reopened.designSystem
  expect(sys).toBeTruthy()
  const containers = sys!.sketchContainers as Record<string, any>
  expect(containers.foreignLayerStyles).toHaveLength(1)
  expect(containers.foreignTextStyles).toHaveLength(1)
  const layerKey = Object.keys(sys!.styles).find(key => sys!.styles[key].name === 'Card')!
  const textKey = Object.keys(sys!.styles).find(key => sys!.styles[key].name === 'Heading')!
  const layerStyle = sys!.styles[layerKey]
  layerStyle.name = 'Card Updated'
  layerStyle.value = [paint('#123456')]
  layerStyle.sketchCorners = { enabled: true, radii: [14, 14, 14, 14], style: 0, smoothing: 0, prefersConcentric: false }
  const textStyle = sys!.styles[textKey]
  textStyle.name = 'Heading Updated'
  ;(textStyle.value as Record<string, unknown>).fontSize = 42
  ;(textStyle.value as Record<string, unknown>).color = '#654321'
  const fidelity = containers.sharedStyleFidelity as Record<string, any>
  fidelity[layerKey] = { ...(fidelity[layerKey] ?? {}), userDescription: 'Updated layer description' }
  fidelity[textKey] = { ...(fidelity[textKey] ?? {}), userDescription: 'Updated text description' }
  const second = export_sketch_json(JSON.stringify(reopened))
  const raw = JSON.parse(strFromU8(unzipSync(second)['document.json']))
  expect(raw.foreignLayerStyles[0].localSharedStyle.name).toBe('Card Updated')
  expect(raw.foreignLayerStyles[0].localSharedStyle.userDescription).toBe('Updated layer description')
  expect(raw.foreignLayerStyles[0].localSharedStyle.value.corners.radii[0]).toBe(14)
  expect(raw.foreignTextStyles[0].localSharedStyle.name).toBe('Heading Updated')
  expect(raw.foreignTextStyles[0].localSharedStyle.userDescription).toBe('Updated text description')
  expect(JSON.stringify(raw.foreignTextStyles[0].localSharedStyle.value)).toContain('42')
})

test('#6057 locating a library adopts embedded foreign styles instead of duplicating them', async () => {
  const libId = uid()
  const source = simpleLibrary('Located', libId)
  // The prepared library's native style ID is the remoteStyleID and its own
  // source style key is the incoming library style ID.
  const sourceStyleId = Object.keys(source.doc.designSystem!.styles).find(id => source.doc.designSystem!.styles[id].kind === 'paint')!
  const pkg = await packageOf(source.doc, 1)
  const foreignStyleKey = sourceStyleId
  const wire = uid().toUpperCase()
  const consumer = blank('Opened Sketch')
  consumer.schemaVersion = 38
  const system = consumer.designSystem = emptySystem()
  system.styles[`${libId}/placeholder`] = { name: 'placeholder', kind: 'paint', value: [] }
  delete system.styles[`${libId}/placeholder`]
  // Reopened documents key the style by its mapped identity while the foreign
  // table keeps the original wire UUID.
  const mappedKey = `${libId}/${sourceStyleId}`
  // Simulate the pre-install state where the style is keyed by the wire and
  // linked by a layer; the source library release owns it.
  system.styles[foreignStyleKey] = { name: 'Located Style', kind: 'paint', value: [paint('#00aa88')] }
  system.sketchContainers = {
    foreignLayerStyles: [{
      _class: 'MSImmutableForeignLayerStyle',
      libraryID: libId.toUpperCase(),
      sourceLibraryName: 'Located',
      remoteStyleID: foreignStyleKey,
      localSharedStyle: { _class: 'sharedStyle', do_objectID: wire, name: 'Located Style', value: { _class: 'style', fills: [] } },
    }],
    sharedStyleIds: { [wire]: foreignStyleKey },
  }
  const rect = node('rectangle', 0, 0, 20, 20)
  rect.styleRefs = { fills: foreignStyleKey }
  consumer.nodes[rect.id] = rect
  consumer.pages[0].children = [rect.id]
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  const editor = new Editor(consumer)
  try {
    expect(editor.change('Locate library', draft => installLibrary(draft, pkg)).status).toBe('committed')
    const doc = editor.authoredDocument
    const installedKey = `${libId}/${sourceStyleId}`
    expect(doc.nodes[rect.id].styleRefs?.fills).toBe(installedKey)
    expect(doc.designSystem!.styles[foreignStyleKey]).toBeUndefined()
    expect((doc.designSystem!.sketchContainers as Record<string, any>).foreignLayerStyles ?? []).toHaveLength(0)
    expect((doc.designSystem!.sketchContainers as Record<string, any>).sketchInstalledStyles?.[installedKey]).toBe(libId)
    const raw = JSON.parse(strFromU8(unzipSync(export_sketch_json(JSON.stringify(doc)))['document.json']))
    const rows = (raw.foreignLayerStyles ?? []).filter((row: any) => row.libraryID?.toLowerCase() === libId.toLowerCase())
    expect(rows).toHaveLength(1)
    expect(rows[0].libraryID.toLowerCase()).toBe(libId.toLowerCase())
    expect(typeof rows[0].remoteStyleID).toBe('string')
    expect(raw.layerStyles?.objects ?? []).toHaveLength(0)
    expect(() => validateDocument(doc)).not.toThrow()
  } finally {
    editor.dispose()
    interfacePreference.reset()
  }
})
