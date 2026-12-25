// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { ComponentPanel } from './ComponentPanel'
import { SketchInsertionDialog } from './SketchInsertionDialog'
import { SketchLibrariesManager } from './SketchLibrariesManager'
import { SketchTemplateBrowser } from './SketchTemplateBrowser'
import { Editor } from './engine'
import { blank, defaultTextStyle, node, paint, uid, validateDocument, type DesignDocument } from './model'
import { emptySystem, installLibrary, prepareSketchLibrary, type LibraryPackage } from './design-system'
import { insertInstance, stampKeys } from './components'
import { planPropertyPaste, serializePropertyPacket } from './clipboard-core'
import { interfacePreference } from './interface-preference'
import { registerSketchLibrary, resetSketchLibraryRegistryForTests, setSketchLibraryEnabled } from './sketch-library-registry'
import { assetLink } from './sketch-library-links'
import { SketchLibraryActions } from './SketchLibraryActions'

let host: HTMLDivElement
let root: Root
const editors: Editor[] = []

beforeEach(() => {
  localStorage.clear()
  resetSketchLibraryRegistryForTests()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: class { observe() {} unobserve() {} disconnect() {} } })
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  localStorage.clear()
  resetSketchLibraryRegistryForTests()
  delete (window as { coreDesktop?: unknown }).coreDesktop
})

function libraryFixture() {
  const doc = blank('LibL')
  doc.id = uid()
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
  doc.nodes[comp.id] = comp
  doc.nodes[child.id] = child
  doc.pages[0].children = [comp.id]
  stampKeys(doc, comp.id)
  return { doc, comp, child }
}

async function packageOf(doc: DesignDocument, version = 1): Promise<LibraryPackage> {
  const release = await prepareSketchLibrary(doc, blank('consumer'))
  return { ...release, version }
}

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function docWithLibraryInstance() {
  const fixture = libraryFixture()
  return packageOf(fixture.doc).then(pkg => {
    const consumer = blank('Consumer')
    consumer.schemaVersion = 38
    installLibrary(consumer, pkg)
    const master = consumer.designSystem!.libraries[pkg.id].nodeMap[fixture.comp.id]
    const instance = insertInstance(consumer, master, consumer.pages[0].id, { x: 10, y: 10 })
    return { consumer, pkg, master, instance, fixture }
  })
}

test('#6057 cross-document style paste keeps shared library refs or clones local resources with fidelity', async () => {
  const fixture = libraryFixture()
  const pkg = await packageOf(fixture.doc)
  const source = blank('Doc A')
  source.schemaVersion = 38
  installLibrary(source, pkg)
  const styleKey = `${pkg.id}/layerStyle`
  const varKey = `${pkg.id}/swatch`
  const shape = node('rectangle', 0, 0, 30, 20)
  shape.styleRefs = { fills: styleKey }
  shape.bindings = { 'fills.0.color': varKey }
  source.nodes[shape.id] = shape
  source.pages[0].children.push(shape.id)
  const packet = serializePropertyPacket(source, [shape.id])

  const targetWithLibrary = blank('Doc B')
  targetWithLibrary.schemaVersion = 38
  installLibrary(targetWithLibrary, pkg)
  const shapeB = node('rectangle', 0, 0, 30, 20)
  targetWithLibrary.nodes[shapeB.id] = shapeB
  targetWithLibrary.pages[0].children.push(shapeB.id)
  const withLibrary = planPropertyPaste(targetWithLibrary, packet, [shapeB.id]).candidate
  expect(withLibrary.nodes[shapeB.id].styleRefs?.fills).toBe(styleKey)
  expect(withLibrary.nodes[shapeB.id].bindings?.['fills.0.color']).toBe(varKey)

  const targetWithout = blank('Doc C')
  targetWithout.schemaVersion = 38
  const shapeC = node('rectangle', 0, 0, 30, 20)
  targetWithout.nodes[shapeC.id] = shapeC
  targetWithout.pages[0].children.push(shapeC.id)
  const without = planPropertyPaste(targetWithout, packet, [shapeC.id]).candidate
  const localStyle = without.nodes[shapeC.id].styleRefs?.fills
  const localVar = without.nodes[shapeC.id].bindings?.['fills.0.color']
  expect(localStyle?.startsWith(pkg.id)).toBe(false)
  expect(localVar?.startsWith(pkg.id)).toBe(false)
  expect(without.designSystem?.styles[localStyle ?? '']?.kind).toBe('paint')
  expect(without.designSystem?.variables[localVar ?? '']?.kind).toBe('color')
  const containers = without.designSystem?.sketchContainers as Record<string, any> | undefined
  expect(containers?.sketchSwatchVariables?.[localVar ?? '']).toBeTruthy()
  expect(containers?.sharedStyleFidelity?.[localStyle ?? '']).toBeTruthy()
  expect(() => validateDocument(without)).not.toThrow()
})

test('#6057 variant axis migration only touches instances of updated library masters', async () => {
  const libId = uid()
  const ids = { set: uid(), a: uid(), b: uid() }
  const variantLibrary = (axis: string | null) => {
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
    return { doc, a, b }
  }
  const v1 = variantLibrary('Size')
  const pkg1 = await packageOf(v1.doc, 1)
  const consumer = blank('Consumer')
  consumer.schemaVersion = 38
  installLibrary(consumer, pkg1)
  consumer.designSystem!.collections.mode = { name: 'Modes', modes: ['Default'], defaultMode: 'Default' }
  consumer.designSystem!.activeModes.mode = 'Default'
  consumer.designSystem!.variables.tone = { name: 'Tone', collection: 'mode', kind: 'string', values: { Default: 'Dark' } }
  const libMaster = consumer.designSystem!.libraries[libId].nodeMap[v1.a.id]
  const libInst = insertInstance(consumer, libMaster, consumer.pages[0].id, { x: 0, y: 0 })
  consumer.nodes[libInst].bindings = { 'componentVariants.Size': 'tone' }
  consumer.nodes[libInst].instance!.overrides.$root = { bindings: { 'componentVariants.Size': 'tone' } }
  // Unrelated local variant component with the same axis name.
  const localSet = node('section', 0, 0, 300, 200)
  localSet.name = 'LocalButton'
  localSet.componentSet = true
  localSet.fills = []
  const localA = node('frame', 0, 0, 100, 40)
  localA.name = 'LocalButton'
  localA.component = { variants: { Size: 'Compact', State: 'Default' }, properties: {} }
  const localB = node('frame', 120, 0, 100, 40)
  localB.name = 'LocalButton'
  localB.component = { variants: { Size: 'Large', State: 'Default' }, properties: {} }
  localSet.children = [localA.id, localB.id]
  consumer.nodes[localSet.id] = localSet
  consumer.nodes[localA.id] = localA
  consumer.nodes[localB.id] = localB
  consumer.pages[0].children.push(localSet.id)
  stampKeys(consumer, localSet.id)
  const localInst = insertInstance(consumer, localA.id, consumer.pages[0].id, { x: 10, y: 10 })
  consumer.nodes[localInst].bindings = { 'componentVariants.Size': 'tone' }
  const editor = makeEditor(consumer)
  const v2 = variantLibrary('Dimension')
  const pkg2 = await packageOf(v2.doc, 2)
  expect(editor.change('Rename variant axis', draft => installLibrary(draft, pkg2)).status).toBe('committed')
  const doc = editor.authoredDocument
  expect(doc.nodes[libInst].bindings?.['componentVariants.Dimension']).toBe('tone')
  expect(doc.nodes[libInst].bindings?.['componentVariants.Size']).toBeUndefined()
  const rootBindings = doc.nodes[libInst].instance?.overrides.$root?.bindings as Record<string, string> | undefined
  expect(rootBindings?.['componentVariants.Dimension']).toBe('tone')
  expect(doc.nodes[localInst].bindings?.['componentVariants.Size']).toBe('tone')
  expect(doc.nodes[localInst].bindings?.['componentVariants.Dimension']).toBeUndefined()
  expect(() => validateDocument(doc)).not.toThrow()
  const v3 = variantLibrary(null)
  const pkg3 = await packageOf(v3.doc, 3)
  expect(editor.change('Delete variant axis', draft => installLibrary(draft, pkg3)).status).toBe('committed')
  expect(editor.authoredDocument.nodes[libInst].bindings?.['componentVariants.Dimension']).toBeUndefined()
  expect(editor.authoredDocument.nodes[localInst].bindings?.['componentVariants.Size']).toBe('tone')
  expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
})

test('#6057 disabled library is hidden from Sketch swap, insertion and template surfaces', async () => {
  const fixture = libraryFixture()
  const pkg = await packageOf(fixture.doc)
  const doc = blank('Consumer')
  doc.schemaVersion = 38
  installLibrary(doc, pkg)
  const localMaster = node('frame', 200, 0, 80, 40)
  localMaster.name = 'LocalCard'
  localMaster.component = { variants: {}, properties: {} }
  doc.nodes[localMaster.id] = localMaster
  doc.pages[0].children.push(localMaster.id)
  stampKeys(doc, localMaster.id)
  const localInst = insertInstance(doc, localMaster.id, doc.pages[0].id, { x: 0, y: 0 })
  const tpl = node('frame', 400, 0, 100, 50)
  tpl.name = 'LibTemplate'
  tpl.sketchTemplate = true
  doc.nodes[tpl.id] = tpl
  doc.designSystem!.libraries[pkg.id].nodeMap['template-source'] = tpl.id
  doc.pages[0].children.push(tpl.id)
  const editor = makeEditor(doc)
  registerSketchLibrary({ id: pkg.id, name: 'LibL', version: 1, digest: pkg.digest, package: pkg, enabled: true })
  setSketchLibraryEnabled(pkg.id, false)

  await act(async () => {
    root.render(<ComponentPanel editor={editor} node={editor.state.doc.nodes[localInst]} ids={[localInst]} />)
  })
  const swap = host.querySelector<HTMLButtonElement>('button[aria-label="Replace component"], button[aria-label="替换组件"]')
  expect(swap).toBeTruthy()
  await act(async () => { swap?.click() })
  const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')].map(node => node.textContent ?? '')
  expect(options.some(text => text.includes('LocalCard'))).toBe(true)
  expect(options.some(text => text.includes('Card') && !text.includes('LocalCard'))).toBe(false)

  await act(async () => {
    root.render(<SketchInsertionDialog editor={editor}
      anchor={{ documentId: editor.state.doc.id, page: editor.state.doc.pages[0].id, generation: editor.sessionGeneration, point: { x: 0, y: 0 }, kind: 'symbol' }}
      onClose={() => {}} />)
  })
  const insertedNames = [...document.querySelectorAll('.sketch-asset-picker-name')].map(node => node.textContent)
  expect(insertedNames).toContain('LocalCard')
  expect(insertedNames).not.toContain('Card')

  await act(async () => {
    root.render(<SketchTemplateBrowser editor={editor} graphic={false}><div>Default templates</div></SketchTemplateBrowser>)
  })
  expect(host.querySelector('.sketch-template-library')).toBeNull()
})

test('#6057 missing library and missing master expose Missing Library badge and repair actions', async () => {
  ;(window as { coreDesktop?: unknown }).coreDesktop = { version: 1, workspace: {} }
  const { consumer, pkg, instance } = await docWithLibraryInstance()
  const editor = makeEditor(consumer)
  await act(async () => {
    root.render(<ComponentPanel editor={editor} node={editor.state.doc.nodes[instance]} ids={[instance]} />)
  })
  expect(host.querySelector('[data-testid="sketch-missing-library"]')?.textContent).toBe('Missing Library')
  const unlinkButton = host.querySelector<HTMLButtonElement>('button[aria-label="Unlink from Library"]')
  expect(unlinkButton).toBeTruthy()
  expect(host.querySelector<HTMLButtonElement>('button[aria-label="Detach Instance"]')).toBeTruthy()
  expect(host.querySelector<HTMLButtonElement>('button[aria-label="Locate Library…"]')).toBeTruthy()
  const masterBefore = editor.authoredDocument.nodes[instance].instance!.componentId
  await act(async () => { unlinkButton?.click() })
  expect(editor.authoredDocument.nodes[instance]?.instance?.componentId).toBe(masterBefore)
  expect(assetLink(editor.authoredDocument, 'symbols', masterBefore)).toBeUndefined()
  expect(editor.authoredDocument.nodes[masterBefore]?.component).toBeTruthy()

  const missingDoc = blank('Missing master')
  missingDoc.schemaVersion = 38
  const orphan = node('frame', 10, 10, 80, 40)
  orphan.name = 'Orphan'
  orphan.instance = { componentId: 'missing-master-id', overrides: {}, propertyValues: {} }
  missingDoc.nodes[orphan.id] = orphan
  missingDoc.pages[0].children = [orphan.id]
  const fakeEditor = {
    authoredDocument: missingDoc,
    state: { busy: false, selection: [orphan.id], page: missingDoc.pages[0].id, doc: missingDoc },
    interactionActive: false,
    subscribe: () => () => {},
    notify: () => {},
    parentMap: () => new Map([[orphan.id, missingDoc.pages[0].id]]),
  } as unknown as Editor
  await act(async () => {
    root.render(<SketchLibraryActions editor={fakeEditor} id="missing-master-id" category="symbols" instance={orphan.id} />)
  })
  expect(host.querySelector('[data-testid="sketch-missing-library"]')?.textContent).toBe('Missing Library')
  const detach = host.querySelector<HTMLButtonElement>('button[aria-label="Detach Instance"]')
  expect(detach).toBeTruthy()
  expect(detach?.disabled).toBe(false)
  expect(host.querySelector<HTMLButtonElement>('button[aria-label="Unlink from Library"]')).toBeTruthy()
})

test('#6057 Locate Library adopts embedded foreign style and reports attachment', async () => {
  ;(window as { coreDesktop?: unknown }).coreDesktop = { version: 1, workspace: {} }
  const fixture = libraryFixture()
  const pkg = await packageOf(fixture.doc)
  const doc = blank('Opened Sketch')
  doc.schemaVersion = 38
  const system = doc.designSystem = emptySystem()
  const styleId = `${pkg.id}/layerStyle`
  const wire = uid().toUpperCase()
  system.styles[styleId] = { name: 'Card', kind: 'paint', value: [paint('#00aa88')] }
  system.sketchContainers = {
    foreignLayerStyles: [{
      _class: 'MSImmutableForeignLayerStyle',
      libraryID: pkg.id.toUpperCase(),
      sourceLibraryName: pkg.name,
      remoteStyleID: 'layerStyle',
      localSharedStyle: { _class: 'sharedStyle', do_objectID: wire, name: 'Card', value: { _class: 'style', fills: [] } },
    }],
    sharedStyleIds: { [wire]: styleId },
  }
  const rect = node('rectangle', 0, 0, 20, 20)
  rect.styleRefs = { fills: styleId }
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = makeEditor(doc)
  editor.select([rect.id])
  const notices: string[] = []
  const notify = editor.notify.bind(editor)
  editor.notify = (text, ...rest) => { notices.push(String(text)); return notify(text, ...rest) }
  await act(async () => {
    root.render(<SketchLibraryActions editor={editor} id={styleId} category="layer" />)
  })
  const input = host.querySelector<HTMLInputElement>('input[aria-label="Locate Library…"]')
  expect(input).toBeTruthy()
  const file = new File([JSON.stringify(pkg)], `${pkg.id}.fdlib`, { type: 'application/json' })
  Object.defineProperty(file, 'text', { configurable: true, value: async () => JSON.stringify(pkg) })
  Object.defineProperty(input, 'files', { configurable: true, value: [file] })
  await act(async () => {
    input?.dispatchEvent(new Event('change', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 30))
  })
  expect(notices).toContain('Library attached.')
  expect(editor.authoredDocument.designSystem?.libraries[pkg.id]).toBeTruthy()
  expect(editor.authoredDocument.nodes[rect.id].styleRefs?.fills).toBe(styleId)
  expect(editor.state.selection).toEqual([rect.id])
  const containers = editor.authoredDocument.designSystem?.sketchContainers as Record<string, any> | undefined
  expect(containers?.foreignLayerStyles ?? []).toEqual([])
  expect(containers?.sketchInstalledStyles?.[styleId]).toBe(pkg.id)
  expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
})

test('#6057 Sketch Libraries Manager lists embedded external libraries and uninstall preserves existing instances', async () => {
  const embedded = blank('Sketch doc')
  embedded.schemaVersion = 38
  const external = uid().toUpperCase()
  const foreignStyle = uid()
  embedded.designSystem = emptySystem()
  embedded.designSystem.styles[foreignStyle] = { name: 'Foreign Style', kind: 'paint', value: [paint('#222222')] }
  embedded.designSystem.sketchContainers = {
    foreignLayerStyles: [{
      _class: 'MSImmutableForeignLayerStyle',
      libraryID: external,
      sourceLibraryName: 'Embedded External',
      remoteStyleID: 'REMOTE',
      localSharedStyle: { do_objectID: foreignStyle },
    }],
  }
  const embeddedEditor = makeEditor(embedded)
  await act(async () => {
    root.render(<SketchLibrariesManager editor={embeddedEditor} />)
  })
  expect(host.textContent).toContain('Embedded External')
  expect(host.textContent).not.toContain('No libraries yet')
  await act(async () => root.unmount())

  const { consumer, pkg, instance, fixture } = await docWithLibraryInstance()
  registerSketchLibrary({ id: pkg.id, name: pkg.name, version: pkg.version, digest: pkg.digest, package: pkg, enabled: true })
  const editor = makeEditor(consumer)
  root = createRoot(host)
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  await act(async () => {
    root.render(<SketchLibrariesManager editor={editor} />)
  })
  const uninstall = [...host.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => button.textContent === 'Uninstall Library')
  expect(uninstall).toBeTruthy()
  await act(async () => { uninstall?.click() })
  const doc = editor.authoredDocument
  expect(doc.designSystem?.libraries[pkg.id]).toBeUndefined()
  expect(doc.nodes[instance]?.instance?.componentId).toBeDefined()
  const localMaster = doc.nodes[fixture.comp.id] ?? Object.values(doc.nodes).find(node => node.component && node.name === 'Card')
  expect(localMaster).toBeTruthy()
  expect(localMaster?.component).toBeTruthy()
  for (const field of ['sketchForeignLibraryID', 'sketchForeignSymbolRaw', 'sketchForeignVariantSetRaw']) {
    expect(localMaster?.bindings?.[field]).toBeUndefined()
    const meta = doc.designSystem?.sketchContainers?.nodeMetadata as Record<string, { bindings?: Record<string, string> }> | undefined
    expect(meta?.[localMaster!.id]?.bindings?.[field]).toBeUndefined()
  }
  expect(Object.keys(doc.designSystem?.styles ?? {}).some(key => key.startsWith(`${pkg.id}/`))).toBe(false)
  const localStyleKey = Object.keys(doc.designSystem?.styles ?? {}).find(key => doc.designSystem?.styles[key].name === 'Card')
  expect(localStyleKey).toBeTruthy()
  expect(localStyleKey?.includes('/')).toBe(false)
  const surface = Object.values(doc.nodes).find(node => node.name === 'Surface')
  expect(surface?.styleRefs?.fills).toBe(localStyleKey)
  expect(() => validateDocument(doc)).not.toThrow()
})
