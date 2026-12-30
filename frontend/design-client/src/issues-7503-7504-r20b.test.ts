import { afterEach, beforeAll, describe, expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { createClip } from './animation'
import { createMain, insertInstance, stampKeys } from './components'
import { emptySystem, installLibrary, publishLibrary } from './design-system'
import { Editor } from './engine'
import {
  applyFrameSizePreset,
  createCustomFramePreset,
  createPresetFrame,
  customFramePresets,
  frameSizePresetGate,
  resetCustomFramePresets,
} from './frame-presets'
import { interfacePreference } from './interface-preference'
import { initializePicking } from './kernel/picking'
import { blank, defaultTextStyle, node, paint, stroke, uid, validateDocument, type DesignDocument, type Paint } from './model'
import { resetSketchLayerStyle, updateSketchLayerStyle } from './sketch-layer-style'
import { detachAndUninstallLibrary } from './sketch-library-operations'
import { previewLibraryResources, previewLibrarySwaps, replaceLibraryInstances, replaceSingleLibraryWithPackage } from './sketch-library-replacement'
import { buildSketchLibraryUpdatePackage, sketchLibraryChanges } from './sketch-library-updates'
import { setSketchNodeBinding } from './sketch-node-bindings'
import { SKETCH_COLORS_COLLECTION, setSketchColorModes } from './sketch-swatch'
import {
  createSketchTextStyle,
  detachSketchTextStyle,
  editSketchSharedStyle,
  resetSketchTextStyle,
  sketchSharedStyleMenuState,
  updateSketchTextStyle,
} from './sketch-text-style'

const editors: Editor[] = []
function track(editor: Editor): Editor {
  editors.push(editor)
  return editor
}

beforeAll(async () => {
  await initializePicking({
    wasm: readFileSync(new URL('../public/kernel/design_kernel_bg.wasm', import.meta.url)),
    font: readFileSync(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)),
  })
})

afterEach(() => {
  while (editors.length) editors.pop()?.dispose()
  interfacePreference.reset()
  resetCustomFramePresets()
})

const LIB1_ID = '11111111-1111-4111-8111-111111111111'
const LIB2_ID = '22222222-2222-4222-8222-222222222222'
const EXTLIB_ID = '33333333-3333-4333-8333-333333333333'
const GRIDLIB1_ID = '44444444-4444-4444-8444-444444444444'
const GRIDLIB2_ID = '55555555-5555-4555-8555-555555555555'

async function buildBasicLibrary(id: string, name: string, fillHex: string) {
  const libDoc = blank(name)
  libDoc.id = id
  libDoc.schemaVersion = 38
  const sys = (libDoc.designSystem = emptySystem())
  sys.collections.col = { name: 'Colors', modes: ['Light'], defaultMode: 'Light' }
  sys.activeModes.col = 'Light'
  sys.variables.v_flag = { name: 'Flag', kind: 'boolean', collection: 'col', values: { Light: false } }
  sys.styles.card = {
    name: 'Card',
    kind: 'paint',
    value: [paint(fillHex)],
    strokes: [stroke('#111111', 2)],
    effects: [],
  }
  sys.styles.title = {
    name: 'Title',
    kind: 'text',
    value: { fontSize: 18, color: fillHex },
  }
  const comp = node('frame', 0, 0, 120, 48)
  comp.name = 'Button'
  comp.fills = [paint(fillHex)]
  comp.styleRefs = { fills: 'card' }
  comp.component = { variants: {}, properties: {} }
  const label = node('text', 8, 8, 100, 24)
  label.name = 'Label'
  label.text = 'Click'
  label.fontSize = 18
  label.styleRefs = { textStyle: 'title' }
  comp.children = [label.id]
  libDoc.nodes[comp.id] = comp
  libDoc.nodes[label.id] = label
  libDoc.pages[0].children = [comp.id]
  stampKeys(libDoc, comp.id)
  const pkg = await publishLibrary(libDoc, 1, true)
  return { pkg, compId: comp.id, labelId: label.id }
}

// ============================================================================
// #7503 — Sketch shared layer/text style guards, broadcast, instance overrides, swatch modes
// ============================================================================
describe('#7503 Sketch shared style guards, protected page broadcast, instanceOrigin overrides & swatch modes', () => {
  test('blocks reset/update/detach/create/editSketchSharedStyle on external read-only library pages and editor.readOnly', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const lib = await buildBasicLibrary(LIB1_ID, 'Design Kit', '#224488')
    const doc = blank('Consumer')
    doc.schemaVersion = 38
    installLibrary(doc, lib.pkg)
    const libRecord = doc.designSystem!.libraries[LIB1_ID]
    const libMasterId = libRecord.nodeMap[lib.compId]
    const libLabelId = libRecord.nodeMap[lib.labelId]
    doc.nodes[libMasterId].fills = [paint('#abcdef')]
    doc.nodes[libMasterId].sketchLayerStyleOverridden = true
    doc.nodes[libLabelId].fontSize = 26
    doc.nodes[libLabelId].sketchTextStyleOverridden = true

    const userRect = node('rectangle', 0, 0, 80, 40)
    userRect.fills = [paint('#336699')]
    const userText = node('text', 0, 60, 120, 24)
    userText.text = 'Hello'
    userText.fontSize = 16
    doc.designSystem!.styles.localLayer = { name: 'LocalLayer', kind: 'paint', value: [paint('#112233')], strokes: [], effects: [] }
    doc.designSystem!.styles.localText = { name: 'LocalText', kind: 'text', value: { fontSize: 16, color: '#112233' } }
    userRect.styleRefs = { fills: 'localLayer' }
    userRect.sketchLayerStyleOverridden = true
    userText.styleRefs = { textStyle: 'localText' }
    userText.sketchTextStyleOverridden = true
    doc.nodes[userRect.id] = userRect
    doc.nodes[userText.id] = userText
    doc.pages[0].children.push(userRect.id, userText.id)

    const editor = track(new Editor(validateDocument(doc)))

    // Switch to external library page and attempt every style command on library master shape & text
    editor.switchPage(libRecord.pageId!)
    editor.select([libMasterId])
    expect(sketchSharedStyleMenuState(editor).kind).toBe('none')
    expect(resetSketchLayerStyle(editor)).toBe(false)
    expect(updateSketchLayerStyle(editor, 'localLayer')).toBe(false)
    expect(editSketchSharedStyle(editor, 'sketch-style-detach')).toBe(false)
    expect(editSketchSharedStyle(editor, 'sketch-style-create')).toBe(false)
    expect(editSketchSharedStyle(editor, 'sketch-style-reset')).toBe(false)
    expect(editor.state.doc.nodes[libMasterId].fills[0].color).toBe('#abcdef')
    expect(editor.state.doc.nodes[libMasterId].styleRefs?.fills).toBe(`${LIB1_ID}/card`)

    editor.select([libLabelId])
    expect(sketchSharedStyleMenuState(editor).kind).toBe('none')
    expect(detachSketchTextStyle(editor)).toBe(false)
    expect(resetSketchTextStyle(editor)).toBe(false)
    expect(updateSketchTextStyle(editor, 'localText')).toBe(false)
    expect(createSketchTextStyle(editor, 'Injected')).toBeNull()
    expect(editSketchSharedStyle(editor, 'sketch-style-detach')).toBe(false)
    expect(editSketchSharedStyle(editor, 'sketch-style-create')).toBe(false)
    expect(editor.state.doc.nodes[libLabelId].styleRefs?.textStyle).toBe(`${LIB1_ID}/title`)
    expect(editor.state.doc.nodes[libLabelId].fontSize).toBe(26)

    // Switch back to user page and enable editor.readOnly -> all mutating commands fail closed
    editor.switchPage(doc.pages[0].id)
    editor.setMutationRestriction('Read-only document')
    editor.select([userRect.id])
    expect(sketchSharedStyleMenuState(editor).kind).toBe('none')
    expect(resetSketchLayerStyle(editor)).toBe(false)
    expect(updateSketchLayerStyle(editor)).toBe(false)
    expect(editSketchSharedStyle(editor, 'sketch-style-detach')).toBe(false)
    expect(editSketchSharedStyle(editor, 'sketch-style-create')).toBe(false)
    expect(editor.state.doc.nodes[userRect.id].fills[0].color).toBe('#336699')

    editor.select([userText.id])
    expect(detachSketchTextStyle(editor)).toBe(false)
    expect(resetSketchTextStyle(editor)).toBe(false)
    expect(updateSketchTextStyle(editor)).toBe(false)
    expect(createSketchTextStyle(editor, 'Blocked')).toBeNull()
    expect(editor.state.doc.nodes[userText.id].styleRefs?.textStyle).toBe('localText')
  })

  test('updateSketchLayerStyle and updateSketchTextStyle never mutate nodes on protected external library pages', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const lib = await buildBasicLibrary(LIB1_ID, 'Kit', '#224488')
    const doc = blank('Broadcast Protection')
    doc.schemaVersion = 38
    installLibrary(doc, lib.pkg)
    const sys = doc.designSystem!
    sys.styles.localCard = { name: 'LocalCard', kind: 'paint', value: [paint('#224488')], strokes: [], effects: [] }
    sys.styles.localHeading = { name: 'LocalHeading', kind: 'text', value: { fontSize: 16, color: '#224488' } }
    sys.styles.pureUserCard = { name: 'PureUserCard', kind: 'paint', value: [paint('#224488')], strokes: [], effects: [] }
    sys.styles.pureUserHeading = { name: 'PureUserHeading', kind: 'text', value: { fontSize: 16, color: '#224488' } }

    // Protected library page nodes pointing to localCard/localHeading (active un-overridden consumers)
    const libPage = doc.pages.find(p => p.id === sys.libraries[LIB1_ID].pageId)!
    const libRect = node('rectangle', 200, 0, 80, 40)
    libRect.fills = [paint('#224488')]
    libRect.styleRefs = { fills: 'localCard' }
    const libText = node('text', 200, 60, 120, 24)
    libText.text = 'Protected'
    libText.fontSize = 16
    libText.styleRefs = { textStyle: 'localHeading' }
    // Protected library page nodes pointing to pureUserCard/pureUserHeading with overridden flags (must still be skipped)
    const libOverriddenRect = node('rectangle', 300, 0, 80, 40)
    libOverriddenRect.fills = [paint('#224488')]
    libOverriddenRect.styleRefs = { fills: 'pureUserCard' }
    libOverriddenRect.sketchLayerStyleOverridden = true
    doc.nodes[libRect.id] = libRect
    doc.nodes[libText.id] = libText
    doc.nodes[libOverriddenRect.id] = libOverriddenRect
    libPage.children.push(libRect.id, libText.id, libOverriddenRect.id)

    // User page sources + followers
    const srcRect = node('rectangle', 0, 0, 80, 40)
    srcRect.fills = [paint('#ee1122')]
    srcRect.styleRefs = { fills: 'localCard' }
    srcRect.sketchLayerStyleOverridden = true
    const srcText = node('text', 0, 60, 120, 24)
    srcText.text = 'Source'
    srcText.fontSize = 30
    srcText.styleRefs = { textStyle: 'localHeading' }
    srcText.sketchTextStyleOverridden = true

    const pureSrcRect = node('rectangle', 0, 120, 80, 40)
    pureSrcRect.fills = [paint('#ee1122')]
    pureSrcRect.styleRefs = { fills: 'pureUserCard' }
    pureSrcRect.sketchLayerStyleOverridden = true
    const followerRect = node('rectangle', 100, 120, 80, 40)
    followerRect.fills = [paint('#224488')]
    followerRect.styleRefs = { fills: 'pureUserCard' }

    const pureSrcText = node('text', 0, 180, 120, 24)
    pureSrcText.text = 'Source2'
    pureSrcText.fontSize = 30
    pureSrcText.styleRefs = { textStyle: 'pureUserHeading' }
    pureSrcText.sketchTextStyleOverridden = true
    const followerText = node('text', 100, 180, 120, 24)
    followerText.text = 'Follower2'
    followerText.fontSize = 16
    followerText.styleRefs = { textStyle: 'pureUserHeading' }

    for (const n of [srcRect, srcText, pureSrcRect, followerRect, pureSrcText, followerText]) {
      doc.nodes[n.id] = n
      doc.pages[0].children.push(n.id)
    }

    const editor = track(new Editor(validateDocument(doc)))

    // Case 1: Protected library node actively links localCard / localHeading -> fail closed so Rust resolve never mutates library page
    editor.select([srcRect.id])
    expect(updateSketchLayerStyle(editor)).toBe(false)
    expect(editor.state.doc.nodes[libRect.id].fills[0].color).toBe('#224488')

    editor.select([srcText.id])
    expect(updateSketchTextStyle(editor)).toBe(false)
    expect(editor.state.doc.nodes[libText.id].fontSize).toBe(16)

    // Case 2: Pure user shared style updates user followers cleanly while skipping protected page layers
    editor.select([pureSrcRect.id])
    expect(updateSketchLayerStyle(editor)).toBe(true)
    expect(editor.state.doc.nodes[followerRect.id].fills[0].color).toBe('#ee1122')
    expect(editor.state.doc.nodes[libOverriddenRect.id].fills[0].color).toBe('#224488')

    editor.select([pureSrcText.id])
    expect(updateSketchTextStyle(editor)).toBe(true)
    expect(editor.state.doc.nodes[followerText.id].fontSize).toBe(30)
  })

  test('enforces sketchAllowsOverrides:false, allowsOverrides:false & disabledOverrideFields on instanceOrigin sublayers, and routes allowed overrides via owner.instance.overrides', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Instance Style Overrides')
    doc.schemaVersion = 38
    const sys = (doc.designSystem = emptySystem())
    sys.styles.baseLayer = { name: 'BaseLayer', kind: 'paint', value: [paint('#336699')], strokes: [], effects: [] }
    sys.styles.baseText = { name: 'BaseText', kind: 'text', value: { fontSize: 16, color: '#111111' } }

    const makePair = (x: number, mode: 'sketchAllowsFalse' | 'flagsFalse' | 'allowed') => {
      const rect = node('rectangle', 0, 0, 80, 40)
      rect.name = `Rect-${mode}`
      rect.fills = [paint('#336699')]
      rect.styleRefs = { fills: 'baseLayer' }
      const text = node('text', 0, 44, 80, 24)
      text.name = `Text-${mode}`
      text.text = 'Hello'
      text.fontSize = 16
      text.textStyle = defaultTextStyle()
      text.styleRefs = { textStyle: 'baseText' }
      doc.nodes[rect.id] = rect
      doc.nodes[text.id] = text
      doc.pages[0].children.push(rect.id, text.id)
      const masterId = createMain(doc, [rect.id, text.id], doc.pages[0].id)
      if (mode === 'sketchAllowsFalse') {
        setSketchNodeBinding(doc, doc.nodes[masterId], 'sketchAllowsOverrides', 'false')
      } else if (mode === 'flagsFalse') {
        setSketchNodeBinding(doc, doc.nodes[masterId], 'sketchLayerFlags', JSON.stringify({ allowsOverrides: false }))
      }
      const instId = insertInstance(doc, masterId, doc.pages[0].id, { x, y: 120 })
      return { masterId, instId, rectKey: doc.nodes[rect.id].componentKey || rect.id, textKey: doc.nodes[text.id].componentKey || text.id }
    }

    const disallowBind = makePair(0, 'sketchAllowsFalse')
    const disallowFlags = makePair(120, 'flagsFalse')
    const allowed = makePair(240, 'allowed')

    const editor = track(new Editor(validateDocument(doc)))
    const styleCountBefore = Object.keys(editor.state.doc.designSystem!.styles).length

    for (const locked of [disallowBind, disallowFlags]) {
      const instChildren = editor.state.doc.nodes[locked.instId].children
      const rectChildId = instChildren.find(cid => editor.state.doc.nodes[cid]?.kind === 'rectangle')!
      const textChildId = instChildren.find(cid => editor.state.doc.nodes[cid]?.kind === 'text')!

      editor.select([textChildId])
      expect(sketchSharedStyleMenuState(editor).kind).toBe('none')
      expect(detachSketchTextStyle(editor)).toBe(false)
      expect(resetSketchTextStyle(editor)).toBe(false)
      expect(createSketchTextStyle(editor, 'ForbiddenText')).toBeNull()
      expect(editSketchSharedStyle(editor, 'sketch-style-create')).toBe(false)
      expect(editSketchSharedStyle(editor, 'sketch-style-detach')).toBe(false)
      expect(editor.state.doc.nodes[textChildId].styleRefs?.textStyle).toBe('baseText')

      editor.select([rectChildId])
      expect(sketchSharedStyleMenuState(editor).kind).toBe('none')
      expect(resetSketchLayerStyle(editor)).toBe(false)
      expect(editSketchSharedStyle(editor, 'sketch-style-create')).toBe(false)
      expect(editSketchSharedStyle(editor, 'sketch-style-detach')).toBe(false)
      expect(editor.state.doc.nodes[rectChildId].styleRefs?.fills).toBe('baseLayer')
    }
    expect(Object.keys(editor.state.doc.designSystem!.styles).length).toBe(styleCountBefore)

    // Allowed instance child writes style changes cleanly via owner.instance.overrides
    const allowedChildren = editor.state.doc.nodes[allowed.instId].children
    const allowedTextId = allowedChildren.find(cid => editor.state.doc.nodes[cid]?.kind === 'text')!
    const allowedRectId = allowedChildren.find(cid => editor.state.doc.nodes[cid]?.kind === 'rectangle')!

    editor.select([allowedTextId])
    const createdTextStyleId = createSketchTextStyle(editor, 'InstanceText')
    expect(createdTextStyleId).toBeTruthy()
    expect((editor.authoredDocument.nodes[allowed.instId].instance?.overrides[allowed.textKey]?.styleRefs as Record<string, string> | undefined)?.textStyle).toBe(createdTextStyleId)
    expect(detachSketchTextStyle(editor)).toBe(true)
    expect(editor.state.doc.nodes[allowedTextId].styleRefs?.textStyle).toBeUndefined()
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()

    editor.select([allowedRectId])
    expect(editSketchSharedStyle(editor, 'sketch-style-create')).toBe(true)
    const createdLayerRef = (editor.authoredDocument.nodes[allowed.instId].instance?.overrides[allowed.rectKey]?.styleRefs as Record<string, string> | undefined)?.fills
    expect(createdLayerRef).toBeTruthy()
    expect(createdLayerRef).not.toBe('baseLayer')
    expect(editSketchSharedStyle(editor, 'sketch-style-detach')).toBe(true)
    expect(editor.state.doc.nodes[allowedRectId].styleRefs?.fills).toBeUndefined()
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
  })

  test('setSketchColorModes rejects child extending collections so modes cannot diverge from parent', () => {
    const doc = blank('Extended Swatch Modes')
    doc.schemaVersion = 38
    const sys = (doc.designSystem = emptySystem())
    sys.collections[SKETCH_COLORS_COLLECTION] = {
      name: 'Colors',
      modes: ['Light', 'Dark'],
      defaultMode: 'Light',
    }
    sys.collections.BrandExt = {
      name: 'Brand',
      modes: ['Light', 'Dark'],
      defaultMode: 'Light',
      extendsCollectionId: SKETCH_COLORS_COLLECTION,
      overrides: {
        c1: { Light: '#111111', Dark: '#eeeeee' },
      },
    }
    sys.activeModes[SKETCH_COLORS_COLLECTION] = 'Light'
    sys.activeModes.BrandExt = 'Light'
    sys.variables.c1 = {
      name: 'Primary',
      kind: 'color',
      collection: SKETCH_COLORS_COLLECTION,
      values: { Light: '#222222', Dark: '#dddddd' },
    }

    expect(() =>
      setSketchColorModes(doc, ['Light', 'Dark', 'HighContrast'], 'Light', 'BrandExt'),
    ).toThrow()
    expect(doc.designSystem.collections.BrandExt.modes).toEqual(['Light', 'Dark'])
    expect(doc.designSystem.collections[SKETCH_COLORS_COLLECTION].modes).toEqual(['Light', 'Dark'])

    // Root collection update still cascades cleanly
    setSketchColorModes(doc, ['Light', 'Dark', 'HighContrast'], 'Light', SKETCH_COLORS_COLLECTION)
    expect(doc.designSystem.collections[SKETCH_COLORS_COLLECTION].modes).toEqual(['Light', 'Dark', 'HighContrast'])
    expect(doc.designSystem.collections.BrandExt.modes).toEqual(['Light', 'Dark', 'HighContrast'])
    expect(() => validateDocument(doc)).not.toThrow()
  })
})

// ============================================================================
// #7504 — Sketch library uninstall, replacement, and incremental updates
// ============================================================================
describe('#7504 Sketch library uninstall, replacement & incremental updates', () => {
  test('detachAndUninstallLibrary strips prototype variable overrides after detach and fails closed on locked library instances', async () => {
    const lib = await buildBasicLibrary(LIB1_ID, 'ProtoKit', '#224488')
    const doc = blank('Proto Consumer')
    doc.schemaVersion = 38
    installLibrary(doc, lib.pkg)
    const masterId = doc.designSystem!.libraries[LIB1_ID].nodeMap[lib.compId]
    const instId = insertInstance(doc, masterId, doc.pages[0].id, { x: 10, y: 10 })
    const targetFrame = node('frame', 200, 10, 100, 100)
    doc.nodes[targetFrame.id] = targetFrame
    doc.pages[0].children.push(targetFrame.id)

    doc.nodes[instId].instance!.overrides.$root = {
      prototypeInteractions: [
        {
          trigger: 'click',
          actions: [
            { kind: 'set-variable', target: `${LIB1_ID}/v_flag`, value: true },
            { kind: 'navigate', target: targetFrame.id },
          ],
        },
      ],
    }

    // 1. Locked library instance MUST fail closed atomically without detaching or uninstalling
    const lockedDoc = structuredClone(doc)
    lockedDoc.nodes[instId].locked = true
    const lockedEditor = track(new Editor(validateDocument(lockedDoc)))
    expect(detachAndUninstallLibrary(lockedEditor, lockedEditor.authoredDocument, LIB1_ID, 'zh-CN')).toBe(false)
    expect(lockedEditor.authoredDocument.designSystem?.libraries[LIB1_ID]).toBeDefined()
    expect(lockedEditor.authoredDocument.nodes[instId].instance?.componentId).toBe(masterId)
    expect(lockedEditor.authoredDocument.nodes[instId].locked).toBe(true)

    // Ancestor-locked library instance also fails closed
    const ancestorLockedDoc = structuredClone(doc)
    const wrapper = node('frame', 0, 0, 300, 200)
    wrapper.locked = true
    wrapper.children = [instId]
    ancestorLockedDoc.nodes[wrapper.id] = wrapper
    ancestorLockedDoc.pages[0].children = [wrapper.id, targetFrame.id]
    const ancestorEditor = track(new Editor(validateDocument(ancestorLockedDoc)))
    expect(detachAndUninstallLibrary(ancestorEditor, ancestorEditor.authoredDocument, LIB1_ID, 'en')).toBe(false)
    expect(ancestorEditor.authoredDocument.designSystem?.libraries[LIB1_ID]).toBeDefined()
    expect(ancestorEditor.authoredDocument.nodes[instId].instance?.componentId).toBe(masterId)

    // 2. Unlocked library instance with prototype variable override detaches AND strips promoted prototype ref cleanly
    const editor = track(new Editor(validateDocument(doc)))
    expect(detachAndUninstallLibrary(editor, editor.authoredDocument, LIB1_ID, 'zh-CN')).toBe(true)
    const after = editor.authoredDocument
    expect(after.designSystem?.libraries[LIB1_ID]).toBeUndefined()
    expect(after.nodes[instId].instance).toBeUndefined()
    expect(JSON.stringify(after.prototype ?? {})).not.toContain(`${LIB1_ID}/v_flag`)
    expect(after.prototype?.interactions[instId]?.[0]?.actions).toEqual([
      { kind: 'navigate', target: targetFrame.id },
    ])
    expect(() => validateDocument(after)).not.toThrow()
  })

  test('previewLibrarySwaps and previewLibraryResources exclude internalPages and sketchAuxiliaryPages, and replaceLibraryInstances clears stale strokeWeights', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const lib1 = await buildBasicLibrary(LIB1_ID, 'Lib One', '#224488')
    const lib2Doc = blank('Lib Two')
    lib2Doc.id = LIB2_ID
    lib2Doc.schemaVersion = 38
    const sys2 = (lib2Doc.designSystem = emptySystem())
    sys2.styles.card = {
      name: 'Card',
      kind: 'paint',
      value: [paint('#00aa66')],
      strokes: [],
      effects: [],
    }
    const comp2 = node('frame', 0, 0, 120, 48)
    comp2.name = 'Button'
    comp2.component = { variants: {}, properties: {} }
    lib2Doc.nodes[comp2.id] = comp2
    lib2Doc.pages[0].children = [comp2.id]
    stampKeys(lib2Doc, comp2.id)
    const lib2Pkg = await publishLibrary(lib2Doc, 1, true)

    const consumer = blank('Replacement Consumer')
    consumer.schemaVersion = 38
    installLibrary(consumer, lib1.pkg)
    installLibrary(consumer, lib2Pkg)
    const master1 = consumer.designSystem!.libraries[LIB1_ID].nodeMap[lib1.compId]

    // Visible user page card with strokes + strokeWeights and an instance
    const userInstId = insertInstance(consumer, master1, consumer.pages[0].id, { x: 0, y: 0 })
    const userCard = node('rectangle', 0, 80, 120, 60)
    userCard.fills = [paint('#224488')]
    userCard.strokes = [stroke('#111111', 2)]
    userCard.strokeWeights = [2, 2, 2, 2]
    userCard.styleRefs = { fills: `${LIB1_ID}/card` }
    consumer.nodes[userCard.id] = userCard
    consumer.pages[0].children.push(userCard.id)

    // Hidden internal page + auxiliary page carrying lib1 instances and styled nodes
    const internalPage = { id: uid(), name: 'Internal', background: '#ffffff', children: [] as string[] }
    const auxPage = { id: uid(), name: 'Aux', background: '#ffffff', children: [] as string[] }
    consumer.pages.push(internalPage, auxPage)
    const hiddenInstId = insertInstance(consumer, master1, internalPage.id, { x: 0, y: 0 })
    const auxInstId = insertInstance(consumer, master1, auxPage.id, { x: 0, y: 0 })
    const hiddenCard = node('rectangle', 0, 80, 80, 40)
    hiddenCard.styleRefs = { fills: `${LIB1_ID}/card` }
    consumer.nodes[hiddenCard.id] = hiddenCard
    internalPage.children.push(hiddenCard.id)
    consumer.designSystem!.sketchContainers = {
      ...(consumer.designSystem!.sketchContainers ?? {}),
      figDocument: { source: 'figma', internalPages: [internalPage.id] },
      sketchAuxiliaryPages: { [auxPage.id]: 'Aux' },
    }

    const editor = track(new Editor(validateDocument(consumer)))
    const base = editor.authoredDocument

    const swaps = previewLibrarySwaps(base, LIB1_ID, LIB2_ID)
    expect(swaps.map(r => r.id)).toEqual([userInstId])
    expect(swaps.some(r => r.id === hiddenInstId || r.id === auxInstId)).toBe(false)

    const resources = previewLibraryResources(base, LIB1_ID, LIB2_ID, 'all')
    expect(resources.some(r => r.id === hiddenInstId || r.id === auxInstId || r.id === hiddenCard.id)).toBe(false)
    const layerRow = resources.find(r => r.id === userCard.id && r.kind === 'layer')!
    expect(layerRow?.to).toBe(`${LIB2_ID}/card`)

    expect(replaceLibraryInstances(editor, base, LIB1_ID, LIB2_ID, [layerRow])).toBe(true)
    const cardAfter = editor.authoredDocument.nodes[userCard.id]
    expect(cardAfter.styleRefs?.fills).toBe(`${LIB2_ID}/card`)
    expect(cardAfter.strokes).toEqual([])
    expect(cardAfter.strokeWeights).toBeUndefined()
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
  })

  test('sketchLibraryChanges detects extended collection overrides and modes, and unchecking added component cleans nodeMetadata/textSourceLayouts/fontSources', async () => {
    const v1 = blank('ExtLib')
    v1.id = EXTLIB_ID
    v1.schemaVersion = 38
    const s1 = (v1.designSystem = emptySystem())
    s1.collections.base = { name: 'Base', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    s1.collections.brand = {
      name: 'Brand',
      modes: ['Light', 'Dark'],
      defaultMode: 'Light',
      extendsCollectionId: 'base',
      overrides: { v1: { Light: '#111111', Dark: '#eeeeee' } },
    }
    s1.activeModes.base = 'Light'
    s1.activeModes.brand = 'Light'
    s1.variables.v1 = {
      name: 'Surface',
      kind: 'color',
      collection: 'base',
      values: { Light: '#ffffff', Dark: '#000000' },
    }
    const baseComp = node('frame', 0, 0, 80, 40)
    baseComp.name = 'Existing'
    baseComp.component = { variants: {}, properties: {} }
    v1.nodes[baseComp.id] = baseComp
    v1.pages[0].children = [baseComp.id]
    stampKeys(v1, baseComp.id)
    const pkgV1 = await publishLibrary(v1, 1, true)

    // Case 1: Only extended collection override changes
    const v2Override = structuredClone(v1)
    v2Override.designSystem!.collections.brand.overrides!.v1.Light = '#ff0000'
    const pkgV2Override = await publishLibrary(v2Override, 2, true)
    const overrideChanges = sketchLibraryChanges(pkgV1.document, pkgV2Override.document)
    expect(overrideChanges.some(c => c.kind === 'collection' && c.id === 'brand' && c.status === 'changed')).toBe(true)

    // Unchecking the collection change restores v1 override cleanly
    const revertedOverridePkg = await buildSketchLibraryUpdatePackage(pkgV1.document, pkgV2Override, new Set())
    expect(revertedOverridePkg.document.designSystem!.collections.brand.overrides!.v1.Light).toBe('#111111')

    // Case 2: Added component with nodeMetadata, textSourceLayouts, fontSources -> unchecked removes ALL metadata
    const v2Added = structuredClone(v1)
    const addedComp = node('frame', 120, 0, 100, 40)
    addedComp.name = 'AddedComp'
    addedComp.component = { variants: {}, properties: {} }
    const addedText = node('text', 0, 0, 90, 20)
    addedText.text = 'Meta'
    addedComp.children = [addedText.id]
    v2Added.nodes[addedComp.id] = addedComp
    v2Added.nodes[addedText.id] = addedText
    v2Added.pages[0].children.push(addedComp.id)
    stampKeys(v2Added, addedComp.id)
    v2Added.designSystem!.sketchContainers = {
      nodeMetadata: {
        [addedComp.id]: { bindings: { sketchSymbolRaw: '{"id":"added"}' } },
        [addedText.id]: { bindings: { sketchSourceFonts: '{"style":"Inter"}' } },
      },
      textSourceLayouts: {
        [addedText.id]: { width: 90, height: 20 },
      },
    }
    v2Added.designSystem!.fontSources = {
      [addedText.id]: { style: 'Inter', resolved: ['Inter-Regular'] },
    }
    const pkgV2Added = await publishLibrary(v2Added, 2, true)
    const addedChanges = sketchLibraryChanges(pkgV1.document, pkgV2Added.document)
    expect(addedChanges.some(c => c.kind === 'component' && c.name === 'AddedComp' && c.status === 'added')).toBe(true)

    const partial = await buildSketchLibraryUpdatePackage(pkgV1.document, pkgV2Added, new Set())
    expect(partial.document.nodes[addedComp.id]).toBeUndefined()
    expect(partial.document.nodes[addedText.id]).toBeUndefined()
    const containers = partial.document.designSystem?.sketchContainers
    expect((containers?.nodeMetadata as Record<string, unknown> | undefined)?.[addedComp.id]).toBeUndefined()
    expect((containers?.nodeMetadata as Record<string, unknown> | undefined)?.[addedText.id]).toBeUndefined()
    expect((containers?.textSourceLayouts as Record<string, unknown> | undefined)?.[addedText.id]).toBeUndefined()
    expect(partial.document.designSystem?.fontSources?.[addedText.id]).toBeUndefined()
    expect(() => validateDocument(partial.document)).not.toThrow()
  })
})

// ============================================================================
// #7514 — Frame presets (bound size unbind, animation rebase, protected page/readOnly, custom presets) & layoutGrids replacement
// ============================================================================
describe('#7514 Frame size presets and Sketch layoutGrids library replacement', () => {
  test('applyFrameSizePreset unbinds width/height variables, preserves unrelated bindings, and rebases animation keyframes', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('Bound Frame Preset')
    doc.schemaVersion = 38
    const sys = (doc.designSystem = emptySystem())
    sys.collections.dim = { name: 'Dims', modes: ['Default'], defaultMode: 'Default' }
    sys.activeModes.dim = 'Default'
    sys.variables.var_w = { name: 'W', kind: 'number', collection: 'dim', values: { Default: 320 } }
    sys.variables.var_h = { name: 'H', kind: 'number', collection: 'dim', values: { Default: 640 } }
    sys.variables.var_bg = { name: 'BG', kind: 'color', collection: 'dim', values: { Default: '#2563eb' } }

    const boundFrame = node('frame', 0, 0, 320, 640)
    boundFrame.fills = [paint('#2563eb')]
    boundFrame.bindings = { width: 'var_w', height: 'var_h', 'fills.0.color': 'var_bg' }

    const animFrame = node('frame', 500, 0, 200, 200)
    doc.nodes[boundFrame.id] = boundFrame
    doc.nodes[animFrame.id] = animFrame
    doc.pages[0].children = [boundFrame.id, animFrame.id]
    const clip = createClip(doc, doc.pages[0].id, [animFrame.id])
    clip.tracks[0].properties = {
      size: [{ timeMs: 0, value: { width: 200, height: 200 }, easing: { kind: 'linear' } }],
    }
    doc.animations = [clip]

    const editor = track(new Editor(validateDocument(doc)))

    // Bound frame applies iPhone 16 preset cleanly instead of rolling back
    editor.select([boundFrame.id])
    const res1 = applyFrameSizePreset(editor, { width: 393, height: 852 }, boundFrame.id)
    expect(res1).toEqual({ ok: true })
    const afterBound = editor.state.doc.nodes[boundFrame.id]
    expect(afterBound.width).toBe(393)
    expect(afterBound.height).toBe(852)
    expect(afterBound.bindings?.width).toBeUndefined()
    expect(afterBound.bindings?.height).toBeUndefined()
    expect(afterBound.bindings?.['fills.0.color']).toBe('var_bg')

    // Animated frame rebases its keyframes and size track to new preset dimensions
    editor.select([animFrame.id])
    const res2 = applyFrameSizePreset(editor, { width: 393, height: 852 }, animFrame.id)
    expect(res2).toEqual({ ok: true })
    const afterAnimTrack = editor.state.doc.animations?.[0]?.tracks.find(t => t.nodeId === animFrame.id)!
    expect(afterAnimTrack.keyframes[0].value.width).toBe(393)
    expect(afterAnimTrack.keyframes[0].value.height).toBe(852)
    expect(afterAnimTrack.properties?.size?.[0]?.value).toEqual({ width: 393, height: 852 })
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
  })

  test('frameSizePresetGate, applyFrameSizePreset, and createPresetFrame block external read-only library pages and editor.readOnly', async () => {
    const lib = await buildBasicLibrary(LIB1_ID, 'Kit', '#224488')
    const doc = blank('Protected Preset')
    doc.schemaVersion = 38
    installLibrary(doc, lib.pkg)
    const libRecord = doc.designSystem!.libraries[LIB1_ID]
    const libFrame = node('frame', 300, 0, 200, 200)
    doc.nodes[libFrame.id] = libFrame
    doc.pages.find(p => p.id === libRecord.pageId)!.children.push(libFrame.id)

    const userFrame = node('frame', 0, 0, 200, 200)
    doc.nodes[userFrame.id] = userFrame
    doc.pages[0].children.push(userFrame.id)

    const editor = track(new Editor(validateDocument(doc)))

    // External library page
    editor.switchPage(libRecord.pageId!)
    editor.select([libFrame.id])
    expect(frameSizePresetGate(editor.state.doc, editor.state.page, editor.state.selection, editor.parentMap())).toBe('protected')
    expect(applyFrameSizePreset(editor, { width: 393, height: 852 }, libFrame.id).ok).toBe(false)
    expect(editor.state.doc.nodes[libFrame.id].width).toBe(200)
    const countBefore = editor.state.doc.pages.find(p => p.id === libRecord.pageId)!.children.length
    expect(createPresetFrame(editor, { name: 'Injected', width: 393, height: 852 }).ok).toBe(false)
    expect(editor.state.doc.pages.find(p => p.id === libRecord.pageId)!.children.length).toBe(countBefore)

    // Read-only editor on user page
    editor.switchPage(doc.pages[0].id)
    editor.select([userFrame.id])
    editor.setMutationRestriction('Read-only')
    expect(frameSizePresetGate(editor.state.doc, editor.state.page, editor.state.selection, editor.parentMap(), userFrame.id, editor.readOnly)).toBe('protected')
    expect(applyFrameSizePreset(editor, { width: 393, height: 852 }, userFrame.id).ok).toBe(false)
    expect(editor.state.doc.nodes[userFrame.id].width).toBe(200)
    const userCountBefore = editor.state.doc.pages[0].children.length
    expect(createPresetFrame(editor, { name: 'Blocked', width: 393, height: 852 }).ok).toBe(false)
    expect(editor.state.doc.pages[0].children.length).toBe(userCountBefore)
  })

  test('createCustomFramePreset emits single-language localized errors and rejects duplicate names', () => {
    resetCustomFramePresets()
    interfacePreference.set({ locale: 'zh-CN' })
    let zhErr = ''
    try {
      createCustomFramePreset('', 375, 812)
    } catch (error) {
      zhErr = (error as Error).message
    }
    expect(zhErr).toBeTruthy()
    expect(zhErr).not.toContain(' / ')
    expect(zhErr).toMatch(/[\u4e00-\u9fff]/)

    interfacePreference.set({ locale: 'en' })
    let enErr = ''
    try {
      createCustomFramePreset('', 375, 812)
    } catch (error) {
      enErr = (error as Error).message
    }
    expect(enErr).toBeTruthy()
    expect(enErr).not.toContain(' / ')
    expect(enErr).not.toMatch(/[\u4e00-\u9fff]/)

    // Duplicate name rejection
    const first = createCustomFramePreset('My Device', 375, 812)
    expect(first.name).toBe('My Device')
    expect(() => createCustomFramePreset('My Device', 375, 812)).toThrow()
    expect(() => createCustomFramePreset('  my device  ', 400, 900)).toThrow()
    expect(customFramePresets()).toHaveLength(1)
  })

  test('replacing a layoutGrids shared style reports layoutGrids.0.count bindings as incompatible and replaces cleanly once unbound', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const makeGridLib = async (id: string, name: string, count: number) => {
      const d = blank(name)
      d.id = id
      d.schemaVersion = 38
      const s = (d.designSystem = emptySystem())
      s.styles.gridMain = {
        name: 'Grid/Main',
        kind: 'grid',
        value: [{ axis: 'column', count, gutter: 16, margin: 20, opacity: 0.2, alignment: 'stretch', color: '#ff0000', visible: true }],
      }
      return publishLibrary(d, 1, true)
    }
    const lib1 = await makeGridLib(GRIDLIB1_ID, 'Grid Lib 1', 12)
    const lib2 = await makeGridLib(GRIDLIB2_ID, 'Grid Lib 2', 6)

    const consumer = blank('Grid Consumer')
    consumer.schemaVersion = 38
    installLibrary(consumer, lib1)
    const sys = consumer.designSystem!
    sys.collections.local = { name: 'Local', modes: ['Default'], defaultMode: 'Default' }
    sys.activeModes.local = 'Default'
    sys.variables.cols12 = { name: 'Cols12', kind: 'number', collection: 'local', values: { Default: 12 } }

    const frame = node('frame', 0, 0, 1200, 800)
    frame.layoutGrids = [{ axis: 'column', count: 12, gutter: 16, margin: 20, opacity: 0.2, alignment: 'stretch', color: '#ff0000', visible: true }]
    frame.styleRefs = { layoutGrids: `${GRIDLIB1_ID}/gridMain` }
    frame.bindings = { 'layoutGrids.0.count': 'cols12' }
    consumer.nodes[frame.id] = frame
    consumer.pages[0].children = [frame.id]

    const editor = track(new Editor(validateDocument(consumer)))
    const rows = previewLibraryResources(editor.authoredDocument, GRIDLIB1_ID, GRIDLIB2_ID, 'all', undefined, lib2)
    expect(rows.find(row => row.field === 'layoutGrids')?.problem).toBe('incompatible')
    expect(replaceSingleLibraryWithPackage(editor, editor.authoredDocument, GRIDLIB1_ID, lib2)).toBe(false)
    expect(editor.authoredDocument.nodes[frame.id].bindings?.['layoutGrids.0.count']).toBe('cols12')

    expect(editor.change('Unbind grid count', d => { delete d.nodes[frame.id].bindings }).status).toBe('committed')
    expect(replaceSingleLibraryWithPackage(editor, editor.authoredDocument, GRIDLIB1_ID, lib2)).toBe(true)
    const after = editor.state.doc.nodes[frame.id]
    expect(after.styleRefs?.layoutGrids).toBe(`${GRIDLIB2_ID}/gridMain`)
    expect(after.bindings?.['layoutGrids.0.count']).toBeUndefined()
    expect(after.layoutGrids?.[0]?.count).toBe(6)
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
  })
})
