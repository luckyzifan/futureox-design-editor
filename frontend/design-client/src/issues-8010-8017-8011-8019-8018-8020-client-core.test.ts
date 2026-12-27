// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { remapInstance } from './components'
import { emptySystem, installLibrary, publishLibrary, type LibraryPackage } from './design-system'
import { Editor } from './engine'
import { validate_document_json } from './generated/design-kernel/design_kernel'
import { createTiffRowCascade, hasKnownStillRasterMagic } from './image-import'
import {
  createInterfacePreference,
  FIGMA_INSPECTOR_WIDTH,
  FIGMA_LAYERS_WIDTH,
  INTERFACE_PREFERENCE_KEY,
  interfacePreference,
  layersWidthsFrom,
  panelWidth,
  SKETCH_INSPECTOR_WIDTH,
  SKETCH_LAYERS_WIDTH,
  SKETCH_LEFT_PANEL_MIN,
  SKETCH_RIGHT_PANEL_MIN,
  validSketchGuideColor,
} from './interface-preference'
import { createLayerTreeSearchIndex, layerTreeRows, visibleLayerBranch } from './layer-tree'
import { blank, defaultSizing, node, paint, validateDocument, type DesignDocument, type DesignNode } from './model'
import type { PrototypeState } from './prototype'
import {
  applyRuntimeVariantVariableBindings,
  clearPrototypeModeHandoff,
  consumePrototypeModeHandoff,
  hasAnyVariantAxisBinding,
  propagateCrossFrameInstanceStates,
  savePrototypeModeHandoff,
  templateSubtreeNode,
} from './prototype-state-sync'
import { resizeNodeDimension, selectionMetric, setNodePosition } from './selection-properties'
import { changeSketchContainerType, convertPageGroupsToFrames } from './sketch-container-commands'
import {
  applyRegisteredSketchLibraries,
  BUILTIN_SKETCH_LIBRARIES,
  isSketchLibraryEnabled,
  registerSketchLibrary,
  reloadSketchLibraryRegistryFromStorage,
  removeSketchLibrary,
  resetSketchLibraryRegistry,
  setSketchLibraryEnabled,
  SKETCH_LIBRARY_REGISTRY_KEY,
  sketchLibraryPackage,
  sketchLibraryRecord,
  sketchLibrarySourceFile,
  sketchLibraryUpdates,
} from './sketch-library-registry'
import { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'
import {
  renameSketchVariantAxis,
  renameSketchVariantValue,
  setSketchVariantValue,
  SKETCH_VARIANT_PROPERTIES,
  sketchComponentAction,
  sketchComponentActionLabel,
  sketchVariantNames,
} from './sketch-variants'

const editors: Editor[] = []
function trackEditor(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function assertWasmValid(doc: DesignDocument) {
  validateDocument(doc)
  validate_document_json(JSON.stringify(doc))
}

function protoState(current: string, instanceStates: Record<string, string>): PrototypeState {
  return { current, history: [], overlays: [], values: {}, transitionMs: 0, instanceStates }
}

beforeEach(() => {
  localStorage.clear()
  resetSketchLibraryRegistry()
  clearPrototypeModeHandoff()
  interfacePreference.reset()
})

afterEach(() => {
  for (const ed of editors.splice(0)) ed.dispose()
  clearPrototypeModeHandoff()
  resetSketchLibraryRegistry()
  localStorage.clear()
  interfacePreference.reset()
  vi.restoreAllMocks()
})

describe('#8010 — sketch-variants busy guards, from===to validation, locale prefix & empty variant names', () => {
  function variantScene(withCatalog = true) {
    const doc = blank('Variants 8010')
    doc.schemaVersion = 40
    const set = node('section', 0, 0, 240, 120)
    set.componentSet = true
    set.name = 'ButtonSet'
    const v1 = node('frame', 0, 0, 80, 40)
    v1.name = 'Day'
    v1.component = { variants: { Tone: 'Day' }, properties: {} }
    const v2 = node('frame', 100, 0, 80, 40)
    v2.name = 'Night'
    v2.component = { variants: { Tone: 'Night' }, properties: {} }
    set.children = [v1.id, v2.id]
    doc.nodes = { [set.id]: set, [v1.id]: v1, [v2.id]: v2 }
    doc.pages[0].children = [set.id]
    if (withCatalog) {
      setSketchNodeBinding(
        doc,
        set,
        SKETCH_VARIANT_PROPERTIES,
        JSON.stringify([{ name: 'Tone', values: [{ name: 'Day' }, { name: 'Night' }] }]),
      )
    }
    return { doc, set, v1, v2 }
  }

  test('blocks renameSketchVariantValue, setSketchVariantValue, and renameSketchVariantAxis when editor.state.busy is truthy', () => {
    const { doc, set, v1 } = variantScene()
    const editor = trackEditor(doc)
    const before = editor.state.doc
    editor.set({ busy: 'saving' as unknown as boolean })

    expect(renameSketchVariantValue(editor, set.id, 'Tone', 'Day', 'Dawn')).toBe(false)
    expect(setSketchVariantValue(editor, v1.id, 'Tone', 'Morning')).toBe(false)
    expect(renameSketchVariantAxis(editor, set.id, 'Tone', 'Mood')).toBe(false)
    expect(editor.state.doc).toBe(before)

    // Negative control: clearing busy allows normal commits.
    editor.set({ busy: false })
    expect(renameSketchVariantValue(editor, set.id, 'Tone', 'Day', 'Dawn')).toBe(true)
    expect(editor.state.doc.nodes[v1.id].component?.variants.Tone).toBe('Dawn')
  })

  test('renameSketchVariantValue validates existence and member locks even when from === to', () => {
    // 1. Missing value in catalog/members must fail closed when from === to.
    const { doc: doc1, set: set1 } = variantScene(true)
    const ed1 = trackEditor(doc1)
    expect(renameSketchVariantValue(ed1, set1.id, 'Tone', 'NonExistent', 'NonExistent')).toBe(false)
    expect(renameSketchVariantValue(ed1, set1.id, 'Tone', '', '')).toBe(false)
    // Negative control: existing unlocked value returns true without mutating history.
    expect(renameSketchVariantValue(ed1, set1.id, 'Tone', 'Day', 'Day')).toBe(true)
    expect(ed1.canUndo).toBe(false)

    // 2. Non-catalog (Figma) set also rejects missing from === to.
    const { doc: docNoCat, set: setNoCat } = variantScene(false)
    const edNoCat = trackEditor(docNoCat)
    expect(renameSketchVariantValue(edNoCat, setNoCat.id, 'Tone', 'NonExistent', 'NonExistent')).toBe(false)
    expect(renameSketchVariantValue(edNoCat, setNoCat.id, 'Tone', 'Day', 'Day')).toBe(true)

    // 3. Locked member rejects from === to even when the value exists.
    const { doc: docLocked, set: setLocked, v2 } = variantScene(true)
    v2.locked = true
    const edLocked = trackEditor(docLocked)
    expect(renameSketchVariantValue(edLocked, setLocked.id, 'Tone', 'Day', 'Day')).toBe(false)
  })

  test('sketchComponentActionLabel recognizes en-US/en-GB and sketchVariantNames never returns empty name', () => {
    const doc = blank('Labels')
    const box = node('rectangle', 0, 0, 40, 40)
    doc.nodes[box.id] = box
    doc.pages[0].children = [box.id]
    const action = sketchComponentAction(doc, [box.id], new Map())

    expect(sketchComponentActionLabel(action, 'en')).toBe('Create Component')
    expect(sketchComponentActionLabel(action, 'en-US')).toBe('Create Component')
    expect(sketchComponentActionLabel(action, 'en-GB')).toBe('Create Component')
    expect(sketchComponentActionLabel(action, 'zh-CN')).toBe('创建组件')

    expect(sketchVariantNames(['', ''], true).name).toBe('Component')
    expect(sketchVariantNames(['', ''], false).name).toBe('组件')
    expect(sketchVariantNames(['   ', ' / '], true).name).toBe('Component')
    expect(sketchVariantNames(['Button/Primary', 'Button/Secondary'], true).name).toBe('Button')
  })
})

describe('#8010 — layer-tree cycle guards in visibleLayerBranch, layerTreeRows, and buildSearchIndex', () => {
  test('terminates cleanly without RangeError on cyclic children in all three traversals', () => {
    const doc = blank('Cyclic Tree')
    const a = node('frame', 0, 0, 100, 100)
    a.id = 'cycle-a'
    a.name = 'Alpha'
    const b = node('frame', 0, 0, 80, 80)
    b.id = 'cycle-b'
    b.name = 'Beta'
    a.children = [b.id]
    b.children = [a.id]
    doc.nodes = { [a.id]: a, [b.id]: b }
    doc.pages[0].children = [a.id]
    const pageId = doc.pages[0].id

    expect(visibleLayerBranch(doc, a.id)).toEqual([a.id, b.id])
    expect(layerTreeRows(doc, pageId, new Set(), '').map(row => row.id)).toEqual([a.id, b.id])
    expect(layerTreeRows(doc, pageId, new Set(), 'beta').map(row => row.id)).toEqual([a.id, b.id])
    const index = createLayerTreeSearchIndex(doc, pageId, false)
    expect(index.entries.map(entry => entry.id)).toEqual([a.id, b.id])
  })
})

describe('#8010 & #8017 — prototype-state-sync cross-frame sync, joint multi-axis resolution, nested remap, overrides scan & handoff', () => {
  function sparseButtonFixture() {
    const doc = blank('Sparse Variants')
    doc.schemaVersion = 42
    const system = emptySystem()
    system.collections.ui = { name: 'UI', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes.ui = 'Default'
    system.variables.vState = { name: 'State', collection: 'ui', kind: 'string', values: { Default: 'Hover' } }
    system.variables.vSize = { name: 'Size', collection: 'ui', kind: 'string', values: { Default: 'Small' } }
    doc.designSystem = system

    const set = node('section', 0, -200, 400, 120)
    set.componentSet = true
    set.name = 'ButtonSet'

    const makeVariant = (stateVal: string, sizeVal: string, width: number, height: number, extraChildKey?: string) => {
      const comp = node('frame', 0, 0, width, height)
      comp.name = `${stateVal}/${sizeVal}`
      comp.component = { variants: { State: stateVal, Size: sizeVal }, properties: {} }
      const label = node('text', 8, 8, 60, 20)
      label.name = 'Label'
      label.text = stateVal
      label.componentKey = 'labelKey'
      comp.children = [label.id]
      doc.nodes[label.id] = label
      if (extraChildKey) {
        const extra = node('text', 8, 30, 60, 16)
        extra.name = 'OnlyInDefault'
        extra.text = 'Init'
        extra.componentKey = extraChildKey
        comp.children.push(extra.id)
        doc.nodes[extra.id] = extra
      }
      doc.nodes[comp.id] = comp
      return comp
    }

    const vDefSmall = makeVariant('Default', 'Small', 100, 36, 'staleKey')
    const vDefLarge = makeVariant('Default', 'Large', 160, 48)
    const vHovLarge = makeVariant('Hover', 'Large', 160, 48)
    set.children = [vDefSmall.id, vDefLarge.id, vHovLarge.id]
    doc.nodes[set.id] = set
    doc.pages[0].children.push(set.id)

    return { doc, system, set, vDefSmall, vDefLarge, vHovLarge }
  }

  test('#8017-1: resolveVariantTargetForInstance is independent of binding key order on sparse sets and #8010/#8017 guard invalid $root dimensions', () => {
    const { doc, system, vDefSmall, vHovLarge } = sparseButtonFixture()

    const instA = node('frame', 0, 0, 100, 36)
    instA.instance = { componentId: vDefSmall.id, overrides: {}, propertyValues: {} }
    instA.bindings = { 'componentVariants.State': 'vState', 'componentVariants.Size': 'vSize' }

    const instB = node('frame', 0, 80, 100, 36)
    instB.instance = { componentId: vDefSmall.id, overrides: {}, propertyValues: {} }
    instB.bindings = { 'componentVariants.Size': 'vSize', 'componentVariants.State': 'vState' }

    doc.nodes[instA.id] = instA
    doc.nodes[instB.id] = instB
    doc.pages[0].children.push(instA.id, instB.id)

    const sparseOut = applyRuntimeVariantVariableBindings(doc, doc.nodes, system, undefined, remapInstance)
    expect(sparseOut[instA.id].instance?.componentId).toBe(sparseOut[instB.id].instance?.componentId)

    // When both bound axes match (Hover, Large), both binding orders switch identically to vHovLarge.
    system.variables.vSize.values.Default = 'Large'
    // Also attach invalid $root.width/height overrides to verify NaN/0 guard (#8010 & #8017).
    instA.instance.overrides.$root = { width: 'not-a-number', height: null }
    instB.instance.overrides.$root = { width: 220, height: 52 }
    const fullOut = applyRuntimeVariantVariableBindings(doc, doc.nodes, system, undefined, remapInstance)
    expect(fullOut[instA.id].instance?.componentId).toBe(vHovLarge.id)
    expect(fullOut[instB.id].instance?.componentId).toBe(vHovLarge.id)
    expect(fullOut[instA.id].width).toBe(vHovLarge.width)
    expect(fullOut[instA.id].height).toBe(vHovLarge.height)
    expect(Number.isFinite(fullOut[instA.id].width)).toBe(true)
    expect(fullOut[instA.id].height).toBeGreaterThan(0)
    // Negative control: valid finite positive $root width/height are respected.
    expect(fullOut[instB.id].width).toBe(220)
    expect(fullOut[instB.id].height).toBe(52)
  })

  test('#8017-2: nested instance variant switches invoke remapInstance and strip stale old-variant overrides', () => {
    const { doc, system, vDefSmall, vHovLarge } = sparseButtonFixture()
    system.variables.vState.values.Default = 'Hover'
    system.variables.vSize.values.Default = 'Large'

    const outerMaster = node('frame', 0, -400, 240, 120)
    outerMaster.component = { variants: {}, properties: {} }
    const nestedTemplate = node('frame', 10, 10, 100, 36)
    nestedTemplate.componentKey = 'btnSlot'
    nestedTemplate.instance = { componentId: vDefSmall.id, overrides: {}, propertyValues: {} }
    outerMaster.children = [nestedTemplate.id]

    const outerInst = node('frame', 0, 0, 240, 120)
    outerInst.instance = {
      componentId: outerMaster.id,
      overrides: {
        btnSlot: { bindings: { 'componentVariants.State': 'vState', 'componentVariants.Size': 'vSize' } },
        'btnSlot/staleKey': { text: 'Old' },
        'btnSlot/labelKey': { text: 'KeepMe' },
      },
      propertyValues: {},
    }
    const nestedInst = node('frame', 10, 10, 100, 36)
    nestedInst.instanceOrigin = { owner: outerInst.id, key: 'btnSlot', source: nestedTemplate.id }
    nestedInst.instance = {
      componentId: vDefSmall.id,
      overrides: { staleKey: { text: 'Old' }, labelKey: { text: 'KeepMe' } },
      propertyValues: {},
    }
    outerInst.children = [nestedInst.id]

    for (const n of [outerMaster, nestedTemplate, outerInst, nestedInst]) doc.nodes[n.id] = n
    doc.pages[0].children.push(outerMaster.id, outerInst.id)

    const remapSpy = vi.fn((workingDoc: DesignDocument, spec, targetId: string) =>
      remapInstance(workingDoc, spec, targetId),
    )
    const result = applyRuntimeVariantVariableBindings(doc, doc.nodes, system, undefined, remapSpy)

    expect(remapSpy).toHaveBeenCalledTimes(1)
    expect(result[nestedInst.id].instance?.componentId).toBe(vHovLarge.id)
    expect(result[nestedInst.id].instance?.overrides.staleKey).toBeUndefined()
    expect(result[nestedInst.id].instance?.overrides.labelKey).toEqual({ text: 'KeepMe' })
    expect(result[outerInst.id].instance?.overrides['btnSlot/staleKey']).toBeUndefined()
    expect(result[outerInst.id].instance?.overrides['btnSlot/labelKey']).toEqual({ text: 'KeepMe' })
    expect(result[outerInst.id].instance?.overrides.btnSlot?.swapComponent).toBe(vHovLarge.id)
  })

  test('#8017-3: hasAnyVariantAxisBinding detects unmaterialized nested instance override bindings', () => {
    const { doc, vDefSmall } = sparseButtonFixture()
    const outerMaster = node('frame', 0, -400, 200, 100)
    outerMaster.component = { variants: {}, properties: {} }
    const outerInst = node('frame', 0, 0, 200, 100)
    outerInst.instance = {
      componentId: outerMaster.id,
      overrides: { btnSlot: { bindings: { width: 'vSize' } } },
      propertyValues: {},
    }
    doc.nodes[outerMaster.id] = outerMaster
    doc.nodes[outerInst.id] = outerInst
    doc.pages[0].children.push(outerMaster.id, outerInst.id)

    // Negative control: non-variant override bindings return false.
    expect(hasAnyVariantAxisBinding(doc)).toBe(false)

    // Unmaterialized nested variant axis binding returns true.
    outerInst.instance.overrides.btnSlot = {
      bindings: { 'componentVariants.State': 'vState' },
      swapComponent: vDefSmall.id,
    }
    expect(hasAnyVariantAxisBinding(doc)).toBe(true)
  })

  test('#8010 & #8017-4: propagateCrossFrameInstanceStates uses destination parentMap, clears reset targets, and prefers runtime instanceStates over stale departing doc', () => {
    const { doc, set, vDefSmall, vHovLarge } = sparseButtonFixture()

    const screenA = node('frame', 0, 0, 320, 320)
    screenA.name = 'ScreenA'
    const a1 = node('frame', 10, 10, 100, 36)
    a1.name = 'PrimaryBtn'
    a1.instance = { componentId: vDefSmall.id, overrides: {}, propertyValues: {} }
    const a2 = node('frame', 10, 60, 100, 36)
    a2.name = 'SecondaryBtn'
    a2.instance = { componentId: vDefSmall.id, overrides: {}, propertyValues: {} }
    screenA.children = [a1.id, a2.id]

    const screenB = node('frame', 400, 0, 320, 320)
    screenB.name = 'ScreenB'
    const b1 = node('frame', 10, 10, 100, 36)
    b1.name = 'PrimaryBtn'
    b1.instance = { componentId: vDefSmall.id, overrides: {}, propertyValues: {} }
    const b2 = node('frame', 10, 60, 100, 36)
    b2.name = 'SecondaryBtn'
    b2.instance = { componentId: vDefSmall.id, overrides: {}, propertyValues: {} }
    screenB.children = [b1.id, b2.id]

    for (const n of [screenA, a1, a2, screenB, b1, b2]) doc.nodes[n.id] = n
    doc.pages[0].children.push(screenA.id, screenB.id)
    assertWasmValid(doc)

    // Case 1 (#8017-4): b1 had stale state vHovLarge while a1 is reset (absent from instanceStates);
    // a2 has runtime state vHovLarge even though liveDepartingDoc still holds vDefSmall.
    const runtime = protoState(screenA.id, { [b1.id]: vHovLarge.id, [a2.id]: vHovLarge.id })
    propagateCrossFrameInstanceStates(doc, doc, runtime, screenA.id, screenB.id)
    expect(runtime.instanceStates?.[b1.id]).toBeUndefined()
    expect(runtime.instanceStates?.[b2.id]).toBe(vHovLarge.id)

    // Case 2 (#8017-4): all departing instances reset still clears stale destination state.
    const allReset = protoState(screenA.id, { [b1.id]: vHovLarge.id })
    propagateCrossFrameInstanceStates(doc, doc, allReset, screenA.id, screenB.id)
    expect(allReset.instanceStates?.[b1.id]).toBeUndefined()

    // Case 3 (#8010): destination frame references a variant only present in destination doc's componentSet.
    const departingDoc = structuredClone(doc)
    const newVariant = node('frame', 240, 0, 100, 36)
    newVariant.name = 'Active/Small'
    newVariant.component = { variants: { State: 'Active', Size: 'Small' }, properties: {} }
    const destDoc = structuredClone(doc)
    destDoc.nodes[newVariant.id] = newVariant
    destDoc.nodes[set.id].children = [...destDoc.nodes[set.id].children, newVariant.id]
    destDoc.nodes[b2.id].instance = { componentId: newVariant.id, overrides: {}, propertyValues: {} }

    const crossDocState = protoState(screenA.id, { [a2.id]: vHovLarge.id })
    propagateCrossFrameInstanceStates(destDoc, departingDoc, crossDocState, screenA.id, screenB.id)
    expect(crossDocState.instanceStates?.[b2.id]).toBe(vHovLarge.id)
  })

  test('#8010 & #8017-5: templateSubtreeNode resists cycles and matches both componentKey and node id; cross-doc/clock-rollback handoff clears pendingHandoff', () => {
    const doc = blank('Subtree & Handoff')
    const master = node('frame', 0, 0, 200, 120)
    master.component = { variants: {}, properties: {} }
    const nested = node('frame', 10, 10, 80, 40)
    nested.componentKey = 'btnSlot'
    master.children = [nested.id]
    doc.nodes[master.id] = master
    doc.nodes[nested.id] = nested
    doc.pages[0].children = [master.id]

    expect(templateSubtreeNode(doc, master.id, 'btnSlot')?.id).toBe(nested.id)
    expect(templateSubtreeNode(doc, master.id, nested.id)?.id).toBe(nested.id)

    // Cycle safety (#8010): cyclic children never overflow the call stack.
    const cycA = node('frame', 0, 0, 40, 40)
    const cycB = node('frame', 0, 0, 40, 40)
    cycA.children = [cycB.id]
    cycB.children = [cycA.id]
    doc.nodes[cycA.id] = cycA
    doc.nodes[cycB.id] = cycB
    expect(templateSubtreeNode(doc, cycA.id, 'missing-key')).toBeUndefined()

    // Cross-document mismatch clears pendingHandoff (#8017-5).
    const payload = {
      docId: 'doc-A',
      pageId: 'page-1',
      state: protoState('f1', {}),
      nestedOffsets: {},
      nestedHistory: {},
      scrollDesign: { left: 0, top: 0 },
      scrollHistory: [],
      stageBackdrop: 'default' as const,
      customStageColor: null,
      deviceOverride: null,
      figmaShortcutsEnabled: true,
    }
    savePrototypeModeHandoff(payload)
    expect(consumePrototypeModeHandoff('doc-B', 'page-1')).toBeNull()
    expect(consumePrototypeModeHandoff('doc-A', 'page-1')).toBeNull()

    // Clock rollback (Date.now() < savedAt) also clears pendingHandoff.
    const nowSpy = vi.spyOn(Date, 'now')
    nowSpy.mockReturnValue(100_000)
    savePrototypeModeHandoff(payload)
    nowSpy.mockReturnValue(99_000)
    expect(consumePrototypeModeHandoff('doc-A', 'page-1')).toBeNull()
    nowSpy.mockReturnValue(100_500)
    expect(consumePrototypeModeHandoff('doc-A', 'page-1')).toBeNull()
  })
})

describe('#8011 & #8019 — sketch-library-registry, image-import, and selection-properties', () => {
  async function makeLibPackage(id: string, name: string, version: number): Promise<LibraryPackage> {
    const src = blank(name)
    src.id = id
    src.schemaVersion = 38
    const comp = node('frame', 0, 0, 120, 44)
    comp.name = `${name}/Button`
    comp.component = { variants: {}, properties: {} }
    src.nodes[comp.id] = comp
    src.pages[0].children = [comp.id]
    const pkg = await publishLibrary(src, version)
    return { ...pkg, id, version, document: { ...pkg.document, id } }
  }

  test('#8011 & #8019-1..3: downgrade keeps workingId, invalid registrations fail closed, UUID sourceToken enforced, remove cleans retainedPackages without touching colon siblings', async () => {
    const uuid = '11111111-1111-4111-8111-111111111111'
    const pkgV3 = await makeLibPackage(uuid, 'Alpha', 3)

    // #8019-2: Invalid registration parameters fail closed before mutating memory or storage.
    expect(() => registerSketchLibrary({ id: '', name: 'Broken', version: 1, digest: 'd1' })).toThrow()
    expect(() => registerSketchLibrary({ id: '   ', name: 'Broken', version: 1, digest: 'd1' })).toThrow()
    expect(() => registerSketchLibrary({ id: uuid, name: 'Broken', version: 0, digest: 'd1' })).toThrow()
    expect(() => registerSketchLibrary({ id: uuid, name: 'Broken', version: 1.5, digest: 'd1' })).toThrow()
    expect(() => registerSketchLibrary({ id: uuid, name: 'Broken', version: 1, digest: '' })).toThrow()
    expect(() =>
      registerSketchLibrary({ id: uuid, name: 'Mismatch', version: 2, digest: pkgV3.digest, package: pkgV3 }),
    ).toThrow()
    expect(sketchLibraryRecord(uuid)).toBeUndefined()

    // #8011 & #8019-1: Downgrade preserves higher version, digest, and workingId; bogus 36-hyphen sourceToken is rejected.
    registerSketchLibrary({
      id: uuid,
      name: 'Alpha',
      version: 3,
      digest: pkgV3.digest,
      workingId: 'doc-v3',
      sourceToken: '------------------------------------',
      package: pkgV3,
    })
    expect(sketchLibraryRecord(uuid)?.sourceToken).toBeUndefined()
    const kept = registerSketchLibrary({
      id: uuid,
      name: 'Alpha',
      version: 1,
      digest: 'dig-v1',
      workingId: 'doc-v1',
    })
    expect(kept).toMatchObject({ version: 3, digest: pkgV3.digest, workingId: 'doc-v3' })
    expect(sketchLibraryRecord(uuid)?.workingId).toBe('doc-v3')

    // Storage reload also drops invalid 36-hyphen sourceToken while preserving valid UUID.
    const validToken = '22222222-2222-4222-8222-222222222222'
    localStorage.setItem(
      SKETCH_LIBRARY_REGISTRY_KEY,
      JSON.stringify({
        version: 1,
        libraries: [
          { id: 'tok-bad', name: 'Bad', version: 1, digest: 'd1', enabled: true, sourceToken: '------------------------------------', updatedAt: 1 },
          { id: 'tok-ok', name: 'Ok', version: 1, digest: 'd2', enabled: true, sourceToken: validToken, updatedAt: 1 },
        ],
      }),
    )
    reloadSketchLibraryRegistryFromStorage()
    expect(sketchLibraryRecord('tok-bad')?.sourceToken).toBeUndefined()
    expect(sketchLibraryRecord('tok-ok')?.sourceToken).toBe(validToken)

    // #8011 & #8019-3: removeSketchLibrary purges retainedPackages and never deletes colon-prefixed sibling 'org:sub'.
    resetSketchLibraryRegistry()
    const pkgOrg = await makeLibPackage(uuid, 'OrgKit', 1)
    registerSketchLibrary({ id: uuid, name: 'OrgKit', version: 1, digest: pkgOrg.digest, package: pkgOrg })
    expect(sketchLibraryPackage(uuid, pkgOrg.digest)).toBeDefined()
    removeSketchLibrary(uuid)
    expect(sketchLibraryPackage(uuid, pkgOrg.digest)).toBeUndefined()

    const orgFile = new File(['org'], 'org.sketch', { lastModified: 10 })
    const subFile = new File(['sub'], 'sub.sketch', { lastModified: 20 })
    registerSketchLibrary({ id: 'org', name: 'Org', version: 1, digest: 'dig-org', file: orgFile })
    registerSketchLibrary({ id: 'org:sub', name: 'Org Sub', version: 1, digest: 'dig-sub', file: subFile })
    expect(sketchLibrarySourceFile('org:sub', 'dig-sub')?.file).toBe(subFile)

    removeSketchLibrary('org')
    expect(sketchLibrarySourceFile('org', 'dig-org')).toBeUndefined()
    expect(sketchLibrarySourceFile('org:sub', 'dig-sub')?.file).toBe(subFile)
  })

  test('#8019-4..5: updates skip disabled/downgrades, builtins can be disabled, applyRegisteredSketchLibraries is case-insensitive, respects readOnly & localizes undo title', async () => {
    // 1. Disabled library and higher installed version are excluded from sketchLibraryUpdates.
    registerSketchLibrary({ id: 'org:sub', name: 'Sub', version: 3, digest: 'dig-v3', enabled: true })
    expect(sketchLibraryUpdates({ 'org:sub': { version: 2, digest: 'dig-v2' } }).map(r => r.id)).toEqual(['org:sub'])
    expect(sketchLibraryUpdates({ 'org:sub': { version: 3, digest: 'dig-old' } }).map(r => r.id)).toEqual(['org:sub'])
    expect(sketchLibraryUpdates({ 'org:sub': { version: 5, digest: 'dig-v5' } })).toEqual([])

    expect(setSketchLibraryEnabled('org:sub', false)).toBe(true)
    expect(sketchLibraryUpdates({ 'org:sub': { version: 0, digest: 'older' } })).toEqual([])

    // 2. Built-in Sketch libraries can be disabled, survive storage reload, and retain builtin package access.
    const builtinId = BUILTIN_SKETCH_LIBRARIES[0].id
    expect(isSketchLibraryEnabled(builtinId)).toBe(true)
    expect(setSketchLibraryEnabled(builtinId, false)).toBe(true)
    expect(isSketchLibraryEnabled(builtinId)).toBe(false)
    reloadSketchLibraryRegistryFromStorage()
    expect(isSketchLibraryEnabled(builtinId)).toBe(false)
    expect(sketchLibraryPackage(builtinId)?.id).toBe(builtinId)
    expect(setSketchLibraryEnabled(builtinId, true)).toBe(true)
    expect(isSketchLibraryEnabled(builtinId)).toBe(true)

    // 3. applyRegisteredSketchLibraries matches installed library UUIDs case-insensitively, respects readOnly, and localizes undo title.
    resetSketchLibraryRegistry()
    const upperId = 'AAAAAAAA-1111-4111-8111-111111111111'
    const lowerId = upperId.toLowerCase()
    const upperPkg = await makeLibPackage(upperId, 'Alpha UI Kit', 3)
    const lowerPkg: LibraryPackage = {
      ...upperPkg,
      id: lowerId,
      document: { ...upperPkg.document, id: lowerId },
    }
    registerSketchLibrary({ id: lowerId, name: 'Alpha UI Kit', version: 3, digest: lowerPkg.digest, package: lowerPkg, enabled: true })

    const existingDoc = blank('Consumer Upper')
    existingDoc.schemaVersion = 38
    installLibrary(existingDoc, upperPkg)
    const edExisting = trackEditor(existingDoc)
    interfacePreference.set({ locale: 'en' })
    expect(applyRegisteredSketchLibraries(edExisting)).toBe(0)
    expect(Object.keys(edExisting.authoredDocument.designSystem?.libraries ?? {})).toEqual([upperId])

    // Read-only editor returns 0 without mutating.
    const roEditor = trackEditor(blank('ReadOnly'))
    roEditor.setMutationRestriction('read-only')
    expect(applyRegisteredSketchLibraries(roEditor)).toBe(0)
    expect(roEditor.authoredDocument.designSystem?.libraries).toBeUndefined()

    // Localized undo label in English vs Chinese.
    const enEditor = trackEditor(blank('Fresh EN'))
    interfacePreference.set({ locale: 'en' })
    expect(applyRegisteredSketchLibraries(enEditor)).toBe(1)
    expect(enEditor.undoLabel).toBe('Sync Library')

    const zhEditor = trackEditor(blank('Fresh ZH'))
    interfacePreference.set({ locale: 'zh-CN' })
    expect(applyRegisteredSketchLibraries(zhEditor)).toBe(1)
    expect(zhEditor.undoLabel).toBe('同步组件库')
  })

  test('#8011: hasKnownStillRasterMagic accepts folded RFC-2045 Base64 WebP and createTiffRowCascade rejects NaN/negative without poisoning state', () => {
    const foldedWebp = 'data:image/webp;base64,\n          UklGRgAAAABXRUJQ'
    const foldedPng = 'data:image/png;base64,\r\n   \t   iVBORw0KGgoAAAANSUhEUg=='
    expect(hasKnownStillRasterMagic(foldedWebp)).toBe(true)
    expect(hasKnownStillRasterMagic(foldedPng)).toBe(true)
    expect(hasKnownStillRasterMagic('data:image/webp;base64,\n   bm90LWEtd2VicA==')).toBe(false)

    const cascade = createTiffRowCascade()
    expect(cascade({ x: 100, y: 200 }, 80)).toEqual({ x: 100, y: 200 })
    expect(() => cascade({ x: 100, y: 200 }, Number.NaN)).toThrow()
    expect(() => cascade({ x: 100, y: 200 }, -10)).toThrow()
    expect(() => cascade({ x: 100, y: 200 }, Number.POSITIVE_INFINITY)).toThrow()
    expect(() => cascade({ x: Number.NaN, y: 200 }, 40)).toThrow()
    // Internal bottom (200 + 40 = 240) was never poisoned: next row lands at 240 + 24 + 50 = 314.
    expect(cascade({ x: 100, y: 200 }, 100)).toEqual({ x: 100, y: 314 })
  })

  test('#8011: setNodePosition validates finite delta/transform and resizeNodeDimension returns explicit boolean status', () => {
    const doc = blank('Selection Geometry')
    const rect = node('rectangle', 10, 20, 100, 60)
    const emptyGroup = node('group', 0, 0, 0, 0)
    const zeroLine = node('line', 0, 0, 100, 1)
    zeroLine.network = {
      vertices: [{ id: 'v0', x: 0, y: 0 }, { id: 'v1', x: 100, y: 0 }],
      edges: [{ id: 'e0', from: 'v0', to: 'v1' }],
      fillRule: 'evenodd',
    }
    doc.nodes = { [rect.id]: rect, [emptyGroup.id]: emptyGroup, [zeroLine.id]: zeroLine }
    doc.pages[0].children = [rect.id, emptyGroup.id, zeroLine.id]

    // Non-finite transform translation throws without mutating.
    const corrupt = structuredClone(rect)
    corrupt.transform = [1, 0, 0, 1, Number.NaN, 20]
    doc.nodes[corrupt.id] = corrupt
    expect(() => setNodePosition(corrupt, 'x', 50, doc)).toThrow()
    expect(Number.isNaN(corrupt.transform[4])).toBe(true)

    // Overflowing delta throws without mutating valid transform.
    doc.nodes[rect.id] = rect
    expect(() => setNodePosition(rect, 'x', 1e308, doc, { parentX: 1e-308, parentY: 1, width: 1, height: 1, x: 1, y: 1, style: 1 })).toThrow()
    expect(rect.transform[4]).toBe(10)

    // resizeNodeDimension returns false for zero-extent group and vector network, and true for normal shapes.
    expect(selectionMetric(emptyGroup, 'width', doc)).toBe(0)
    expect(resizeNodeDimension(emptyGroup, 'width', 120, doc)).toBe(false)
    expect(resizeNodeDimension(zeroLine, 'height', 40, doc)).toBe(false)
    expect(resizeNodeDimension(rect, 'width', 180, doc)).toBe(true)
    expect(rect.width).toBe(180)
  })
})

describe('#8018 — sketch-container-commands graphic stripping, unique numbered names, hidden tints & sizing.min/max unbinding', () => {
  test('#8018-1: converting Artboard to Sketch Graphic strips artboard metadata and prototype start/flow/navigation references', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Artboard to Graphic')
    doc.schemaVersion = 44
    const artboard = node('frame', 0, 0, 320, 480)
    artboard.name = 'Artboard'
    artboard.devStatus = 'ready'
    artboard.guides = [{ id: 'g1', axis: 'x', position: 24 }]
    artboard.sketchTemplate = true
    artboard.layoutGrids = [{ axis: 'column', count: 4, gutter: 12, margin: 16, alignment: 'stretch', color: '#ff0000', opacity: 0.1, visible: true }]
    artboard.prototypeOverflow = 'vertical'
    artboard.spatial = { perspective: { distance: 800, visible: true }, preserve3d: true }
    artboard.codeLayer = { language: 'javascript', source: 'export function render() {}', entry: 'render' }
    setSketchNodeBinding(doc, artboard, 'sketchOverlay', 'true')
    setSketchNodeBinding(doc, artboard, 'sketchFlowOverlay', '{}')

    const trigger = node('rectangle', 400, 20, 100, 40)
    const home = node('frame', 380, 0, 320, 480)
    home.children = [trigger.id]
    doc.nodes = { [artboard.id]: artboard, [home.id]: home, [trigger.id]: trigger }
    doc.pages[0].children = [artboard.id, home.id]
    doc.prototype = {
      startNode: artboard.id,
      flows: [{ id: 'flow-1', name: 'Main Flow', startNode: artboard.id }],
      interactions: {
        [trigger.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: artboard.id, transitionStyle: 'none' }] }],
      },
    }
    assertWasmValid(doc)

    const editor = trackEditor(doc)
    editor.select([artboard.id])
    changeSketchContainerType(editor, 'graphic')

    const after = editor.state.doc
    const graphic = after.nodes[artboard.id]
    expect(graphic.kind).toBe('frame')
    expect(graphic.graphic).toBe(true)
    expect(graphic.name).toBe('Graphic')
    expect(graphic.codeLayer).toBeUndefined()
    expect(graphic.devStatus).toBeUndefined()
    expect(graphic.guides).toBeUndefined()
    expect(graphic.sketchTemplate).toBeUndefined()
    expect(graphic.layoutGrid).toBeUndefined()
    expect(graphic.layoutGrids).toBeUndefined()
    expect(graphic.prototypeOverflow).toBeUndefined()
    expect(graphic.spatial).toBeUndefined()
    expect(readSketchNodeBinding(after, graphic, 'sketchOverlay')).toBeUndefined()
    expect(readSketchNodeBinding(after, graphic, 'sketchFlowOverlay')).toBeUndefined()
    expect(after.prototype?.startNode).toBeUndefined()
    expect(after.prototype?.flows).toBeUndefined()
    expect(after.prototype?.interactions[trigger.id]).toBeUndefined()
    assertWasmValid(after)
  })

  test('#8018-2: convertPageGroupsToFrames and changeSketchContainerType assign unique names and recognize numbered default names', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Unique Names')
    const makeGroup = (name: string, x: number) => {
      const g = node('group', x, 0, 80, 60)
      g.name = name
      const c = node('rectangle', 0, 0, 40, 40)
      g.children = [c.id]
      doc.nodes[g.id] = g
      doc.nodes[c.id] = c
      return g
    }
    const g1 = makeGroup('Group', 0)
    const g2 = makeGroup('Group', 120)
    const g3 = makeGroup('Group 2', 240)
    const custom = makeGroup('Hero Card', 360)
    doc.pages[0].children = [g1.id, g2.id, g3.id, custom.id]

    const editor = trackEditor(doc)
    expect(convertPageGroupsToFrames(editor)).toBe(true)
    expect(editor.state.doc.nodes[g1.id].name).toBe('Frame')
    expect(editor.state.doc.nodes[g2.id].name).toBe('Frame 2')
    expect(editor.state.doc.nodes[g3.id].name).toBe('Frame 3')
    expect(editor.state.doc.nodes[custom.id].name).toBe('Hero Card')

    // changeSketchContainerType also recognizes numbered default 'Artboard 2' and avoids collisions.
    const doc2 = blank('Artboard Numbered')
    doc2.schemaVersion = 23
    const existingGraphic = node('frame', 0, 0, 60, 60)
    existingGraphic.name = 'Graphic'
    existingGraphic.graphic = true
    const art2 = node('frame', 100, 0, 120, 80)
    art2.name = 'Artboard 2'
    doc2.nodes = { [existingGraphic.id]: existingGraphic, [art2.id]: art2 }
    doc2.pages[0].children = [existingGraphic.id, art2.id]
    const ed2 = trackEditor(doc2)
    ed2.select([art2.id])
    changeSketchContainerType(ed2, 'graphic')
    expect(ed2.state.doc.nodes[art2.id].name).toBe('Graphic 2')
  })

  test('#8018-3: hidden or zero-opacity Group Tints are blocked/skipped instead of turning into Frame background fills', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Hidden Tint')
    const child = node('rectangle', 0, 0, 40, 40)
    const hiddenTintGroup = node('group', 0, 0, 80, 60)
    hiddenTintGroup.name = 'HiddenTintGroup'
    hiddenTintGroup.fills = [{ ...paint('#ff0000'), visible: false }]
    hiddenTintGroup.children = [child.id]

    const zeroOpacityChild = node('rectangle', 0, 0, 40, 40)
    const zeroOpacityGroup = node('group', 120, 0, 80, 60)
    zeroOpacityGroup.name = 'ZeroOpacityTintGroup'
    zeroOpacityGroup.fills = [{ ...paint('#00ff00'), visible: true, opacity: 0 }]
    zeroOpacityGroup.children = [zeroOpacityChild.id]

    doc.nodes = {
      [child.id]: child,
      [hiddenTintGroup.id]: hiddenTintGroup,
      [zeroOpacityChild.id]: zeroOpacityChild,
      [zeroOpacityGroup.id]: zeroOpacityGroup,
    }
    doc.pages[0].children = [hiddenTintGroup.id, zeroOpacityGroup.id]

    const editor = trackEditor(doc)
    const notify = vi.spyOn(editor, 'notify')
    editor.select([hiddenTintGroup.id])
    changeSketchContainerType(editor, 'frame')
    expect(editor.state.doc.nodes[hiddenTintGroup.id].kind).toBe('group')
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('Remove the group tints'))

    expect(convertPageGroupsToFrames(editor)).toBe(false)
    expect(editor.state.doc.nodes[hiddenTintGroup.id].kind).toBe('group')
    expect(editor.state.doc.nodes[zeroOpacityGroup.id].kind).toBe('group')
  })

  test('#8018-4: recalculating group bounds unbinds sizing.minWidth/maxWidth/minHeight/maxHeight on affected axes', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const buildDoc = () => {
      const doc = blank('Sizing MinMax Unbind')
      doc.schemaVersion = 42
      const sys = emptySystem()
      sys.collections.c = { name: 'Tokens', modes: ['Default'], defaultMode: 'Default' }
      sys.activeModes.c = 'Default'
      sys.variables.minW = { name: 'minW', collection: 'c', kind: 'number', values: { Default: 300 } }
      sys.variables.maxW = { name: 'maxW', collection: 'c', kind: 'number', values: { Default: 400 } }
      sys.variables.minH = { name: 'minH', collection: 'c', kind: 'number', values: { Default: 50 } }
      sys.variables.op = { name: 'op', collection: 'c', kind: 'number', values: { Default: 0.85 } }
      doc.designSystem = sys

      const child = node('rectangle', 0, 0, 200, 80)
      const grp = node('group', 10, 10, 60, 80)
      grp.sizing = { ...defaultSizing(), minWidth: 300, maxWidth: 400, minHeight: 50 }
      grp.bindings = {
        'sizing.minWidth': 'minW',
        'sizing.maxWidth': 'maxW',
        'sizing.minHeight': 'minH',
        opacity: 'op',
      }
      grp.children = [child.id]
      doc.nodes = { [child.id]: child, [grp.id]: grp }
      doc.pages[0].children = [grp.id]
      return { doc, grp }
    }

    // 1. convertPageGroupsToFrames
    const a = buildDoc()
    const edA = trackEditor(a.doc)
    expect(convertPageGroupsToFrames(edA)).toBe(true)
    const frameA = edA.state.doc.nodes[a.grp.id]
    expect(frameA.kind).toBe('frame')
    expect(frameA.bindings?.['sizing.minWidth']).toBeUndefined()
    expect(frameA.bindings?.['sizing.maxWidth']).toBeUndefined()
    // Height did not change (80 === 80), so minHeight & opacity remain untouched.
    expect(frameA.bindings?.['sizing.minHeight']).toBe('minH')
    expect(frameA.bindings?.opacity).toBe('op')

    // 2. changeSketchContainerType
    const b = buildDoc()
    const edB = trackEditor(b.doc)
    edB.select([b.grp.id])
    changeSketchContainerType(edB, 'frame')
    const frameB = edB.state.doc.nodes[b.grp.id]
    expect(frameB.kind).toBe('frame')
    expect(frameB.bindings?.['sizing.minWidth']).toBeUndefined()
    expect(frameB.bindings?.['sizing.maxWidth']).toBeUndefined()
    expect(frameB.bindings?.['sizing.minHeight']).toBe('minH')
    expect(frameB.bindings?.opacity).toBe('op')
  })
})

describe('#8020 — interface-preference layout width isolation, reset semantics, rgba 1.0, NaN panelWidth & corrupt storage recovery', () => {
  function memoryStorage(initial?: Record<string, string>) {
    const map = new Map<string, string>(Object.entries(initial ?? {}))
    return {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => { map.set(key, value) },
    }
  }

  test('#8020-1: legacy single-width migration clamps Figma and Sketch independently to their own minimums', () => {
    expect(layersWidthsFrom({ uiMode: 'figma', leftWidth: 215 })).toEqual({
      figma: 215,
      sketch: SKETCH_LEFT_PANEL_MIN,
    })
    const store = memoryStorage({
      [INTERFACE_PREFERENCE_KEY]: JSON.stringify({ uiMode: 'figma', leftWidth: 215, rightWidth: 245 }),
    })
    const pref = createInterfacePreference(() => store)
    expect(pref.getSnapshot().leftWidths).toEqual({ figma: 215, sketch: SKETCH_LEFT_PANEL_MIN })
    expect(pref.getSnapshot().inspectorWidths).toEqual({ figma: 245, sketch: SKETCH_RIGHT_PANEL_MIN })
  })

  test('#8020-2: simultaneous uiMode + leftWidth/rightWidth set updates nextMode symmetrically without polluting previous mode', () => {
    const pref = createInterfacePreference(() => memoryStorage())
    expect(pref.getSnapshot().uiMode).toBe('figma')
    pref.set({ uiMode: 'sketch', leftWidth: 320, rightWidth: 340 })
    const snap = pref.getSnapshot()
    expect(snap.uiMode).toBe('sketch')
    expect(snap.leftWidth).toBe(320)
    expect(snap.rightWidth).toBe(340)
    expect(snap.leftWidths).toEqual({ figma: FIGMA_LAYERS_WIDTH, sketch: 320 })
    expect(snap.inspectorWidths).toEqual({ figma: FIGMA_INSPECTOR_WIDTH, sketch: 340 })
  })

  test('#8020-3: reset(preserve) honors preserve.rightWidth and reset() clears savedLocale unless preserve.locale is given', () => {
    const pref = createInterfacePreference(() => memoryStorage())
    pref.set({ locale: 'en', uiMode: 'sketch', rightWidth: 310 })
    expect(pref.hasSavedLocale()).toBe(true)

    pref.reset({ uiMode: 'sketch', rightWidth: 350 })
    expect(pref.getSnapshot().uiMode).toBe('sketch')
    expect(pref.getSnapshot().rightWidth).toBe(350)
    expect(pref.getSnapshot().inspectorWidths).toEqual({ figma: FIGMA_INSPECTOR_WIDTH, sketch: 350 })
    expect(pref.getSnapshot().leftWidth).toBe(SKETCH_LAYERS_WIDTH)
    expect(pref.hasSavedLocale()).toBe(false)

    pref.set({ locale: 'en' })
    expect(pref.hasSavedLocale()).toBe(true)
    pref.reset()
    expect(pref.getSnapshot().locale).toBe('zh-CN')
    expect(pref.hasSavedLocale()).toBe(false)

    pref.reset({ locale: 'en' })
    expect(pref.getSnapshot().locale).toBe('en')
    expect(pref.hasSavedLocale()).toBe(true)
  })

  test('#8020-4: validSketchGuideColor allows rgba 1.0, panelWidth guards NaN, and corrupted StorageEvent resets stale snapshot', () => {
    expect(validSketchGuideColor('rgba(255, 0, 0, 0.5)')).toBe(true)
    expect(validSketchGuideColor('rgba(255, 0, 0, 1.0)')).toBe(true)
    expect(validSketchGuideColor('rgba(255, 0, 0, 1.00)')).toBe(true)
    expect(validSketchGuideColor('rgba(255, 0, 0, 0.0)')).toBe(true)
    expect(validSketchGuideColor('rgba(255, 0, 0, 1.5)')).toBe(false)

    expect(panelWidth(Number.NaN, 'left', 'figma')).toBe(FIGMA_LAYERS_WIDTH)
    expect(panelWidth(Number.NaN, 'left', 'sketch')).toBe(SKETCH_LAYERS_WIDTH)
    expect(panelWidth(Number.POSITIVE_INFINITY, 'right', 'figma')).toBe(FIGMA_INSPECTOR_WIDTH)
    expect(panelWidth(Number.NEGATIVE_INFINITY, 'right', 'sketch')).toBe(SKETCH_INSPECTOR_WIDTH)

    const pref = createInterfacePreference(() => window.localStorage)
    const listener = vi.fn()
    const unsubscribe = pref.subscribe(listener)
    try {
      pref.set({ interfaceScale: 1.25, locale: 'en' })
      expect(pref.getSnapshot().interfaceScale).toBe(1.25)
      listener.mockClear()

      window.localStorage.setItem(INTERFACE_PREFERENCE_KEY, '{corrupted-json')
      window.dispatchEvent(new StorageEvent('storage', { key: INTERFACE_PREFERENCE_KEY, storageArea: window.localStorage }))

      expect(listener).toHaveBeenCalledTimes(1)
      expect(pref.getSnapshot().interfaceScale).toBe(1)
      expect(pref.getSnapshot().locale).toBe('zh-CN')
      expect(pref.hasSavedLocale()).toBe(false)
    } finally {
      unsubscribe()
    }
  })
})
