import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import {
  clearCodeConnectStore,
  codeConnectMappingKey,
  codeConnectMappingReferenceStatus,
  codeConnectTargetForNode,
  collectCodeConnectTargets,
  listCodeConnectMappings,
  removeCodeConnectMapping,
  saveCodeConnectMapping,
} from './code-connect'
import { removeComponentProperty } from './component-binding-hygiene'
import { insertInstance, instanceHasChanges } from './components'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { blank, node, paint, uid, validateDocument, type DesignDocument } from './model'
import { RASTER_REF } from './raster-assets'
import { eraseVariantAxisBinding, writeVariantAxisBinding } from './variant-binding-paths'
import { exportRunnableApp } from './automation/app-export'
import { runnableAppFixture } from './automation/app-export-fixture'
import { validateAppDefinition } from './automation/app-export-schema'
import { captureRaster } from './automation/raster'
import { AutomationError } from './automation/types'

const PNG_1X1 =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

const editors: Editor[] = []

beforeEach(() => {
  clearCodeConnectStore()
})

afterEach(() => {
  clearCodeConnectStore()
  editors.splice(0).forEach(editor => editor.dispose())
})

function makeEditor(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

describe('#7539 Code Connect protected pages and control-character key hygiene', () => {
  function protectedCodeConnectDoc() {
    const doc = blank('Code Connect protected pages')
    const mainPage = doc.pages[0]
    const libPage = { id: uid(), name: 'External Library', children: [] as string[], background: '#ffffff' }
    const figHiddenPage = { id: uid(), name: 'Figma Internal', children: [] as string[], background: '#ffffff' }
    const docInternalPage = { id: uid(), name: 'Doc Internal', children: [] as string[], background: '#ffffff' }
    const internalOnlyPage = Object.assign(
      { id: uid(), name: 'Internal Only Canvas', children: [] as string[], background: '#ffffff' },
      { internalOnly: true },
    )
    const auxPage = { id: uid(), name: 'Sketch Aux', children: [] as string[], background: '#ffffff' }
    doc.pages = [mainPage, libPage, figHiddenPage, docInternalPage, internalOnlyPage, auxPage]

    const userComp = node('frame', 0, 0, 120, 48)
    userComp.name = 'UserButton'
    userComp.component = { variants: {}, properties: {} }

    const libMaster = node('frame', 0, 0, 120, 48)
    libMaster.name = 'LibButton'
    libMaster.component = { variants: {}, properties: {} }
    const libMasterChild = node('rectangle', 4, 4, 20, 20)
    libMaster.children = [libMasterChild.id]

    const userLibInst = node('frame', 160, 0, 120, 48)
    userLibInst.name = 'UserLibButtonInst'
    userLibInst.instance = { componentId: libMaster.id, overrides: {}, propertyValues: {} }

    const figHiddenComp = node('frame', 0, 0, 120, 48)
    figHiddenComp.name = 'FigHiddenComp'
    figHiddenComp.component = { variants: {}, properties: {} }

    const docInternalComp = node('frame', 0, 0, 120, 48)
    docInternalComp.name = 'DocInternalComp'
    docInternalComp.component = { variants: {}, properties: {} }

    const internalOnlyComp = node('frame', 0, 0, 120, 48)
    internalOnlyComp.name = 'InternalOnlyComp'
    internalOnlyComp.component = { variants: {}, properties: {} }

    const auxComp = node('frame', 0, 0, 120, 48)
    auxComp.name = 'AuxComp'
    auxComp.component = { variants: {}, properties: {} }

    doc.nodes = {
      [userComp.id]: userComp,
      [libMaster.id]: libMaster,
      [libMasterChild.id]: libMasterChild,
      [userLibInst.id]: userLibInst,
      [figHiddenComp.id]: figHiddenComp,
      [docInternalComp.id]: docInternalComp,
      [internalOnlyComp.id]: internalOnlyComp,
      [auxComp.id]: auxComp,
    }
    mainPage.children = [userComp.id, userLibInst.id]
    libPage.children = [libMaster.id]
    figHiddenPage.children = [figHiddenComp.id]
    docInternalPage.children = [docInternalComp.id]
    internalOnlyPage.children = [internalOnlyComp.id]
    auxPage.children = [auxComp.id]

    doc.designSystem = {
      ...emptySystem(),
      libraries: {
        'ext-kit': {
          name: 'External Kit',
          version: 1,
          digest: 'digest-1',
          pageId: libPage.id,
          componentIds: [libMaster.id],
          nodeMap: { [libMaster.id]: libMaster.id },
        },
      },
      sketchContainers: {
        figDocument: { source: 'figma', internalPages: [figHiddenPage.id] },
        sketchAuxiliaryPages: { [auxPage.id]: 'Auxiliary' },
      },
    }
    ;(doc as DesignDocument & { internalPages?: string[] }).internalPages = [docInternalPage.id]

    return {
      doc,
      userComp,
      userLibInst,
      libMaster,
      libMasterChild,
      figHiddenComp,
      docInternalComp,
      internalOnlyComp,
      auxComp,
    }
  }

  test('blocks external library, figDocument.internalPages, doc.internalPages, internalOnly, and auxiliary pages across all Code Connect entry points', () => {
    const f = protectedCodeConnectDoc()
    const collected = collectCodeConnectTargets(f.doc)
    const ids = collected.targets.map(t => t.nodeId)
    expect(ids).toEqual([f.userComp.id, f.userLibInst.id])

    const protectedNodes = [
      f.libMaster,
      f.libMasterChild,
      f.figHiddenComp,
      f.docInternalComp,
      f.internalOnlyComp,
      f.auxComp,
    ]
    for (const target of protectedNodes) {
      expect(codeConnectTargetForNode(f.doc, target.id)).toBeNull()
      expect(saveCodeConnectMapping(f.doc, {
        nodeId: target.id,
        label: 'React',
        componentName: target.name,
        source: `./${target.name}`,
      })).toEqual({ ok: false, code: 'not_found', field: 'nodeId' })
      expect(codeConnectMappingReferenceStatus(f.doc, {
        nodeId: target.id,
        componentId: target.id,
        label: 'React',
        componentName: target.name,
        source: `./${target.name}`,
        snippet: '',
        documentRevision: 0,
      })).toEqual({ valid: false, reason: 'node_missing' })
    }
    expect(listCodeConnectMappings(f.doc.id)).toEqual([])

    // Local user-page instance referencing an external library component stays valid.
    expect(codeConnectTargetForNode(f.doc, f.userLibInst.id)?.nodeId).toBe(f.userLibInst.id)
    expect(saveCodeConnectMapping(f.doc, {
      nodeId: f.userLibInst.id,
      label: 'React',
      componentName: 'KitButton',
      source: "import { KitButton } from '@kit/button'",
    })).toMatchObject({ ok: true, created: true })
  })

  test('rejects NUL bytes and control characters in nodeId and label so keys remain safely deletable', () => {
    const f = protectedCodeConnectDoc()
    expect(saveCodeConnectMapping(f.doc, {
      nodeId: f.userComp.id,
      label: 'React\u0000Injected',
      componentName: 'UserButton',
      source: './UserButton',
    })).toEqual({ ok: false, code: 'invalid_field', field: 'label' })

    expect(saveCodeConnectMapping(f.doc, {
      nodeId: f.userComp.id,
      label: 'React\nLine2',
      componentName: 'UserButton',
      source: './UserButton',
    })).toEqual({ ok: false, code: 'invalid_field', field: 'label' })

    expect(saveCodeConnectMapping(f.doc, {
      nodeId: f.userComp.id,
      label: 'React\u007f',
      componentName: 'UserButton',
      source: './UserButton',
    })).toEqual({ ok: false, code: 'invalid_field', field: 'label' })

    expect(saveCodeConnectMapping(f.doc, {
      nodeId: `${f.userComp.id}\u0000extra`,
      label: 'React',
      componentName: 'UserButton',
      source: './UserButton',
    })).toEqual({ ok: false, code: 'invalid_field', field: 'nodeId' })

    expect(listCodeConnectMappings(f.doc.id)).toEqual([])

    // Legitimate trimmed label produces a single NUL delimiter and removes cleanly.
    const saved = saveCodeConnectMapping(f.doc, {
      nodeId: f.userComp.id,
      label: '  React  ',
      componentName: 'UserButton',
      source: './UserButton',
    })
    expect(saved).toMatchObject({ ok: true, mapping: { label: 'React' } })
    const key = codeConnectMappingKey(f.userComp.id, 'React')
    expect(key.split('\u0000')).toHaveLength(2)
    expect(removeCodeConnectMapping(f.doc.id, key)).toBe(true)
    expect(listCodeConnectMappings(f.doc.id)).toEqual([])
  })
})

describe('#7539 removeComponentProperty protects locked and external library instances', () => {
  test('cleans editable user-page instances while leaving locked, ancestor-locked, and external library page instances untouched', () => {
    const doc = blank('Component property lock and library guard')
    doc.schemaVersion = 42
    const sys = (doc.designSystem = emptySystem())
    sys.collections.col = { name: 'Tokens', modes: ['Light'], defaultMode: 'Light' }
    sys.activeModes.col = 'Light'
    sys.variables.titleVar = {
      name: 'TitleVar',
      collection: 'col',
      kind: 'string',
      values: { Light: 'Bound Title' },
    }

    const mainPage = doc.pages[0]
    const libPage = { id: uid(), name: 'External Library', children: [] as string[], background: '#ffffff' }
    doc.pages = [mainPage, libPage]

    const label = node('text', 8, 8, 100, 24)
    label.componentKey = 'lbl'
    label.text = 'Default'

    const master = node('frame', 0, 0, 140, 44)
    master.name = 'CardMaster'
    master.children = [label.id]
    master.component = {
      description: '',
      variants: {},
      properties: {
        title: { name: 'Title', kind: 'text', targetKey: 'lbl', defaultValue: 'Default' },
      },
    }

    const lockedHost = node('frame', 360, 0, 200, 80)
    lockedHost.name = 'LockedContainer'
    lockedHost.locked = true

    doc.nodes = { [master.id]: master, [label.id]: label, [lockedHost.id]: lockedHost }
    mainPage.children = [master.id, lockedHost.id]

    const editableInstId = insertInstance(doc, master.id, mainPage.id, { x: 180, y: 0 })
    doc.nodes[editableInstId].instance!.propertyValues.title = 'Editable Custom'
    doc.nodes[editableInstId].bindings = { 'componentOverrides.title': 'titleVar' }
    doc.nodes[editableInstId].instance!.overrides.$root = {
      bindings: { 'componentOverrides.title': 'titleVar' },
    }

    const lockedInstId = insertInstance(doc, master.id, mainPage.id, { x: 180, y: 80 })
    doc.nodes[lockedInstId].locked = true
    doc.nodes[lockedInstId].instance!.propertyValues.title = 'Locked Custom'

    const lockedBoundInstId = insertInstance(doc, master.id, mainPage.id, { x: 180, y: 140 })
    doc.nodes[lockedBoundInstId].locked = true
    doc.nodes[lockedBoundInstId].bindings = { 'componentOverrides.title': 'titleVar' }
    doc.nodes[lockedBoundInstId].instance!.overrides.$root = {
      bindings: { 'componentOverrides.title': 'titleVar' },
    }

    const ancestorLockedInstId = insertInstance(doc, master.id, mainPage.id, { x: 10, y: 10 }, lockedHost.id)
    doc.nodes[ancestorLockedInstId].instance!.propertyValues.title = 'Ancestor Locked Custom'

    const libInstId = insertInstance(doc, master.id, libPage.id, { x: 0, y: 0 })
    doc.nodes[libInstId].instance!.propertyValues.title = 'Library Custom'

    const libMasterLabel = node('text', 4, 4, 80, 20)
    libMasterLabel.componentKey = 'lib-lbl'
    libMasterLabel.text = 'Lib'
    const libMaster = node('frame', 0, 80, 120, 40)
    libMaster.children = [libMasterLabel.id]
    libMaster.component = {
      description: '',
      variants: {},
      properties: {
        libTitle: { name: 'LibTitle', kind: 'text', targetKey: 'lib-lbl', defaultValue: 'Lib' },
      },
    }
    doc.nodes[libMasterLabel.id] = libMasterLabel
    doc.nodes[libMaster.id] = libMaster
    libPage.children.push(libMaster.id)

    sys.libraries['ext-kit'] = {
      name: 'External Kit',
      version: 1,
      digest: 'd1',
      pageId: libPage.id,
      componentIds: [libMaster.id],
      nodeMap: { [libMaster.id]: libMaster.id },
    }

    const editor = makeEditor(doc)
    let removed = false
    let removedLibMaster = true
    editor.change('Remove component property with protected/locked instances', draft => {
      removed = removeComponentProperty(draft, master.id, 'title')
      removedLibMaster = removeComponentProperty(draft, libMaster.id, 'libTitle')
    })

    const after = editor.state.doc
    expect(removed).toBe(true)
    expect(removedLibMaster).toBe(false)
    expect(after.nodes[master.id].component?.properties.title).toBeUndefined()
    expect(after.nodes[libMaster.id].component?.properties.libTitle).toBeDefined()

    // Editable user instance was purged cleanly.
    expect(after.nodes[editableInstId].instance?.propertyValues.title).toBeUndefined()
    expect(after.nodes[editableInstId].bindings).toBeUndefined()
    expect(after.nodes[editableInstId].instance?.overrides.$root).toBeUndefined()

    // Locked, ancestor-locked, and external library page instances were NOT mutated.
    expect(after.nodes[lockedInstId].instance?.propertyValues.title).toBe('Locked Custom')
    expect(after.nodes[lockedBoundInstId].bindings?.['componentOverrides.title']).toBe('titleVar')
    expect(after.nodes[lockedBoundInstId].instance?.propertyValues.title).toBe('Bound Title')
    expect(after.nodes[ancestorLockedInstId].instance?.propertyValues.title).toBe('Ancestor Locked Custom')
    expect(after.nodes[libInstId].instance?.propertyValues.title).toBe('Library Custom')
    expect(() => validateDocument(after)).not.toThrow()
  })
})

describe('#7539 writeVariantAxisBinding / eraseVariantAxisBinding validation and clean override pruning', () => {
  function nestedVariantFixture() {
    const doc = blank('Nested variant binding hygiene')
    doc.schemaVersion = 42
    const sys = (doc.designSystem = emptySystem())
    sys.collections.col = { name: 'Tokens', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    sys.activeModes.col = 'Light'
    sys.variables.sizeVar = {
      name: 'SizeVar',
      collection: 'col',
      kind: 'string',
      values: { Light: 'Large', Dark: 'Small' },
    }
    sys.variables.colorVar = {
      name: 'ColorVar',
      collection: 'col',
      kind: 'color',
      values: { Light: '#2563eb', Dark: '#1d4ed8' },
    }

    const smallVar = node('frame', 0, 0, 80, 32)
    smallVar.name = 'Size=Small'
    smallVar.component = { variants: { Size: 'Small' }, properties: {} }

    const largeVar = node('frame', 100, 0, 120, 44)
    largeVar.name = 'Size=Large'
    largeVar.component = { variants: { Size: 'Large' }, properties: {} }

    const setNode = node('frame', 0, 0, 240, 60)
    setNode.name = 'BadgeSet'
    setNode.componentSet = true
    setNode.children = [smallVar.id, largeVar.id]

    const outerMaster = node('frame', 0, 100, 200, 100)
    outerMaster.name = 'CardMaster'
    outerMaster.component = { variants: {}, properties: {} }

    doc.nodes = {
      [setNode.id]: setNode,
      [smallVar.id]: smallVar,
      [largeVar.id]: largeVar,
      [outerMaster.id]: outerMaster,
    }
    doc.pages[0].children = [setNode.id, outerMaster.id]

    const nestedTemplateId = insertInstance(doc, smallVar.id, doc.pages[0].id, { x: 10, y: 10 }, outerMaster.id)
    doc.nodes[nestedTemplateId].componentKey = 'nested-badge'

    const outerInstId = insertInstance(doc, outerMaster.id, doc.pages[0].id, { x: 300, y: 100 })
    const editor = makeEditor(doc)
    const nestedMaterializedId = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === outerInstId && n.instanceOrigin.key === 'nested-badge',
    )!.id

    return { editor, outerInstId, nestedMaterializedId, nestedTemplateId }
  }

  test('rejects nonexistent and incompatible variable IDs, and removes empty override entries on erase so instanceHasChanges returns false', () => {
    const { editor, outerInstId, nestedMaterializedId } = nestedVariantFixture()
    expect(instanceHasChanges(editor.state.doc, outerInstId)).toBe(false)

    // Nonexistent, prototype-key, and color variables must fail closed before mutating the draft.
    const snapshot = structuredClone(editor.state.doc)
    expect(() => writeVariantAxisBinding(snapshot, nestedMaterializedId, 'Size', 'nonexistent-var-id')).toThrow()
    expect(() => writeVariantAxisBinding(snapshot, nestedMaterializedId, 'Size', 'toString')).toThrow()
    expect(() => writeVariantAxisBinding(snapshot, nestedMaterializedId, 'Size', 'colorVar')).toThrow()
    expect(instanceHasChanges(snapshot, outerInstId)).toBe(false)

    // Valid string variable binds cleanly, and erasing removes both empty bindings and empty overrides[key].
    editor.change('Bind nested variant axis', draft => {
      writeVariantAxisBinding(draft, nestedMaterializedId, 'Size', 'sizeVar')
    })
    expect(instanceHasChanges(editor.state.doc, outerInstId)).toBe(true)
    expect(editor.state.doc.nodes[outerInstId].instance?.overrides['nested-badge']).toEqual({
      bindings: { 'componentVariants.Size': 'sizeVar' },
    })

    let erased = false
    editor.change('Erase nested variant axis', draft => {
      erased = eraseVariantAxisBinding(draft, nestedMaterializedId, 'Size')
    })
    expect(erased).toBe(true)
    expect(editor.state.doc.nodes[outerInstId].instance?.overrides['nested-badge']).toBeUndefined()
    expect(editor.state.doc.nodes[outerInstId].instance?.overrides).toEqual({})
    expect(instanceHasChanges(editor.state.doc, outerInstId)).toBe(false)
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  })

  test('preserves sibling override fields when erasing nested variant binding and preserves explicit unbind when template was bound', () => {
    const { editor, outerInstId, nestedMaterializedId, nestedTemplateId } = nestedVariantFixture()

    // Sibling override field (opacity) survives while empty bindings property is removed.
    editor.change('Add sibling override and bind variant', draft => {
      draft.nodes[outerInstId].instance!.overrides['nested-badge'] = { opacity: 0.5 }
      writeVariantAxisBinding(draft, nestedMaterializedId, 'Size', 'sizeVar')
    })
    editor.change('Erase variant binding only', draft => {
      expect(eraseVariantAxisBinding(draft, nestedMaterializedId, 'Size')).toBe(true)
    })
    expect(editor.state.doc.nodes[outerInstId].instance?.overrides['nested-badge']).toEqual({ opacity: 0.5 })

    // When the template nested instance itself carries a variant binding, erasing keeps explicit empty `bindings: {}`.
    editor.change('Bind template nested instance and reset outer override', draft => {
      draft.nodes[outerInstId].instance!.overrides = {}
      writeVariantAxisBinding(draft, nestedTemplateId, 'Size', 'sizeVar')
    })
    const liveNestedId = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === outerInstId && n.instanceOrigin.key === 'nested-badge',
    )!.id
    editor.change('Unbind template-inherited variant binding on outer instance', draft => {
      expect(eraseVariantAxisBinding(draft, liveNestedId, 'Size')).toBe(true)
    })
    expect(editor.state.doc.nodes[outerInstId].instance?.overrides['nested-badge']).toEqual({ bindings: {} })
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  })
})

describe('#7540 offline runnable app export and raster export', () => {
  test('exportRunnableApp preserves fd-raster: embedded images from designSystem.rasterAssets without OFFLINE_ASSET_OMITTED', () => {
    const f = runnableAppFixture()
    f.document.schemaVersion = 42
    const validRef = `${RASTER_REF}11111111-1111-4111-8111-111111111111`
    const missingRef = `${RASTER_REF}22222222-2222-4222-8222-222222222222`
    f.document.designSystem = {
      ...emptySystem(),
      rasterAssets: { [validRef]: PNG_1X1 },
    }
    const heroImg = paint('#ffffff', 'image')
    heroImg.image = validRef
    f.document.nodes[f.ids.home].fills.push(heroImg)

    const editor = makeEditor(f.document)
    const before = JSON.stringify(editor.state.doc)
    const bundle = exportRunnableApp(editor.state.doc, { version: 1, app: f.app })

    expect(JSON.stringify(editor.state.doc)).toBe(before)
    expect(bundle.assets).toHaveLength(1)
    expect(bundle.assets[0].source).toBe('embedded')
    expect(bundle.assets[0].emitted).toBe(true)
    expect(bundle.assets[0].dataUrl).toBe(PNG_1X1)
    expect(bundle.warnings.filter(w => w.code === 'OFFLINE_ASSET_OMITTED')).toEqual([])

    // Dangling fd-raster: ref and external URLs are still omitted with explicit warnings.
    const docWithDangling = structuredClone(f.document)
    const badImg = paint('#ffffff', 'image')
    badImg.image = missingRef
    const remoteImg = paint('#ffffff', 'image')
    remoteImg.image = 'https://remote.example.test/leak.png'
    docWithDangling.nodes[f.ids.tasks].fills.push(badImg, remoteImg)
    const bundleWithOmitted = exportRunnableApp(docWithDangling, { version: 1, app: f.app })
    expect(bundleWithOmitted.assets).toHaveLength(1)
    expect(bundleWithOmitted.warnings.filter(w => w.code === 'OFFLINE_ASSET_OMITTED')).toHaveLength(2)
    expect(JSON.stringify(bundleWithOmitted)).not.toContain('remote.example.test')
  })

  test('validateAppDefinition, exportRunnableApp, and captureRaster fail closed with protected_page on protected/internal/auxiliary pages', async () => {
    const f = runnableAppFixture()
    const libPage = { id: uid(), name: 'External Library', children: [] as string[], background: '#ffffff' }
    const figHiddenPage = { id: uid(), name: 'Figma Hidden', children: [] as string[], background: '#ffffff' }
    const docInternalPage = { id: uid(), name: 'Doc Internal', children: [] as string[], background: '#ffffff' }
    const internalOnlyPage = Object.assign(
      { id: uid(), name: 'Internal Only', children: [] as string[], background: '#ffffff' },
      { internalOnly: true },
    )
    const auxPage = { id: uid(), name: 'Sketch Aux', children: [] as string[], background: '#ffffff' }

    const libScreen = node('frame', 0, 0, 320, 240)
    libScreen.name = 'LibSecretScreen'
    const figHiddenScreen = node('frame', 0, 0, 320, 240)
    figHiddenScreen.name = 'FigHiddenSecretScreen'
    const docInternalScreen = node('frame', 0, 0, 320, 240)
    docInternalScreen.name = 'DocInternalSecretScreen'
    const internalOnlyScreen = node('frame', 0, 0, 320, 240)
    internalOnlyScreen.name = 'InternalOnlySecretScreen'
    const auxScreen = node('frame', 0, 0, 320, 240)
    auxScreen.name = 'AuxSecretScreen'

    for (const s of [libScreen, figHiddenScreen, docInternalScreen, internalOnlyScreen, auxScreen]) {
      f.document.nodes[s.id] = s
    }
    libPage.children = [libScreen.id]
    figHiddenPage.children = [figHiddenScreen.id]
    docInternalPage.children = [docInternalScreen.id]
    internalOnlyPage.children = [internalOnlyScreen.id]
    auxPage.children = [auxScreen.id]
    f.document.pages.push(libPage, figHiddenPage, docInternalPage, internalOnlyPage, auxPage)

    f.document.designSystem = {
      ...emptySystem(),
      libraries: {
        'ext-kit': {
          name: 'External Kit',
          version: 1,
          digest: 'd2',
          pageId: libPage.id,
          componentIds: [libScreen.id],
          nodeMap: { [libScreen.id]: libScreen.id },
        },
      },
      sketchContainers: {
        figDocument: { source: 'figma', internalPages: [figHiddenPage.id] },
        sketchAuxiliaryPages: { [auxPage.id]: 'Auxiliary' },
      },
    }
    ;(f.document as DesignDocument & { internalPages?: string[] }).internalPages = [docInternalPage.id]

    const protectedCases = [
      { label: 'external library page', pageId: libPage.id, screenId: libScreen.id },
      { label: 'figDocument internal page', pageId: figHiddenPage.id, screenId: figHiddenScreen.id },
      { label: 'doc.internalPages page', pageId: docInternalPage.id, screenId: docInternalScreen.id },
      { label: 'internalOnly page', pageId: internalOnlyPage.id, screenId: internalOnlyScreen.id },
      { label: 'sketch auxiliary page', pageId: auxPage.id, screenId: auxScreen.id },
    ]

    for (const item of protectedCases) {
      const appOnProtectedPage = {
        id: 'protected-app',
        routes: [{ path: '/secret', nodeId: item.screenId, title: 'Secret', pageId: item.pageId }],
        initialRoute: '/secret',
        state: {},
        actions: [],
        collections: [],
        forms: [],
        lists: [],
        textBindings: [],
      }

      // Direct pageId targeting protected page
      try {
        validateAppDefinition(f.document, item.pageId, appOnProtectedPage)
        expect.unreachable(`validateAppDefinition must reject ${item.label}`)
      } catch (error) {
        expect(error).toBeInstanceOf(AutomationError)
        expect((error as AutomationError).code).toBe('protected_page')
      }

      // Valid default pageId, but route.pageId targets protected page
      try {
        exportRunnableApp(f.document, { version: 1, pageId: f.document.pages[0].id, app: appOnProtectedPage })
        expect.unreachable(`exportRunnableApp route must reject ${item.label}`)
      } catch (error) {
        expect(error).toBeInstanceOf(AutomationError)
        expect((error as AutomationError).code).toBe('protected_page')
      }

      // captureRaster must fail closed BEFORE checking Worker availability
      await expect(
        captureRaster(f.document, { pageId: item.pageId }, new AbortController().signal),
      ).rejects.toMatchObject({ code: 'protected_page' })
    }

    // Default/inferred pageId when all pages are protected must fail closed;
    // when pages[0] is protected and a user page follows, captureRaster selects
    // the first non-protected user page (matching context.ts, #8015).
    const protectedFirstDoc = structuredClone(f.document)
    protectedFirstDoc.pages = [libPage, ...f.document.pages.filter(p => p.id !== libPage.id)]
    try {
      exportRunnableApp(protectedFirstDoc, { version: 1, app: f.app })
      expect.unreachable('exportRunnableApp with protected default page[0] must fail closed')
    } catch (error) {
      expect(error).toBeInstanceOf(AutomationError)
      expect((error as AutomationError).code).toBe('protected_page')
    }
    const protectedOnlyDoc = structuredClone(f.document)
    protectedOnlyDoc.pages = [libPage]
    await expect(
      captureRaster(protectedOnlyDoc, {}, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'protected_page' })
    protectedFirstDoc.schemaVersion = 4
    await expect(
      captureRaster(protectedFirstDoc, {}, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'renderer_unavailable' })

    // Passing a protected external library node via nodeIds on a user page also fails closed.
    await expect(
      captureRaster(f.document, { pageId: f.document.pages[0].id, nodeIds: [libScreen.id] }, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'protected_page' })
  })
})
