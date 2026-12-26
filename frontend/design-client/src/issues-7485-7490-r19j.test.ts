import { afterEach, describe, expect, test } from 'vitest'
import { createClip, pose } from './animation'
import { interactionExtensions } from './automation/interactions'
import { AutomationError } from './automation/types'
import { assignSlot, declareSlot } from './component-slots'
import { insertInstance, stampKeys } from './components'
import { emptySystem } from './design-system'
import { addDevMeasure, readDevMeasures } from './dev-measures'
import { Editor } from './engine'
import {
  applySelectionFont,
  auditDocumentFonts,
  fontTargets,
  replaceFontReferences,
  unmatchedEditableSourceFonts,
} from './font-management'
import { applyCanvasBoldItalicToggle } from './font-style-toggle'
import { applyFontSubstitutions, substituteMissingFonts } from './font-substitution'
import {
  beginGradientCanvasEdit,
  endGradientCanvasEdit,
  gradientCanvasEdit,
  handleGradientCanvasKey,
  tryDeleteActiveGradientStop,
} from './gradient-canvas-edit'
import { interfacePreference } from './interface-preference'
import {
  blank,
  defaultLayout,
  defaultTextStyle,
  node,
  paint,
  uid,
  validateDocument,
  type DesignDocument,
  type Matrix,
  type Paint,
} from './model'
import { duplicatePagesAtomic, removePagesAtomic } from './page-batch-commands'
import {
  cancelQuadTransform,
  endQuadTransform,
  isQuadTransformActive,
  moveQuadCorner,
  moveQuadEdge,
  quadTransformSnapshot,
  requestQuadTransform,
} from './quad-transform-session'
import { canSizeToFill, sizeSelectionToFill } from './sketch-sizing-commands'
import { writeSketchSourceOverrides } from './sketch-source-overrides'
import { createSketchSymbol, sketchSymbolSelection } from './sketch-symbol'
import {
  renameSketchVariantAxis,
  renameSketchVariantValue,
  setSketchVariantValue,
  sketchComponentAction,
  sketchComponentEntries,
  sketchSymbolItems,
} from './sketch-variants'
import { readSliceIncludedLayerIds, setSliceLayerMode } from './slice-export-layers'

const editors: Editor[] = []

function makeEditor(doc: DesignDocument): Editor {
  const editor = new Editor(validateDocument(doc))
  editors.push(editor)
  return editor
}

afterEach(() => {
  endGradientCanvasEdit()
  for (const editor of editors.splice(0)) {
    cancelQuadTransform(editor)
    editor.dispose()
  }
  interfacePreference.reset()
})

function runInteraction(name: string, d: DesignDocument, p: Record<string, unknown> = {}) {
  return interactionExtensions.find(tool => tool.name === name)!.execute(d, p, {
    pageId: d.pages[0].id,
    selection: [],
    createdIds: [],
  })
}

function addProtectedPages(doc: DesignDocument) {
  const libPageId = uid()
  const internalPageId = uid()
  const auxPageId = uid()
  doc.pages.push(
    { id: libPageId, name: 'External Library', children: [], background: '#ffffff' },
    { id: internalPageId, name: 'Internal Canvas', children: [], background: '#ffffff' },
    { id: auxPageId, name: 'Symbols Aux', children: [], background: '#ffffff' },
  )
  doc.designSystem = {
    ...(doc.designSystem ?? emptySystem()),
    libraries: {
      ...(doc.designSystem?.libraries ?? {}),
      lib1: {
        name: 'External Library',
        version: 1,
        digest: 'digest-lib1',
        pageId: libPageId,
        componentIds: [],
        nodeMap: {},
      },
    },
    sketchContainers: {
      ...(doc.designSystem?.sketchContainers ?? {}),
      figDocument: { source: 'figma', internalPages: [internalPageId] },
      sketchAuxiliaryPages: { [auxPageId]: { kind: 'symbols' } },
    },
  }
  return { libPageId, internalPageId, auxPageId }
}

// ============================================================================
// #7485 — page-batch-commands.ts
// ============================================================================
describe('#7485 page batch duplicate protected guard, dev-measures cloning, and slice ref pruning', () => {
  test('duplicatePagesAtomic rejects batches containing any protected page atomically and honors readOnly', () => {
    const doc = blank('PageBatchGuard')
    doc.schemaVersion = 42
    const p1 = doc.pages[0].id
    const p2 = uid()
    doc.pages.push({ id: p2, name: 'Page 2', children: [], background: '#ffffff' })
    const { libPageId, internalPageId, auxPageId } = addProtectedPages(doc)

    const libMaster = node('frame', 0, 0, 100, 40)
    libMaster.name = 'LibComp'
    libMaster.component = { variants: {}, properties: {} }
    doc.nodes[libMaster.id] = libMaster
    doc.pages.find(p => p.id === libPageId)!.children.push(libMaster.id)
    doc.designSystem!.libraries.lib1.componentIds.push(libMaster.id)
    doc.designSystem!.libraries.lib1.nodeMap[libMaster.id] = libMaster.id

    const editor = makeEditor(doc)
    const beforePages = editor.state.doc.pages.map(p => p.id)
    const beforeVersion = editor.state.version

    expect(duplicatePagesAtomic(editor, [p1, libPageId], 'figma')).toBe(false)
    expect(duplicatePagesAtomic(editor, [p1, internalPageId], 'figma')).toBe(false)
    expect(duplicatePagesAtomic(editor, [p1, auxPageId], 'figma')).toBe(false)
    expect(duplicatePagesAtomic(editor, [libPageId], 'figma')).toBe(false)
    expect(duplicatePagesAtomic(editor, [internalPageId], 'sketch')).toBe(false)
    expect(duplicatePagesAtomic(editor, [auxPageId], 'sketch')).toBe(false)
    expect(editor.state.doc.pages.map(p => p.id)).toEqual(beforePages)
    expect(editor.state.version).toBe(beforeVersion)

    editor.setMutationRestriction('只读模式')
    expect(duplicatePagesAtomic(editor, [p1, p2], 'figma')).toBe(false)
    expect(editor.state.version).toBe(beforeVersion)
  })

  test('duplicatePagesAtomic clones Dev Mode measurements for non-empty and empty pages without loss or double-cloning', () => {
    const doc = blank('PageBatchDevMeasures')
    doc.schemaVersion = 42
    const p1 = doc.pages[0].id
    const p2 = uid()
    const rect = node('rectangle', 20, 20, 80, 50)
    doc.nodes[rect.id] = rect
    doc.pages[0].children.push(rect.id)
    doc.pages.push({ id: p2, name: 'Empty Measured Page', children: [], background: '#ffffff' })

    addDevMeasure(doc, { id: 'm-p1', pageId: p1, from: { x: 20, y: 45 }, to: { x: 100, y: 45 } })
    addDevMeasure(doc, { id: 'm-p2', pageId: p2, from: { x: 10, y: 10 }, to: { x: 60, y: 10 } })

    const editor = makeEditor(doc)
    expect(duplicatePagesAtomic(editor, [p1, p2], 'figma')).toBe(true)

    const measures = readDevMeasures(editor.state.doc)
    expect(measures).toHaveLength(4)
    const pageIds = new Set(editor.state.doc.pages.map(p => p.id))
    expect(measures.every(m => pageIds.has(m.pageId))).toBe(true)
    const dupPages = editor.state.doc.pages.filter(p => p.id !== p1 && p.id !== p2)
    expect(dupPages).toHaveLength(2)
    for (const dupPage of dupPages) {
      expect(measures.filter(m => m.pageId === dupPage.id)).toHaveLength(1)
    }
    validateDocument(structuredClone(editor.state.doc))

    editor.undo()
    expect(readDevMeasures(editor.state.doc).map(m => m.id).sort()).toEqual(['m-p1', 'm-p2'])
  })

  test('removePagesAtomic prunes deleted page node IDs from surviving slices sketchExportIncludedLayerIds', () => {
    const doc = blank('PageBatchSlicePrune')
    doc.schemaVersion = 42
    const p1 = doc.pages[0].id
    const p2 = uid()
    const p3 = uid()

    const keepRect = node('rectangle', 10, 10, 60, 40)
    const slice = node('slice', 0, 0, 200, 200)
    const delRect2 = node('rectangle', 20, 20, 50, 50)
    const delRect3 = node('rectangle', 30, 30, 50, 50)
    for (const item of [keepRect, slice, delRect2, delRect3]) doc.nodes[item.id] = item
    doc.pages[0].children = [keepRect.id, slice.id]
    doc.pages.push(
      { id: p2, name: 'Delete Me 2', children: [delRect2.id], background: '#ffffff' },
      { id: p3, name: 'Delete Me 3', children: [delRect3.id], background: '#ffffff' },
    )
    setSliceLayerMode(doc, slice, 2, [keepRect.id, delRect2.id, delRect3.id])

    const editor = makeEditor(doc)
    expect(removePagesAtomic(editor, [p2, p3])).toBe(true)
    expect(editor.state.doc.nodes[delRect2.id]).toBeUndefined()
    expect(editor.state.doc.nodes[delRect3.id]).toBeUndefined()
    expect(readSliceIncludedLayerIds(editor.state.doc, editor.state.doc.nodes[slice.id])).toEqual([keepRect.id])
    validateDocument(structuredClone(editor.state.doc))

    editor.undo()
    expect(readSliceIncludedLayerIds(editor.state.doc, editor.state.doc.nodes[slice.id])).toEqual([
      keepRect.id,
      delRect2.id,
      delRect3.id,
    ])
  })
})

// ============================================================================
// #7486 — sketch-sizing-commands.ts
// ============================================================================
describe('#7486 Size to Fill protected/readOnly guards, component slots, locked descendants, componentSet, and animation scale', () => {
  test('blocks protected pages, readOnly mode, locked group descendants, and componentSet variants', () => {
    const doc = blank('SizingGuards')
    doc.schemaVersion = 42
    const { libPageId, internalPageId, auxPageId } = addProtectedPages(doc)

    // Protected external library page parent + child
    const libFrame = node('frame', 0, 0, 200, 160)
    const libChild = node('rectangle', 10, 10, 40, 30)
    libFrame.children = [libChild.id]
    doc.pages.find(p => p.id === libPageId)!.children.push(libFrame.id)

    // Internal hidden page parent + child
    const intFrame = node('frame', 0, 0, 200, 160)
    const intChild = node('rectangle', 10, 10, 40, 30)
    intFrame.children = [intChild.id]
    doc.pages.find(p => p.id === internalPageId)!.children.push(intFrame.id)

    // Aux page parent + child
    const auxFrame = node('frame', 0, 0, 200, 160)
    const auxChild = node('rectangle', 10, 10, 40, 30)
    auxFrame.children = [auxChild.id]
    doc.pages.find(p => p.id === auxPageId)!.children.push(auxFrame.id)

    // Unlocked group containing a locked child inside a normal frame
    const hostFrame = node('frame', 0, 0, 200, 200)
    const grp = node('group', 10, 10, 50, 50)
    const lockedChild = node('rectangle', 0, 0, 50, 50)
    lockedChild.locked = true
    grp.children = [lockedChild.id]
    hostFrame.children = [grp.id]

    // ComponentSet with a variant and an inner layer inside the variant
    const set = node('section', 300, 0, 300, 140)
    set.componentSet = true
    const variant = node('frame', 20, 20, 100, 44)
    variant.component = { variants: { State: 'Default' }, properties: {} }
    const variantInner = node('rectangle', 10, 10, 30, 20)
    variant.children = [variantInner.id]
    set.children = [variant.id]

    // Normal editable child for readOnly test
    const normalFrame = node('frame', 0, 300, 200, 120)
    const normalChild = node('rectangle', 10, 10, 40, 30)
    normalFrame.children = [normalChild.id]

    for (const item of [
      libFrame, libChild, intFrame, intChild, auxFrame, auxChild,
      hostFrame, grp, lockedChild, set, variant, variantInner, normalFrame, normalChild,
    ]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [hostFrame.id, set.id, normalFrame.id]

    const editor = makeEditor(doc)
    const parents = editor.parentMap()

    // 1. Protected pages blocked in both canSizeToFill and sizeSelectionToFill
    for (const [pageId, childId] of [[libPageId, libChild.id], [internalPageId, intChild.id], [auxPageId, auxChild.id]] as const) {
      expect(canSizeToFill(editor.state.doc, [childId], parents)).toBe(false)
      editor.set({ page: pageId })
      editor.select([childId])
      expect(sizeSelectionToFill(editor)).toBe(false)
      expect([editor.state.doc.nodes[childId].width, editor.state.doc.nodes[childId].height]).toEqual([40, 30])
    }

    editor.set({ page: doc.pages[0].id })

    // 2. Unlocked group with locked child rejected atomically
    expect(canSizeToFill(editor.state.doc, [grp.id], parents)).toBe(false)
    editor.select([grp.id])
    expect(sizeSelectionToFill(editor)).toBe(false)
    expect([editor.state.doc.nodes[lockedChild.id].width, editor.state.doc.nodes[lockedChild.id].height]).toEqual([50, 50])

    // 3. Variant inside componentSet rejected, while child inside variant is still allowed
    expect(canSizeToFill(editor.state.doc, [variant.id], parents)).toBe(false)
    editor.select([variant.id])
    expect(sizeSelectionToFill(editor)).toBe(false)
    expect([editor.state.doc.nodes[variant.id].width, editor.state.doc.nodes[variant.id].height]).toEqual([100, 44])
    expect(canSizeToFill(editor.state.doc, [variantInner.id], parents)).toBe(true)

    // 4. Read-only mode blocks both canSizeToFill(..., true) and sizeSelectionToFill
    editor.setMutationRestriction('只读模式')
    expect(canSizeToFill(editor.state.doc, [normalChild.id], parents, editor.readOnly)).toBe(false)
    editor.select([normalChild.id])
    expect(sizeSelectionToFill(editor)).toBe(false)
    expect([editor.state.doc.nodes[normalChild.id].width, editor.state.doc.nodes[normalChild.id].height]).toEqual([40, 30])
  })

  test('allows user-authored layers in component slotContents (auto-layout and free) while blocking inherited sublayers', () => {
    const doc = blank('SizingSlots')
    doc.schemaVersion = 42
    const master = node('frame', 0, 0, 240, 160)
    master.component = { variants: {}, properties: {} }
    const layoutSlotHost = node('frame', 10, 10, 220, 60)
    layoutSlotHost.layout = { ...defaultLayout(), mode: 'horizontal', padding: [8, 8, 8, 8], gap: 4 }
    const freeSlotHost = node('frame', 10, 80, 220, 70)
    const inheritedRect = node('rectangle', 4, 4, 20, 20)
    master.children = [layoutSlotHost.id, freeSlotHost.id, inheritedRect.id]

    const userLayoutChild = node('rectangle', 0, 0, 40, 20)
    const userFreeChild = node('rectangle', 20, 10, 50, 30)
    for (const item of [master, layoutSlotHost, freeSlotHost, inheritedRect, userLayoutChild, userFreeChild]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [master.id, userLayoutChild.id, userFreeChild.id]
    stampKeys(doc, master.id)
    declareSlot(doc, layoutSlotHost.id, 'LayoutSlot', 'layoutSlot')
    declareSlot(doc, freeSlotHost.id, 'FreeSlot', 'freeSlot')

    const editor = makeEditor(doc)
    let instId = ''
    editor.change('插入并分配插槽', draft => {
      instId = insertInstance(draft, master.id, draft.pages[0].id, { x: 300, y: 0 })
    })
    editor.change('填充插槽', draft => {
      assignSlot(draft, instId, 'layoutSlot', [userLayoutChild.id])
      assignSlot(draft, instId, 'freeSlot', [userFreeChild.id])
    })

    const parents = editor.parentMap()
    const generatedChild = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === instId && n.instanceOrigin.source === inheritedRect.id,
    )!
    expect(canSizeToFill(editor.state.doc, [generatedChild.id], parents)).toBe(false)

    // User layer inside Auto Layout slot host
    expect(canSizeToFill(editor.state.doc, [userLayoutChild.id], parents)).toBe(true)
    editor.select([userLayoutChild.id])
    expect(sizeSelectionToFill(editor)).toBe(true)
    expect(editor.state.doc.nodes[userLayoutChild.id].sizing?.width).toBe('fill')
    expect(editor.state.doc.nodes[userLayoutChild.id].sizing?.height).toBe('fill')

    // User layer inside Free slot host
    expect(canSizeToFill(editor.state.doc, [userFreeChild.id], editor.parentMap())).toBe(true)
    editor.select([userFreeChild.id])
    expect(sizeSelectionToFill(editor)).toBe(true)
    const afterFree = editor.state.doc.nodes[userFreeChild.id]
    expect(afterFree.transform[4]).toBeCloseTo(0, 5)
    expect(afterFree.transform[5]).toBeCloseTo(0, 5)
    expect(afterFree.width).toBeCloseTo(220, 5)
    expect(afterFree.height).toBeCloseTo(70, 5)
    validateDocument(structuredClone(editor.state.doc))
  })

  test('non-layout sizeSelectionToFill rebases animated node keyframe width and height in sync with position', () => {
    const doc = blank('SizingAnimScale')
    doc.schemaVersion = 42
    const frame = node('frame', 0, 0, 200, 120)
    const box = node('rectangle', 30, 20, 50, 40)
    box.fills = [paint('#3b82f6')]
    frame.children = [box.id]
    doc.nodes[frame.id] = frame
    doc.nodes[box.id] = box
    doc.pages[0].children = [frame.id]
    const clip = createClip(doc, doc.pages[0].id, [box.id], false)
    clip.tracks[0].keyframes[1] = {
      timeMs: 500,
      value: { ...pose(box), transform: [1, 0, 0, 1, 80, 50], width: 50, height: 40 },
      easing: { kind: 'linear' },
    }
    clip.tracks[0].properties = {
      size: [{ timeMs: 0, value: { width: 50, height: 40 }, easing: { kind: 'linear' } }],
    }
    doc.animations = [clip]

    const editor = makeEditor(doc)
    editor.select([box.id])
    expect(sizeSelectionToFill(editor, ['width', 'height'])).toBe(true)

    const afterBox = editor.state.doc.nodes[box.id]
    expect([afterBox.transform[4], afterBox.transform[5], afterBox.width, afterBox.height]).toEqual([0, 0, 200, 120])

    const track = editor.state.doc.animations![0].tracks[0]
    const kf0 = track.keyframes[0].value
    expect([kf0.transform[4], kf0.transform[5], kf0.width, kf0.height]).toEqual([0, 0, 200, 120])
    const kf1 = track.keyframes[1].value
    expect([kf1.transform[4], kf1.transform[5], kf1.width, kf1.height]).toEqual([50, 30, 200, 120])
    expect(track.properties?.size?.[0].value).toEqual({ width: 200, height: 120 })
    validateDocument(structuredClone(editor.state.doc))
  })
})

// ============================================================================
// #7487 — sketch-variants.ts & sketch-symbol.ts
// ============================================================================
describe('#7487 Sketch variants protected/lock isolation and createSketchSymbol reference remapping', () => {
  test('filters internal/aux pages from entries & symbol items, blocks locked/protected actions and variant edits', () => {
    const doc = blank('VariantsGuard')
    doc.schemaVersion = 42
    const { libPageId, internalPageId, auxPageId } = addProtectedPages(doc)

    // External library component & variant set
    const libSet = node('section', 0, 0, 200, 100)
    libSet.name = 'LibSet'
    libSet.componentSet = true
    const libVar = node('frame', 10, 10, 80, 40)
    libVar.name = 'Off'
    libVar.component = { variants: { State: 'Off' }, properties: {} }
    libSet.children = [libVar.id]
    doc.pages.find(p => p.id === libPageId)!.children.push(libSet.id)
    doc.designSystem!.libraries.lib1.componentIds.push(libVar.id)
    doc.designSystem!.libraries.lib1.nodeMap[libVar.id] = libVar.id

    // Internal hidden page component
    const hiddenComp = node('frame', 0, 0, 80, 40)
    hiddenComp.name = 'HiddenComp'
    hiddenComp.component = { variants: {}, properties: {} }
    doc.pages.find(p => p.id === internalPageId)!.children.push(hiddenComp.id)

    // Sketch aux page component
    const auxComp = node('frame', 0, 0, 80, 40)
    auxComp.name = 'AuxComp'
    auxComp.component = { variants: {}, properties: {} }
    doc.pages.find(p => p.id === auxPageId)!.children.push(auxComp.id)

    // Local variant set with one locked variant member
    const localSet = node('section', 0, 0, 300, 100)
    localSet.name = 'BtnSet'
    localSet.componentSet = true
    const lockedMember = node('frame', 10, 10, 80, 40)
    lockedMember.name = 'Primary'
    lockedMember.locked = true
    lockedMember.component = { variants: { State: 'Primary' }, properties: {} }
    const unlockedMember = node('frame', 120, 10, 80, 40)
    unlockedMember.name = 'Secondary'
    unlockedMember.component = { variants: { State: 'Secondary' }, properties: {} }
    localSet.children = [lockedMember.id, unlockedMember.id]

    const lockedRect = node('rectangle', 0, 160, 80, 40)
    lockedRect.locked = true

    for (const item of [libSet, libVar, hiddenComp, auxComp, localSet, lockedMember, unlockedMember, lockedRect]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [localSet.id, lockedRect.id]

    const editor = makeEditor(doc)
    const parents = editor.parentMap()

    // 1. Entries exclude internal & aux pages (library stays swappable); symbol items exclude all protected pages
    const entryNames = sketchComponentEntries(editor.state.doc, undefined, parents).map(e => e.name)
    expect(entryNames).not.toContain('HiddenComp')
    expect(entryNames).not.toContain('AuxComp')
    expect(entryNames).toContain('BtnSet')
    expect(entryNames).toContain('LibSet')

    const symbolItemNames = sketchSymbolItems(editor.state.doc, parents).map(e => e.name)
    expect(symbolItemNames).toEqual(['BtnSet'])

    // 2. sketchComponentAction disables locked & protected targets across all selection kinds
    expect(sketchComponentAction(editor.state.doc, [lockedRect.id], parents)).toEqual({ kind: 'create', enabled: false })
    expect(sketchComponentAction(editor.state.doc, [lockedMember.id], parents)).toMatchObject({ kind: 'add', enabled: false })
    expect(sketchComponentAction(editor.state.doc, [libSet.id], parents)).toMatchObject({ kind: 'add', enabled: false })
    expect(sketchComponentAction(editor.state.doc, [libVar.id], parents)).toMatchObject({ kind: 'add', enabled: false })

    // 3. renameSketchVariantValue fails closed when a member is locked
    expect(renameSketchVariantValue(editor, localSet.id, 'State', 'Primary', 'BrandPrimary')).toBe(false)
    expect(editor.state.doc.nodes[lockedMember.id].component?.variants.State).toBe('Primary')

    // 4. Protected page variant mutations & sketchSymbolSelection fail closed
    editor.set({ page: libPageId })
    editor.select([libVar.id])
    expect(setSketchVariantValue(editor, libVar.id, 'State', 'On')).toBe(false)
    expect(editor.state.doc.nodes[libVar.id].component?.variants.State).toBe('Off')
    renameSketchVariantAxis(editor, libSet.id, 'State', 'Mode')
    expect(editor.state.doc.nodes[libVar.id].component?.variants).toEqual({ State: 'Off' })
    expect(sketchSymbolSelection(editor)).toEqual([])
  })

  test('createSketchSymbol remaps animations, reviews, and Sketch slice includedLayerIds onto the in-place instance', () => {
    const doc = blank('CreateSymbolRemap')
    doc.schemaVersion = 42
    const pageId = doc.pages[0].id
    const rect = node('rectangle', 40, 30, 100, 60)
    rect.name = 'CardRect'
    rect.fills = [paint('#3b82f6')]
    const slice = node('slice', 0, 0, 200, 200)
    doc.nodes[rect.id] = rect
    doc.nodes[slice.id] = slice
    doc.pages[0].children = [rect.id, slice.id]

    const clip = createClip(doc, pageId, [rect.id], false)
    clip.tracks[0].keyframes[1] = {
      timeMs: 500,
      value: { ...pose(rect), transform: [1, 0, 0, 1, 140, 30] },
      easing: { kind: 'linear' },
    }
    doc.animations = [clip]
    doc.reviews = [
      {
        id: 'rev-1',
        pageId,
        nodeId: rect.id,
        position: { x: 10, y: 10 },
        kind: 'comment',
        resolved: false,
        messages: [{ id: 'msg-1', author: 'Reviewer', text: 'Check contrast', createdAt: 1 }],
      },
    ]
    setSliceLayerMode(doc, slice, 2, [rect.id])

    const editor = makeEditor(doc)
    let instanceId = ''
    const res = editor.change('创建组件', draft => {
      instanceId = createSketchSymbol(draft, [rect.id], pageId, 'CardSymbol', '', 'Components')
    })

    expect(res.status).toBe('committed')
    const after = editor.state.doc
    expect(after.nodes[instanceId]?.instance).toBeTruthy()
    expect(after.animations).toHaveLength(1)
    expect(after.animations![0].tracks).toHaveLength(1)
    expect(after.animations![0].tracks[0].nodeId).toBe(instanceId)
    expect(after.animations![0].tracks[0].keyframes[0].value.kind).toBe('frame')
    expect(after.animations![0].tracks[0].keyframes[1].value.transform[4]).toBeCloseTo(140, 5)
    expect(after.reviews?.[0].nodeId).toBe(instanceId)
    expect(after.reviews?.[0].pageId).toBe(pageId)
    expect(readSliceIncludedLayerIds(after, after.nodes[slice.id])).toEqual([instanceId])
    validateDocument(structuredClone(after))

    // Undo cleanly restores original rect, animation track, review, and slice reference
    editor.undo()
    expect(editor.state.doc.animations![0].tracks[0].nodeId).toBe(rect.id)
    expect(editor.state.doc.reviews?.[0].nodeId).toBe(rect.id)
    expect(readSliceIncludedLayerIds(editor.state.doc, editor.state.doc.nodes[slice.id])).toEqual([rect.id])
  })
})

// ============================================================================
// #7488 — font-management.ts, font-substitution.ts, font-style-toggle.ts
// ============================================================================
describe('#7488 fontTargets selection locks, protected/foreign isolation, and bold/italic atomic guards', () => {
  test('fontTargets(selection) enforces direct & ancestor locks and protected pages; missing-font scan & substitution skip protected pages and foreign shared styles', () => {
    const doc = blank('FontIsolation')
    doc.schemaVersion = 42
    const { libPageId, internalPageId, auxPageId } = addProtectedPages(doc)

    const directLocked = node('text', 0, 0, 120, 30)
    directLocked.text = 'DirectLocked'
    directLocked.locked = true
    directLocked.textStyle = { ...defaultTextStyle(), fontId: 'default', weight: 400 }

    const lockedGrp = node('group', 0, 40, 120, 30)
    lockedGrp.locked = true
    const ancestorLocked = node('text', 0, 0, 120, 30)
    ancestorLocked.text = 'AncestorLocked'
    ancestorLocked.textStyle = { ...defaultTextStyle(), fontId: 'default', weight: 400 }
    lockedGrp.children = [ancestorLocked.id]

    const editableText = node('text', 0, 90, 120, 30)
    editableText.text = 'Editable'
    editableText.textStyle = { ...defaultTextStyle(), fontId: 'default', weight: 400 }

    const libText = node('text', 0, 0, 120, 30)
    libText.text = 'LibText'
    libText.textStyle = { ...defaultTextStyle(), fontId: 'default', weight: 400 }

    const hiddenText = node('text', 0, 0, 120, 30)
    hiddenText.text = 'HiddenText'
    hiddenText.textStyle = { ...defaultTextStyle(), fontId: 'default', weight: 400 }

    const auxText = node('text', 0, 0, 120, 30)
    auxText.text = 'AuxText'
    auxText.textStyle = { ...defaultTextStyle(), fontId: 'default', weight: 400 }

    for (const item of [directLocked, lockedGrp, ancestorLocked, editableText, libText, hiddenText, auxText]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [directLocked.id, lockedGrp.id, editableText.id]
    doc.pages.find(p => p.id === libPageId)!.children.push(libText.id)
    doc.pages.find(p => p.id === internalPageId)!.children.push(hiddenText.id)
    doc.pages.find(p => p.id === auxPageId)!.children.push(auxText.id)

    doc.designSystem!.styles['lib1/foreign_text_style'] = {
      name: 'Foreign Heading',
      kind: 'text',
      value: { ...defaultTextStyle(), fontId: 'default', weight: 400 },
    }
    doc.designSystem!.fontSources = {
      [editableText.id]: { style: 'MissingLocalFont-Regular' },
      [libText.id]: { style: 'MissingLibFont-Bold' },
      [hiddenText.id]: { style: 'MissingHiddenFont-Regular' },
      [auxText.id]: { style: 'MissingAuxFont-Regular' },
      'lib1/foreign_text_style': { style: 'MissingForeignStyleFont' },
    }

    // 1. fontTargets(selection) checks direct & ancestor lock and excludes protected-page nodes
    const selTargets = fontTargets(doc, { kind: 'selection', ids: [directLocked.id, ancestorLocked.id, libText.id] })
    expect(selTargets.targets).toHaveLength(0)
    expect(selTargets.skippedLocked).toBe(2)

    // 2. Missing-font scan & audit report ONLY local editable missing fonts
    expect(unmatchedEditableSourceFonts(doc)).toEqual(['MissingLocalFont-Regular'])
    const audit = auditDocumentFonts(doc)
    expect(audit.entries.filter(e => e.status === 'missing').map(e => e.family)).toEqual(['MissingLocalFont-Regular'])

    // 3. applyFontSubstitutions & substituteMissingFonts never mutate protected pages or foreign styles
    const editor = makeEditor(doc)
    const subRes = substituteMissingFonts(editor, [
      { name: 'MissingLocalFont-Regular', fontId: 'default', weight: 500 },
      { name: 'MissingLibFont-Bold', fontId: 'default', weight: 700 },
      { name: 'MissingHiddenFont-Regular', fontId: 'default', weight: 600 },
      { name: 'MissingAuxFont-Regular', fontId: 'default', weight: 600 },
      { name: 'MissingForeignStyleFont', fontId: 'default', weight: 800 },
    ])
    expect(subRes.status).toBe('committed')
    expect(subRes.changedNodes).toBe(1)
    expect(editor.state.doc.nodes[editableText.id].textStyle?.weight).toBe(500)
    expect(editor.state.doc.nodes[libText.id].textStyle?.weight).toBe(400)
    expect(editor.state.doc.nodes[hiddenText.id].textStyle?.weight).toBe(400)
    expect(editor.state.doc.nodes[auxText.id].textStyle?.weight).toBe(400)
    expect((editor.state.doc.designSystem!.styles['lib1/foreign_text_style'].value as { weight: number }).weight).toBe(400)

    // 4. applySelectionFont and replaceFontReferences also respect selection locks & protected pages
    expect(applySelectionFont(editor, [directLocked.id, ancestorLocked.id, libText.id], 'default').status).toBe('blocked')
    const draftClone = structuredClone(editor.state.doc)
    const directApply = applyFontSubstitutions(draftClone, [
      { name: 'MissingForeignStyleFont', fontId: 'default', weight: 900 },
    ])
    expect(directApply.changedReferences).toBe(0)
    expect(replaceFontReferences(editor, { kind: 'document' }, 'default', 'default').status).toBe('unchanged')
  })

  test('applyCanvasBoldItalicToggle rejects protected pages and atomically rejects mixed disabled-override selections', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('BoldItalicGuards')
    doc.schemaVersion = 42
    const { libPageId } = addProtectedPages(doc)

    const libText = node('text', 0, 0, 120, 30)
    libText.text = 'LibText'
    libText.textStyle = { ...defaultTextStyle(), weight: 700, italic: false }
    doc.pages.find(p => p.id === libPageId)!.children.push(libText.id)

    const master = node('frame', 0, 0, 140, 44)
    master.component = { variants: {}, properties: {} }
    const title = node('text', 8, 8, 120, 24)
    title.text = 'LockedOverride'
    title.textStyle = { ...defaultTextStyle(), weight: 400, italic: false }
    master.children = [title.id]

    const normalText = node('text', 0, 120, 120, 30)
    normalText.text = 'Sibling'
    normalText.textStyle = { ...defaultTextStyle(), weight: 400, italic: false }

    for (const item of [libText, master, title, normalText]) doc.nodes[item.id] = item
    doc.pages[0].children = [master.id, normalText.id]
    stampKeys(doc, master.id)
    writeSketchSourceOverrides(doc, master, [
      { _class: 'overrideProperty', overrideName: `${title.id}_textStyle`, canOverride: false },
    ])

    const editor = makeEditor(doc)
    let instId = ''
    editor.change('插入实例', draft => {
      instId = insertInstance(draft, master.id, draft.pages[0].id, { x: 200, y: 0 })
    })
    const instTitleId = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === instId && n.instanceOrigin.source === title.id,
    )!.id

    const versionBefore = editor.state.version

    // 1. Protected external library page rejected
    expect(applyCanvasBoldItalicToggle(editor, [libText.id], 'bold', '加粗')).toBe(false)
    expect(editor.state.doc.nodes[libText.id].textStyle?.weight).toBe(700)

    // 2. Mixed disabled-override instance child + normal sibling text fails closed atomically
    expect(applyCanvasBoldItalicToggle(editor, [instTitleId, normalText.id], 'bold', '加粗')).toBe(false)
    expect(applyCanvasBoldItalicToggle(editor, [instTitleId, normalText.id], 'italic', '斜体')).toBe(false)
    expect(editor.state.version).toBe(versionBefore)
    expect(editor.state.doc.nodes[instTitleId].textStyle?.weight).toBe(400)
    expect(editor.state.doc.nodes[normalText.id].textStyle?.weight).toBe(400)
  })
})

// ============================================================================
// #7489 — automation/interactions.ts
// ============================================================================
describe('#7489 automation interactions elseIf target guard, protected read isolation, and locked animation delete', () => {
  test('blocks protected targets inside elseIf branches, filters protected data from reads, and blocks animation.delete on locked tracks', () => {
    const doc = blank('AutomationInteractions')
    doc.schemaVersion = 42
    const pageId = doc.pages[0].id
    const { libPageId, internalPageId, auxPageId } = addProtectedPages(doc)

    doc.designSystem!.collections.col = { name: 'Logic', modes: ['Default'], defaultMode: 'Default' }
    doc.designSystem!.activeModes.col = 'Default'
    doc.designSystem!.variables.flag = {
      name: 'flag',
      collection: 'col',
      kind: 'boolean',
      values: { Default: true },
    }

    const userFrame = node('frame', 0, 0, 200, 200)
    const userTarget = node('frame', 240, 0, 200, 200)
    const lockedAnimNode = node('rectangle', 10, 10, 40, 40)
    lockedAnimNode.locked = true
    const libFrame = node('frame', 0, 0, 200, 200)
    const hiddenFrame = node('frame', 0, 0, 200, 200)
    const auxFrame = node('frame', 0, 0, 200, 200)
    for (const item of [userFrame, userTarget, lockedAnimNode, libFrame, hiddenFrame, auxFrame]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [userFrame.id, userTarget.id, lockedAnimNode.id]
    doc.pages.find(p => p.id === libPageId)!.children.push(libFrame.id)
    doc.pages.find(p => p.id === internalPageId)!.children.push(hiddenFrame.id)
    doc.pages.find(p => p.id === auxPageId)!.children.push(auxFrame.id)

    // Seed animations, reviews, and prototype entries on both editable and protected pages
    const userClip = {
      id: 'clip-user',
      name: 'UserClip',
      pageId,
      durationMs: 1000,
      delayMs: 0,
      repeat: 'once' as const,
      tracks: [{ nodeId: lockedAnimNode.id, rotationTurns: 0, keyframes: [{ timeMs: 0, value: pose(lockedAnimNode), easing: { kind: 'linear' as const } }] }],
    }
    const libClip = {
      id: 'clip-lib',
      name: 'LibClip',
      pageId: libPageId,
      durationMs: 1000,
      delayMs: 0,
      repeat: 'once' as const,
      tracks: [{ nodeId: libFrame.id, rotationTurns: 0, keyframes: [{ timeMs: 0, value: pose(libFrame), easing: { kind: 'linear' as const } }] }],
    }
    const hiddenClip = {
      id: 'clip-hidden',
      name: 'HiddenClip',
      pageId: internalPageId,
      durationMs: 1000,
      delayMs: 0,
      repeat: 'once' as const,
      tracks: [{ nodeId: hiddenFrame.id, rotationTurns: 0, keyframes: [{ timeMs: 0, value: pose(hiddenFrame), easing: { kind: 'linear' as const } }] }],
    }
    doc.animations = [userClip, libClip, hiddenClip]
    doc.reviews = [
      {
        id: 'rev-user',
        pageId,
        nodeId: userFrame.id,
        position: { x: 10, y: 10 },
        kind: 'comment',
        resolved: false,
        messages: [{ id: 'm1', author: 'User', text: 'Visible', createdAt: 1 }],
      },
      {
        id: 'rev-lib',
        pageId: libPageId,
        nodeId: libFrame.id,
        position: { x: 10, y: 10 },
        kind: 'comment',
        resolved: false,
        messages: [{ id: 'm2', author: 'Lib', text: 'Hidden lib review', createdAt: 1 }],
      },
      {
        id: 'rev-aux',
        pageId: auxPageId,
        nodeId: auxFrame.id,
        position: { x: 10, y: 10 },
        kind: 'comment',
        resolved: false,
        messages: [{ id: 'm3', author: 'Aux', text: 'Hidden aux review', createdAt: 1 }],
      },
    ]
    doc.prototype = {
      startNode: libFrame.id,
      flows: [
        { id: 'flow-user', name: 'User Flow', startNode: userFrame.id },
        { id: 'flow-lib', name: 'Lib Flow', startNode: libFrame.id },
      ],
      interactions: {
        [userFrame.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: userTarget.id }] }],
        [libFrame.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: libFrame.id }] }],
        [hiddenFrame.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: hiddenFrame.id }] }],
      },
    }

    // 1. Read-only queries filter out protected pages completely
    const listedAnims = runInteraction('animation.list', doc) as { clips: Array<{ id: string }> }
    expect(listedAnims.clips.map(c => c.id)).toEqual(['clip-user'])
    expect((runInteraction('animation.list', doc, { pageId: libPageId }) as { clips: unknown[] }).clips).toEqual([])
    expect(() => runInteraction('animation.get', doc, { id: 'clip-lib' })).toThrow('Animation not found')
    expect(() => runInteraction('animation.get', doc, { id: 'clip-hidden' })).toThrow('Animation not found')
    expect((runInteraction('animation.get', doc, { id: 'clip-user' }) as { id: string }).id).toBe('clip-user')

    const listedReviews = runInteraction('review.list', doc) as { items: Array<{ id: string }>; total: number }
    expect(listedReviews.total).toBe(1)
    expect(listedReviews.items.map(r => r.id)).toEqual(['rev-user'])
    expect((runInteraction('review.list', doc, { pageId: libPageId }) as { total: number }).total).toBe(0)

    const proto = runInteraction('prototype.get', doc) as {
      startNode?: string
      flows?: Array<{ id: string }>
      interactions: Record<string, unknown>
    }
    expect(proto.startNode).toBeUndefined()
    expect(proto.flows?.map(f => f.id)).toEqual(['flow-user'])
    expect(Object.keys(proto.interactions)).toEqual([userFrame.id])

    // 2. elseIf branch targeting protected page fails closed in prototype.interaction.set & prototype.set
    const elseIfInteraction = {
      trigger: 'click',
      actions: [
        {
          kind: 'if',
          expression: { kind: 'variable', id: 'flag' },
          thenActions: [{ kind: 'navigate', target: userTarget.id }],
          elseIf: [
            {
              condition: { kind: 'variable', id: 'flag' },
              actions: [{ kind: 'navigate', target: libFrame.id }],
            },
          ],
          elseActions: [],
        },
      ],
    }
    expect(() =>
      runInteraction('prototype.interaction.set', doc, {
        nodeId: userFrame.id,
        index: 0,
        interaction: elseIfInteraction,
      }),
    ).toThrow(/protected or read-only page/)
    expect(() =>
      runInteraction('prototype.set', doc, {
        prototype: {
          interactions: {
            [userFrame.id]: [elseIfInteraction],
          },
        },
      }),
    ).toThrow(/protected or read-only page/)

    // 3. animation.delete fails closed with locked_node when any track targets an effectively locked node
    let deleteErr: unknown
    try {
      runInteraction('animation.delete', doc, { id: 'clip-user' })
    } catch (err) {
      deleteErr = err
    }
    expect(deleteErr).toBeInstanceOf(AutomationError)
    expect((deleteErr as AutomationError).code).toBe('locked_node')
    expect(doc.animations.some(c => c.id === 'clip-user')).toBe(true)
  })
})

// ============================================================================
// #7490 — quad-transform-session.ts, quad-transform.ts, gradient-canvas-edit.ts
// ============================================================================
describe('#7490 Quad transform guards, animation/binding sync, and gradient canvas edit guards/stale session', () => {
  test('requestQuadTransform rejects readOnly, protected pages, and unlocked containers with locked descendants', () => {
    const doc = blank('QuadGuards')
    doc.schemaVersion = 42
    const { libPageId, internalPageId, auxPageId } = addProtectedPages(doc)

    const libRect = node('rectangle', 0, 0, 100, 60)
    const intRect = node('rectangle', 0, 0, 100, 60)
    const auxRect = node('rectangle', 0, 0, 100, 60)
    const grp = node('group', 20, 20, 100, 80)
    const lockedChild = node('rectangle', 0, 0, 50, 50)
    lockedChild.locked = true
    grp.children = [lockedChild.id]
    const editableRect = node('rectangle', 200, 20, 100, 60)

    for (const item of [libRect, intRect, auxRect, grp, lockedChild, editableRect]) doc.nodes[item.id] = item
    doc.pages[0].children = [grp.id, editableRect.id]
    doc.pages.find(p => p.id === libPageId)!.children.push(libRect.id)
    doc.pages.find(p => p.id === internalPageId)!.children.push(intRect.id)
    doc.pages.find(p => p.id === auxPageId)!.children.push(auxRect.id)

    const editor = makeEditor(doc)

    // 1. Protected pages rejected
    for (const [pageId, id] of [[libPageId, libRect.id], [internalPageId, intRect.id], [auxPageId, auxRect.id]] as const) {
      editor.set({ page: pageId })
      editor.select([id])
      expect(requestQuadTransform(editor)).toBe(false)
      expect(isQuadTransformActive(editor)).toBe(false)
    }

    // 2. Group containing locked child rejected
    editor.set({ page: doc.pages[0].id })
    editor.select([grp.id])
    expect(requestQuadTransform(editor)).toBe(false)
    expect(isQuadTransformActive(editor)).toBe(false)

    // 3. Read-only mode rejected
    editor.setMutationRestriction('只读模式')
    editor.select([editableRect.id])
    expect(requestQuadTransform(editor)).toBe(false)
    expect(isQuadTransformActive(editor)).toBe(false)
  })

  test('animated rectangle perspective transform commits cleanly as vector with migrated keyframes, and affine transform unbinds width/height and rebases animation', () => {
    const doc = blank('QuadAnimAndBindings')
    doc.schemaVersion = 42
    const sys = (doc.designSystem = emptySystem())
    sys.collections.dim = { name: 'Dim', modes: ['Default'], defaultMode: 'Default' }
    sys.activeModes.dim = 'Default'
    sys.variables.vw = { name: 'W', collection: 'dim', kind: 'number', values: { Default: 100 } }
    sys.variables.vh = { name: 'H', collection: 'dim', kind: 'number', values: { Default: 60 } }

    const perspRect = node('rectangle', 20, 20, 100, 60)
    perspRect.fills = [paint('#3b82f6')]

    const affineRect = node('rectangle', 150, 0, 100, 60)
    affineRect.fills = [paint('#22c55e')]
    affineRect.bindings = { width: 'vw', height: 'vh' }

    doc.nodes[perspRect.id] = perspRect
    doc.nodes[affineRect.id] = affineRect
    doc.pages[0].children = [perspRect.id, affineRect.id]

    const clip = createClip(doc, doc.pages[0].id, [perspRect.id, affineRect.id], false)
    doc.animations = [clip]

    const editor = makeEditor(doc)

    // 1. Perspective single-corner drag on animated rectangle commits cleanly via Rust WASM
    editor.select([perspRect.id])
    expect(requestQuadTransform(editor)).toBe(true)
    moveQuadCorner(editor, 0, { x: 0, y: 0 }, true)
    expect(quadTransformSnapshot()?.error).toBeUndefined()
    endQuadTransform(editor)

    const afterPersp = editor.state.doc.nodes[perspRect.id]
    expect(afterPersp.kind).toBe('vector')
    expect(afterPersp.network?.vertices.length).toBeGreaterThanOrEqual(4)
    const perspTrack = editor.state.doc.animations![0].tracks.find(t => t.nodeId === perspRect.id)!
    expect(perspTrack.keyframes[0].value.kind).toBe('vector')
    expect(perspTrack.keyframes[0].value.width).toBeCloseTo(afterPersp.width, 4)
    expect(perspTrack.keyframes[0].value.height).toBeCloseTo(afterPersp.height, 4)
    validateDocument(structuredClone(editor.state.doc))

    // Undo restores rectangle + rectangle keyframes atomically
    editor.undo()
    expect(editor.state.doc.nodes[perspRect.id].kind).toBe('rectangle')
    expect(editor.state.doc.animations![0].tracks.find(t => t.nodeId === perspRect.id)!.keyframes[0].value.kind).toBe('rectangle')

    // 1b. Perspective drag cancelled via Esc rolls back cleanly with zero history residue
    const canUndoBeforeEsc = editor.canUndo
    editor.select([perspRect.id])
    expect(requestQuadTransform(editor)).toBe(true)
    moveQuadCorner(editor, 0, { x: 5, y: 5 }, true)
    expect(editor.state.doc.nodes[perspRect.id].kind).toBe('vector')
    cancelQuadTransform(editor)
    expect(editor.state.doc.nodes[perspRect.id].kind).toBe('rectangle')
    expect(editor.state.doc.animations![0].tracks.find(t => t.nodeId === perspRect.id)!.keyframes[0].value.kind).toBe('rectangle')
    expect(editor.canUndo).toBe(canUndoBeforeEsc)

    // 2. Affine horizontal stretch unbinds width (keeps height) and rebases animation keyframes
    editor.select([affineRect.id])
    expect(requestQuadTransform(editor)).toBe(true)
    // Edge 1 is the right edge (x = 250); moving its midpoint to x = 300 stretches width 100 -> 150 (scaleX = 1.5)
    moveQuadEdge(editor, 1, { x: 300, y: 30 })
    endQuadTransform(editor)

    const afterAffine = editor.state.doc.nodes[affineRect.id]
    expect(afterAffine.transform[0]).toBeCloseTo(1.5, 5)
    expect(afterAffine.transform[4]).toBeCloseTo(150, 5)
    expect(afterAffine.bindings).toEqual({ height: 'vh' })
    const affineTrack = editor.state.doc.animations![0].tracks.find(t => t.nodeId === affineRect.id)!
    expect(affineTrack.keyframes[0].value.transform[0]).toBeCloseTo(1.5, 5)
    expect(affineTrack.keyframes[0].value.transform[4]).toBeCloseTo(150, 5)
    validateDocument(structuredClone(editor.state.doc))
  })

  test('gradient-canvas-edit blocks protected pages and clears stale/non-gradient sessions without swallowing Backspace', () => {
    const doc = blank('GradientGuards')
    doc.schemaVersion = 42
    const { libPageId } = addProtectedPages(doc)

    const makeThreeStopGrad = (): Paint => ({
      ...paint('#ff0000', 'linear'),
      stops: [
        { offset: 0, color: '#ff0000' },
        { offset: 0.5, color: '#00ff00' },
        { offset: 1, color: '#0000ff' },
      ],
    })

    const libRect = node('rectangle', 0, 0, 100, 60)
    libRect.fills = [makeThreeStopGrad()]
    const userRect = node('rectangle', 0, 0, 100, 60)
    userRect.fills = [makeThreeStopGrad()]

    doc.nodes[libRect.id] = libRect
    doc.nodes[userRect.id] = userRect
    doc.pages[0].children = [userRect.id]
    doc.pages.find(p => p.id === libPageId)!.children.push(libRect.id)

    const editor = makeEditor(doc)

    // 1. Protected page cannot open or edit gradient canvas session
    editor.set({ page: libPageId })
    editor.select([libRect.id])
    beginGradientCanvasEdit(editor, libRect.id, libRect.fills[0].id, 1)
    expect(gradientCanvasEdit()).toBeNull()
    expect(tryDeleteActiveGradientStop(editor)).toBe(false)
    expect(
      handleGradientCanvasKey(editor, {
        key: 'Backspace',
        shiftKey: false,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
      }),
    ).toBe(false)
    expect(editor.state.doc.nodes[libRect.id].fills[0].stops).toHaveLength(3)

    // 2. Deleted paintId cleans up stale gradient session and returns false (never swallows Backspace)
    editor.set({ page: doc.pages[0].id })
    editor.select([userRect.id])
    const originalPaintId = userRect.fills[0].id
    beginGradientCanvasEdit(editor, userRect.id, originalPaintId, 1)
    expect(gradientCanvasEdit()?.paintId).toBe(originalPaintId)

    editor.update([userRect.id], n => {
      n.fills = [paint('#123456', 'solid')]
    }, '替换为纯色填充')

    expect(tryDeleteActiveGradientStop(editor)).toBe(false)
    expect(gradientCanvasEdit()).toBeNull()

    // 3. Switching existing paintId in-place from linear gradient to solid also clears stale session and returns false
    const solidSameId = editor.state.doc.nodes[userRect.id].fills[0].id
    beginGradientCanvasEdit(editor, userRect.id, solidSameId, 0)
    expect(tryDeleteActiveGradientStop(editor)).toBe(false)
    expect(gradientCanvasEdit()).toBeNull()

    // 4. Active 2-stop gradient still safely absorbs Backspace (returns true without deleting layer)
    const twoStopGrad: Paint = {
      ...paint('#ff0000', 'linear'),
      stops: [
        { offset: 0, color: '#ff0000' },
        { offset: 1, color: '#0000ff' },
      ],
    }
    editor.update([userRect.id], n => {
      n.fills = [twoStopGrad]
    }, '设为双色渐变')
    beginGradientCanvasEdit(editor, userRect.id, twoStopGrad.id, 0)
    expect(tryDeleteActiveGradientStop(editor)).toBe(true)
    expect(gradientCanvasEdit()).not.toBeNull()
  })
})
