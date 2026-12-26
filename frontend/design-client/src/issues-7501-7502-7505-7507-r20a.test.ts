import { afterEach, describe, expect, test } from 'vitest'
import { createClip, recordKeyframe } from './animation'
import { appendDocument } from './append-document'
import { ColorEditSession } from './color-edit-session'
import { insertInstance, stampKeys } from './components'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { mirrorAutoLayoutNode } from './figma-flip'
import {
  canDeleteContents,
  canPushChangesToMainComponent,
  canRemoveAllAutoLayout,
  canRestoreMainComponent,
  canSuggestAutoLayout,
  deleteContainerContentsInDoc,
  deleteSelectionContents,
  figmaObjectCommandReason,
  pushSelectionChangesToMainComponent,
  removeAllAutoLayoutForSelection,
  removeAllAutoLayoutInDoc,
  restoreMainComponentInDoc,
  restoreSelectionMainComponent,
  suggestAutoLayoutForSelection,
} from './figma-object-commands'
import { interfacePreference } from './interface-preference'
import { canReparentRoots, layerDropPlan, pageMoveRoots, sketchUnionDropOperands } from './layer-drop'
import { blank, defaultLayout, defaultSizing, defaultTextStyle, node, paint, uid, validateDocument, type DesignDocument } from './model'
import { operationStatusText } from './operation-status-messages'
import { recentColorsStore } from './recent-colors'
import { bakeRepeatsInDocument, defaultRepeat, executeBakeSelectionRepeats } from './repeat-transforms'
import {
  replaceSelectionColor,
  resetSelectionColorOverrides,
  selectionColors,
  selectionGradients,
} from './selection-colors'
import { setSketchNodeBinding } from './sketch-node-bindings'
import { sendSelection, sendSketchLayers } from './sketch-send'
import { readSliceIncludedLayerIds, setSliceLayerMode } from './slice-export-layers'

const editors: Editor[] = []

function trackEditor(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
  recentColorsStore.clear()
})

function protectedPagesFixture(withAnimation = false) {
  const doc = blank('Protected Pages')
  doc.schemaVersion = 43
  const sys = (doc.designSystem = emptySystem())

  const libPage = { id: uid(), name: 'External Library', children: [] as string[], background: '#ffffff' }
  const internalPage = { id: uid(), name: 'Internal Canvas', children: [] as string[], background: '#ffffff' }
  const auxPage = { id: uid(), name: 'Auxiliary Page', children: [] as string[], background: '#ffffff' }
  doc.pages.push(libPage, internalPage, auxPage)

  const libComp = node('frame', 0, 0, 100, 40)
  libComp.name = 'LibMaster'
  libComp.component = { variants: {}, properties: {} }
  libComp.componentKey = '$root'
  const libCompLabel = node('text', 8, 8, 80, 20)
  libCompLabel.text = 'Lib'
  libCompLabel.componentKey = 'lib-label'
  libComp.children = [libCompLabel.id]

  const libExtraFrame = node('frame', 140, 0, 160, 120)
  libExtraFrame.name = 'LibExtraFrame'
  libExtraFrame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 8 }
  libExtraFrame.radii = [16, 0, 0, 0]
  const libExtraChild = node('rectangle', 0, 0, 40, 40)
  libExtraChild.name = 'LibExtraChild'
  libExtraChild.fills = [paint('#ff0000')]
  libExtraChild.repeat = defaultRepeat(libExtraChild)
  libExtraFrame.children = [libExtraChild.id]

  const libInst = node('frame', 340, 0, 100, 40)
  libInst.name = 'LibInst'
  libInst.instance = { componentId: libComp.id, overrides: { 'lib-label': { text: 'Edited' } }, propertyValues: {} }

  libPage.children.push(libComp.id, libExtraFrame.id, libInst.id)

  const hiddenMaster = node('frame', 0, 0, 120, 48)
  hiddenMaster.name = 'HiddenMaster'
  hiddenMaster.component = { variants: {}, properties: {} }
  hiddenMaster.componentKey = '$root'
  const hiddenLabel = node('text', 8, 8, 90, 24)
  hiddenLabel.text = 'Hidden'
  hiddenLabel.componentKey = 'hidden-label'
  hiddenMaster.children = [hiddenLabel.id]
  internalPage.children.push(hiddenMaster.id)

  const auxFrame = node('frame', 0, 0, 120, 80)
  auxFrame.name = 'AuxFrame'
  const auxChild = node('rectangle', 10, 10, 40, 40)
  auxFrame.children = [auxChild.id]
  auxPage.children.push(auxFrame.id)

  const userInstHidden = node('frame', 40, 40, 120, 48)
  userInstHidden.name = 'UserInstHidden'
  userInstHidden.instance = {
    componentId: hiddenMaster.id,
    overrides: { 'hidden-label': { text: 'Pushed?' } },
    propertyValues: {},
  }
  doc.pages[0].children.push(userInstHidden.id)

  for (const n of [
    libComp,
    libCompLabel,
    libExtraFrame,
    libExtraChild,
    libInst,
    hiddenMaster,
    hiddenLabel,
    auxFrame,
    auxChild,
    userInstHidden,
  ]) {
    doc.nodes[n.id] = n
  }
  stampKeys(doc, libComp.id)
  stampKeys(doc, hiddenMaster.id)

  sys.libraries.lib1 = {
    name: 'UI Kit',
    version: 1,
    digest: 'sha256:test',
    pageId: libPage.id,
    componentIds: [libComp.id],
    nodeMap: { [libComp.id]: libComp.id },
  }
  // Model an existing clip imported with a hidden master. Authoring a new
  // clip after the page becomes protected is intentionally forbidden.
  if (withAnimation) {
    const clip = createClip(doc, internalPage.id, [hiddenMaster.id])
    doc.animations = [clip]
    hiddenMaster.transform = [1, 0, 0, 1, 50, 0]
    recordKeyframe(doc, clip, [hiddenMaster.id], 1000, { kind: 'linear' })
    hiddenMaster.transform = [1, 0, 0, 1, 0, 0]
  }
  sys.sketchContainers = {
    figDocument: { source: 'figma', internalPages: [internalPage.id] },
    sketchAuxiliaryPages: { [auxPage.id]: { kind: 'auxiliary' } },
  }

  return {
    doc,
    userPageId: doc.pages[0].id,
    libPageId: libPage.id,
    internalPageId: internalPage.id,
    auxPageId: auxPage.id,
    libComp,
    libExtraFrame,
    libExtraChild,
    libInst,
    hiddenMaster,
    hiddenLabel,
    auxFrame,
    auxChild,
    userInstHidden,
  }
}

describe('#7501 Figma Object menu commands (protected pages, animation migration, slice pruning)', () => {
  test('blocks removeAllAutoLayout, suggestAutoLayout, deleteContents, and restoreMainComponent on protected pages', () => {
    const f = protectedPagesFixture()
    const editor = trackEditor(f.doc)

    // Switch to external read-only library page and select LibExtraFrame
    editor.set({ page: f.libPageId, selection: [f.libExtraFrame.id] })
    const doc = editor.state.doc
    const parents = editor.parentMap(doc)

    expect(canRemoveAllAutoLayout(doc, [f.libExtraFrame.id], parents)).toMatchObject({ ok: false, reason: 'protected-page' })
    expect(canSuggestAutoLayout(doc, [f.libExtraFrame.id], parents)).toMatchObject({ ok: false, reason: 'protected-page' })
    expect(canDeleteContents(doc, [f.libExtraFrame.id], parents)).toMatchObject({ ok: false, reason: 'protected-page' })
    expect(figmaObjectCommandReason('remove-all-auto-layout', editor, 'en')).toMatch(/Protected or read-only/i)
    expect(figmaObjectCommandReason('delete-contents', editor, 'zh-CN')).toContain('受保护')

    const beforeVersion = editor.state.version
    expect(removeAllAutoLayoutForSelection(editor)).toBe(false)
    expect(suggestAutoLayoutForSelection(editor)).toBe(false)
    expect(deleteSelectionContents(editor)).toBe(false)
    expect(editor.state.version).toBe(beforeVersion)
    expect(editor.state.doc.nodes[f.libExtraFrame.id].layout?.mode).toBe('horizontal')
    expect(editor.state.doc.nodes[f.libExtraFrame.id].children).toEqual([f.libExtraChild.id])

    // Pure document helpers also fail closed on protected pages.
    expect(removeAllAutoLayoutInDoc(structuredClone(doc), [f.libExtraFrame.id])).toEqual([])
    expect(deleteContainerContentsInDoc(doc, structuredClone(doc), [f.libExtraFrame.id]).size).toBe(0)

    // Cannot restore a main component from or onto a protected page.
    editor.set({ page: f.libPageId, selection: [f.libInst.id] })
    expect(canRestoreMainComponent(editor.state.doc, [f.libInst.id], editor.parentMap(), f.libPageId)).toMatchObject({
      ok: false,
      reason: 'protected-page',
    })
    expect(restoreSelectionMainComponent(editor)).toBeUndefined()
    expect(restoreMainComponentInDoc(structuredClone(editor.state.doc), f.libPageId, f.userInstHidden.id)).toBeUndefined()
    expect(editor.state.doc.pages.find(p => p.id === f.libPageId)?.children).toHaveLength(3)

    // Auxiliary page is also blocked.
    editor.set({ page: f.auxPageId, selection: [f.auxFrame.id] })
    expect(canDeleteContents(editor.state.doc, [f.auxFrame.id], editor.parentMap())).toMatchObject({
      ok: false,
      reason: 'protected-page',
    })
    expect(deleteSelectionContents(editor)).toBe(false)
    expect(editor.state.doc.nodes[f.auxFrame.id].children).toEqual([f.auxChild.id])
  })

  test('blocks pushSelectionChangesToMainComponent when main component lives on internalPages or auxiliary pages', () => {
    const f = protectedPagesFixture()
    const editor = trackEditor(f.doc)
    editor.select([f.userInstHidden.id])

    expect(canPushChangesToMainComponent(editor.state.doc, [f.userInstHidden.id], editor.parentMap())).toMatchObject({
      ok: false,
      reason: 'protected-page',
    })
    expect(pushSelectionChangesToMainComponent(editor)).toBe(false)
    expect(editor.state.doc.nodes[f.hiddenLabel.id].text).toBe('Hidden')
  })

  test('restoreMainComponentInDoc (move-hidden) migrates animations and rebases keyframes onto the visible page', () => {
    const f = protectedPagesFixture(true)
    expect(() => createClip(f.doc, f.internalPageId, [f.hiddenMaster.id])).toThrow(/受保护/)

    const editor = trackEditor(f.doc)
    const before = editor.authoredDocument
    editor.select([f.userInstHidden.id])

    const restoredId = restoreSelectionMainComponent(editor)
    expect(restoredId).toBe(f.hiddenMaster.id)

    const after = editor.state.doc
    expect(after.pages[0].children).toContain(f.hiddenMaster.id)
    expect(after.animations).toHaveLength(1)
    const migratedClip = after.animations?.[0]
    expect(migratedClip?.pageId).toBe(f.userPageId)
    const track = migratedClip?.tracks.find(t => t.nodeId === f.hiddenMaster.id)
    expect(track).toBeDefined()
    const newX = after.nodes[f.hiddenMaster.id].transform[4]
    const newY = after.nodes[f.hiddenMaster.id].transform[5]
    expect(newX).toBeGreaterThanOrEqual(40 + 120 + 40)
    expect(track?.keyframes[0].value.transform[4]).toBeCloseTo(newX, 5)
    expect(track?.keyframes[0].value.transform[5]).toBeCloseTo(newY, 5)
    expect(track?.keyframes[1].value.transform[4]).toBeCloseTo(newX + 50, 5)
    expect(track?.keyframes[1].value.transform[5]).toBeCloseTo(newY, 5)
    expect(() => validateDocument(after)).not.toThrow()

    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
  })

  test('deleteContainerContentsInDoc prunes removed descendant IDs and Sketch aliases from surviving slice sketchExportIncludedLayerIds', () => {
    const doc = blank('Slice Prune')
    doc.schemaVersion = 38
    const box = node('frame', 0, 0, 200, 120)
    const inner = node('rectangle', 10, 10, 40, 40)
    const nested = node('rectangle', 60, 10, 40, 40)
    const peer = node('rectangle', 240, 10, 40, 40)
    const sliceBoth = node('slice', 0, 0, 300, 150)
    const sliceOnlyRemoved = node('slice', 0, 0, 200, 120)
    box.children = [inner.id, nested.id]
    doc.nodes = {
      [box.id]: box,
      [inner.id]: inner,
      [nested.id]: nested,
      [peer.id]: peer,
      [sliceBoth.id]: sliceBoth,
      [sliceOnlyRemoved.id]: sliceOnlyRemoved,
    }
    doc.pages[0].children = [box.id, peer.id, sliceBoth.id, sliceOnlyRemoved.id]
    const nestedAlias = 'ABCD-1234-NESTED'
    setSketchNodeBinding(doc, nested, 'sketchObjectId', nestedAlias)
    setSliceLayerMode(doc, sliceBoth, 2, [inner.id, nestedAlias, peer.id])
    setSliceLayerMode(doc, sliceOnlyRemoved, 2, [inner.id])

    const editor = trackEditor(doc)
    editor.select([box.id])
    expect(deleteSelectionContents(editor)).toBe(true)

    const after = editor.state.doc
    expect(after.nodes[box.id].children).toEqual([])
    expect(readSliceIncludedLayerIds(after, after.nodes[sliceBoth.id])).toEqual([peer.id])
    expect(readSliceIncludedLayerIds(after, after.nodes[sliceOnlyRemoved.id])).toEqual([])
    expect(() => validateDocument(after)).not.toThrow()

    editor.undo()
    expect(readSliceIncludedLayerIds(editor.state.doc, editor.state.doc.nodes[sliceBoth.id])).toEqual([
      inner.id,
      nestedAlias,
      peer.id,
    ])
  })
})

describe('#7502 Canvas flip & bake repeat transforms', () => {
  test('transformSelection rejects flipping on protected pages and rejects Grid / Auto-Layout containers with locked children atomically', () => {
    const f = protectedPagesFixture()
    const editor = trackEditor(f.doc)

    // 1. Protected external library page: horizontal flip must NOT mutate radii.
    editor.set({ page: f.libPageId, selection: [f.libExtraFrame.id] })
    const libVersionBefore = editor.state.version
    editor.transformSelection([-1, 0, 0, 1, 440, 0], '水平翻转')
    expect(editor.state.version).toBe(libVersionBefore)
    expect(editor.state.doc.nodes[f.libExtraFrame.id].radii).toEqual([16, 0, 0, 0])

    // 2. Grid frame with locked:true child (columnStart: 1): fails closed atomically.
    const gridDoc = blank('Locked Grid Flip')
    gridDoc.schemaVersion = 38
    const grid = node('frame', 0, 0, 320, 120)
    grid.layout = {
      ...defaultLayout(),
      mode: 'grid',
      columns: 2,
      gridColumns: [{ mode: 'fixed', value: 100 }, { mode: 'fixed', value: 200 }],
    }
    const lockedChild = node('rectangle', 0, 0, 80, 40)
    lockedChild.locked = true
    lockedChild.sizing = { ...defaultSizing(), columnStart: 1, rowStart: 1, justifySelf: 'start' }
    const openChild = node('rectangle', 0, 0, 80, 40)
    openChild.sizing = { ...defaultSizing(), columnStart: 2, rowStart: 1 }
    grid.children = [lockedChild.id, openChild.id]
    gridDoc.nodes = { [grid.id]: grid, [lockedChild.id]: lockedChild, [openChild.id]: openChild }
    gridDoc.pages[0].children = [grid.id]

    const gridEd = trackEditor(gridDoc)
    gridEd.select([grid.id])
    const gridBefore = gridEd.authoredDocument
    gridEd.transformSelection([-1, 0, 0, 1, 320, 0], '水平翻转')
    expect(gridEd.authoredDocument).toBe(gridBefore)
    expect(gridEd.state.doc.nodes[grid.id].layout?.gridColumns).toEqual([
      { mode: 'fixed', value: 100 },
      { mode: 'fixed', value: 200 },
    ])
    expect(gridEd.state.doc.nodes[lockedChild.id].sizing?.columnStart).toBe(1)
    expect(gridEd.state.doc.nodes[lockedChild.id].sizing?.justifySelf).toBe('start')
    expect(gridEd.state.message).not.toBe('水平翻转')

    // Direct mirrorAutoLayoutNode guard also refuses without mutation.
    const probeGrid = structuredClone(gridBefore)
    expect(mirrorAutoLayoutNode(probeGrid.nodes[grid.id], 'horizontal', probeGrid)).toBe(false)
    expect(probeGrid.nodes[lockedChild.id].sizing?.columnStart).toBe(1)

    // Unlocking allows flipping cleanly (positive control).
    gridEd.update([lockedChild.id], { locked: false }, '切换锁定')
    expect(gridEd.state.doc.nodes[lockedChild.id].locked).toBe(false)
    gridEd.select([grid.id])
    gridEd.transformSelection([-1, 0, 0, 1, 320, 0], '水平翻转')
    expect(gridEd.state.doc.nodes[lockedChild.id].sizing?.columnStart).toBe(2)
    expect(gridEd.state.doc.nodes[grid.id].layout?.gridColumns).toEqual([
      { mode: 'fixed', value: 200 },
      { mode: 'fixed', value: 100 },
    ])
  })

  test('executeBakeSelectionRepeats fails closed atomically on protected pages, locked children/mixed locks, and componentSet variants', () => {
    // 1. Protected external library page
    const f = protectedPagesFixture()
    const libEd = trackEditor(f.doc)
    libEd.set({ page: f.libPageId, selection: [f.libExtraChild.id] })
    const libRes = executeBakeSelectionRepeats(libEd)
    expect(libRes?.status).toBe('rejected')
    expect(libEd.state.doc.nodes[f.libExtraChild.id].repeat).toBeDefined()

    // 2. Unlocked group containing a locked repeated child + mixed [lockedRep, unlockedRep]
    const doc = blank('Bake Guards')
    doc.schemaVersion = 15
    const grp = node('group', 0, 0, 120, 60)
    const lockedInGrp = node('rectangle', 0, 0, 20, 20)
    lockedInGrp.locked = true
    lockedInGrp.repeat = defaultRepeat(lockedInGrp)
    grp.children = [lockedInGrp.id]

    const lockedRep = node('rectangle', 0, 100, 20, 20)
    lockedRep.locked = true
    lockedRep.repeat = defaultRepeat(lockedRep)

    const unlockedRep = node('rectangle', 0, 160, 20, 20)
    unlockedRep.repeat = defaultRepeat(unlockedRep)

    // 3. Component set containing a variant with repeat
    const compSet = node('section', 300, 0, 300, 140)
    compSet.componentSet = true
    const variant = node('frame', 20, 20, 80, 40)
    variant.component = { variants: { State: 'Default' }, properties: {} }
    variant.componentKey = '$root'
    variant.repeat = defaultRepeat(variant)
    compSet.children = [variant.id]

    doc.nodes = {
      [grp.id]: grp,
      [lockedInGrp.id]: lockedInGrp,
      [lockedRep.id]: lockedRep,
      [unlockedRep.id]: unlockedRep,
      [compSet.id]: compSet,
      [variant.id]: variant,
    }
    doc.pages[0].children = [grp.id, lockedRep.id, unlockedRep.id, compSet.id]

    const ed = trackEditor(doc)
    interfacePreference.set({ locale: 'en' })
    const before = ed.authoredDocument

    // Unlocked group with locked repeated descendant -> atomic rejection
    expect(bakeRepeatsInDocument(structuredClone(before), [grp.id])).toEqual([])
    const grpRes = executeBakeSelectionRepeats(ed, [grp.id])
    expect(grpRes?.status).toBe('rejected')
    expect(ed.authoredDocument).toBe(before)
    expect(ed.state.doc.nodes[grp.id].children).toHaveLength(1)
    expect(ed.state.doc.nodes[lockedInGrp.id].repeat?.count).toBe(3)

    // Mixed [lockedRep, unlockedRep] -> atomic rejection (neither baked!)
    expect(bakeRepeatsInDocument(structuredClone(before), [lockedRep.id, unlockedRep.id])).toEqual([])
    const mixedRes = executeBakeSelectionRepeats(ed, [lockedRep.id, unlockedRep.id])
    expect(mixedRes?.status).toBe('rejected')
    expect(ed.authoredDocument).toBe(before)
    expect(ed.state.doc.nodes[lockedRep.id].repeat?.count).toBe(3)
    expect(ed.state.doc.nodes[unlockedRep.id].repeat?.count).toBe(3)

    // ComponentSet variant with repeat -> localized error, NO raw Rust invalid_document leak
    expect(bakeRepeatsInDocument(structuredClone(before), [variant.id])).toEqual([])
    const varRes = executeBakeSelectionRepeats(ed, [variant.id])
    expect(varRes?.status).toBe('rejected')
    expect(ed.authoredDocument).toBe(before)
    const msgEn = operationStatusText(ed.state.message, ed.state.messagePresentation, 'en')
    expect(msgEn).toMatch(/Variant members inside a component set/i)
    expect(msgEn).not.toContain('invalid_document')

    // Positive control: baking unlockedRep alone succeeds cleanly
    const okRes = executeBakeSelectionRepeats(ed, [unlockedRep.id])
    expect(okRes?.status).toBe('committed')
    expect(ed.state.doc.nodes[unlockedRep.id].repeat).toBeUndefined()
    expect(() => validateDocument(ed.state.doc)).not.toThrow()
  })
})

describe('#7505 Selection colors & live ColorEditSession', () => {
  test('ColorEditSession.open & acquirePropertyPreview block protected pages, locked layers, and allowsOverrides:false instance sublayers', () => {
    const f = protectedPagesFixture()

    // Direct locked rect on user page
    const lockedRect = node('rectangle', 200, 40, 60, 40)
    lockedRect.locked = true
    lockedRect.fills = [paint('#222222')]
    f.doc.nodes[lockedRect.id] = lockedRect
    f.doc.pages[0].children.push(lockedRect.id)

    // Component with allowsOverrides:false + instance
    const symMaster = node('frame', 200, 120, 120, 48)
    symMaster.component = { variants: {}, properties: {} }
    symMaster.componentKey = '$root'
    const symText = node('text', 8, 8, 90, 24)
    symText.text = 'LockedOverride'
    symText.componentKey = 'sym-text'
    symText.fills = [paint('#112233')]
    symMaster.children = [symText.id]
    f.doc.nodes[symMaster.id] = symMaster
    f.doc.nodes[symText.id] = symText
    f.doc.pages[0].children.push(symMaster.id)
    setSketchNodeBinding(f.doc, symMaster, 'sketchLayerFlags', JSON.stringify({ allowsOverrides: false }))
    const symInstId = insertInstance(f.doc, symMaster.id, f.userPageId, { x: 360, y: 120 })

    // Also test explicit sketchAllowsOverrides: 'false' binding
    const symMaster2 = node('frame', 200, 200, 120, 48)
    symMaster2.component = { variants: {}, properties: {} }
    symMaster2.componentKey = '$root'
    const symText2 = node('text', 8, 8, 90, 24)
    symText2.text = 'LockedOverride2'
    symText2.componentKey = 'sym-text-2'
    symText2.fills = [paint('#112233')]
    symMaster2.children = [symText2.id]
    f.doc.nodes[symMaster2.id] = symMaster2
    f.doc.nodes[symText2.id] = symText2
    f.doc.pages[0].children.push(symMaster2.id)
    setSketchNodeBinding(f.doc, symMaster2, 'sketchAllowsOverrides', 'false')
    const symInst2Id = insertInstance(f.doc, symMaster2.id, f.userPageId, { x: 360, y: 200 })

    const editor = trackEditor(f.doc)

    // 1. External library page node
    editor.set({ page: f.libPageId, selection: [f.libExtraChild.id] })
    const libFill = editor.state.doc.nodes[f.libExtraChild.id].fills[0]
    expect(ColorEditSession.open(editor, { kind: 'solid-fill', nodeId: f.libExtraChild.id, fillId: libFill.id, fillIndex: 0 })).toBeNull()
    expect(editor.state.doc.nodes[f.libExtraChild.id].fills[0].color).toBe('#ff0000')

    // 2. Direct locked rectangle on user page
    editor.set({ page: f.userPageId, selection: [lockedRect.id] })
    const lockedFill = editor.state.doc.nodes[lockedRect.id].fills[0]
    expect(ColorEditSession.open(editor, { kind: 'solid-fill', nodeId: lockedRect.id, fillId: lockedFill.id, fillIndex: 0 })).toBeNull()
    expect(editor.state.doc.nodes[lockedRect.id].fills[0].color).toBe('#222222')

    // 3. allowsOverrides:false (sketchLayerFlags) instance text sublayer
    const gen1 = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === symInstId && n.instanceOrigin.source === symText.id,
    )
    expect(gen1).toBeDefined()
    if (gen1) {
      editor.select([gen1.id])
      expect(ColorEditSession.open(editor, { kind: 'solid-fill', nodeId: gen1.id, fillId: gen1.fills[0].id, fillIndex: 0 })).toBeNull()
      expect(editor.state.doc.nodes[gen1.id].fills[0].color).toBe('#112233')
    }

    // 4. sketchAllowsOverrides: 'false' instance text sublayer
    const gen2 = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === symInst2Id && n.instanceOrigin.source === symText2.id,
    )
    expect(gen2).toBeDefined()
    if (gen2) {
      editor.select([gen2.id])
      expect(ColorEditSession.open(editor, { kind: 'solid-fill', nodeId: gen2.id, fillId: gen2.fills[0].id, fillIndex: 0 })).toBeNull()
      expect(editor.state.doc.nodes[gen2.id].fills[0].color).toBe('#112233')
    }
  })

  test('ColorEditSession.checkpoint() records committed color in recentColorsStore', () => {
    recentColorsStore.clear()
    const doc = blank('Checkpoint Recent')
    const rect = node('rectangle', 0, 0, 80, 60)
    rect.fills = [paint('#123456')]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    const editor = trackEditor(doc)
    editor.select([rect.id])
    const session = ColorEditSession.open(editor, {
      kind: 'solid-fill',
      nodeId: rect.id,
      fillId: rect.fills[0].id,
      fillIndex: 0,
    })
    expect(session).not.toBeNull()
    if (!session) return
    expect(session.update({ color: '#445566' })).toBe('preview')
    expect(session.checkpoint()).toBe(true)
    session.cancel()

    expect(editor.state.doc.nodes[rect.id].fills[0].color).toBe('#445566')
    expect(recentColorsStore.getSnapshot()).toContain('#445566')
  })

  test('selectionGradients keeps rotated gradients and variable-bound gradients in separate rows', () => {
    const doc = blank('Gradients')
    doc.schemaVersion = 6
    const sys = (doc.designSystem = emptySystem())
    sys.collections.c = { name: 'Colors', modes: ['Default'], defaultMode: 'Default' }
    sys.activeModes.c = 'Default'
    sys.variables.v_red = { name: 'Red', kind: 'color', collection: 'c', values: { Default: '#ff0000' } }

    const rotated = node('rectangle', 0, 0, 80, 40)
    rotated.fills = [{
      ...paint('#ff0000', 'linear'),
      angle: 0,
      transform: [0, 1, -1, 0, 1, 0],
      stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
    }]

    const bound = node('rectangle', 100, 0, 80, 40)
    bound.fills = [{
      ...paint('#ff0000', 'linear'),
      angle: 0,
      stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
    }]
    bound.bindings = { 'fills.0.stops.0.color': 'v_red' }

    doc.nodes = { [rotated.id]: rotated, [bound.id]: bound }
    doc.pages[0].children = [rotated.id, bound.id]

    const rows = selectionGradients(doc, [rotated.id, bound.id])
    expect(rows).toHaveLength(2)
    expect(rows.map(row => row.uses.map(u => u.linked))).toEqual([[false], [true]])
  })

  test('resetSelectionColorOverrides and replaceSelectionColor(detach=true) handle sketchTextStyleOverridden text layers and instance sublayers', () => {
    const doc = blank('Overridden Text Style')
    doc.schemaVersion = 42
    const sys = (doc.designSystem = emptySystem())
    sys.styles.ts1 = {
      name: 'Body',
      kind: 'text',
      value: { ...defaultTextStyle(), fontSize: 18, color: '#112233', includeColor: true },
    }

    // 1. Standalone overridden text layer -> resetSelectionColorOverrides restores #112233
    const txt = node('text', 0, 0, 120, 30)
    txt.text = 'Hello'
    txt.fontSize = 24
    txt.textStyle = { ...defaultTextStyle(), weight: 700 }
    txt.fills = [paint('#ff00ff')]
    txt.styleRefs = { textStyle: 'ts1' }
    txt.sketchTextStyleOverridden = true

    // 2. Component master with sketchTextStyleOverridden text sublayer + instance
    const master = node('frame', 0, 60, 140, 48)
    master.component = { variants: {}, properties: {} }
    master.componentKey = '$root'
    const masterTxt = node('text', 8, 8, 120, 30)
    masterTxt.text = 'Label'
    masterTxt.componentKey = 'lbl'
    masterTxt.fontSize = 26
    masterTxt.textStyle = { ...defaultTextStyle(), weight: 700 }
    masterTxt.fills = [paint('#ff00ff')]
    masterTxt.styleRefs = { textStyle: 'ts1' }
    masterTxt.sketchTextStyleOverridden = true
    master.children = [masterTxt.id]

    doc.nodes = { [txt.id]: txt, [master.id]: master, [masterTxt.id]: masterTxt }
    doc.pages[0].children = [txt.id, master.id]
    const instId = insertInstance(doc, master.id, doc.pages[0].id, { x: 200, y: 60 })

    // Reset color on standalone overridden text
    const resetDoc = structuredClone(doc)
    resetSelectionColorOverrides(resetDoc, resetDoc.nodes[txt.id], [
      { id: txt.id, path: 'fills.0.color', field: 'fills', linked: true, textColorStyleId: 'ts1' },
    ])
    expect(resetDoc.nodes[txt.id].fills[0].color).toBe('#112233')

    // Also works when uses come from selectionColors() directly
    const resetDoc2 = structuredClone(doc)
    const groups = selectionColors(resetDoc2, [txt.id], { separateStyles: true })
    resetSelectionColorOverrides(resetDoc2, resetDoc2.nodes[txt.id], groups[0].uses)
    expect(resetDoc2.nodes[txt.id].fills[0].color).toBe('#112233')

    // Detach on instance sublayer inheriting sketchTextStyleOverridden: true
    const editor = trackEditor(doc)
    const genBefore = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === instId && n.instanceOrigin.key === 'lbl',
    )
    expect(genBefore).toBeDefined()
    expect(genBefore?.sketchTextStyleOverridden).toBe(true)
    expect(genBefore?.fontSize).toBe(26)
    if (!genBefore) return

    const res = editor.change('detach overridden text style color', draft => {
      const target = draft.nodes[genBefore.id]
      replaceSelectionColor(
        target,
        [{ id: target.id, path: 'fills.0.color', field: 'fills', linked: true, textColorStyleId: 'ts1' }],
        '#00aa88',
        true,
        draft,
      )
    })
    expect(res.status).toBe('committed')
    const ownerAfter = editor.state.doc.nodes[instId]
    const override = ownerAfter.instance?.overrides.lbl as Record<string, unknown> | undefined
    expect(override?.styleRefs).toEqual({})
    expect(override?.textStyle).toBeDefined()
    expect(override?.fontSize).toBe(26)
    expect(override?.sketchTextStyleOverridden).toBeUndefined()
    const genAfter = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === instId && n.instanceOrigin.key === 'lbl',
    )
    expect(genAfter?.styleRefs?.textStyle).toBeUndefined()
    expect(genAfter?.fills[0].color).toBe('#00aa88')
    expect(genAfter?.fontSize).toBe(26)
    expect(genAfter?.textStyle?.weight).toBe(700)
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  })
})

describe('#7507 Sketch send, reparent animation elseIf remap, layer drop, and appendDocument', () => {
  test('sendSketchLayers unbinds affected section width binding and rebases section animations when expanding a section', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Bound Section Send')
    doc.schemaVersion = 42
    const sys = (doc.designSystem = emptySystem())
    sys.collections.size = { name: 'Size', modes: ['Default'], defaultMode: 'Default' }
    sys.activeModes.size = 'Default'
    sys.variables.v_sec_w = { name: 'SecWidth', kind: 'number', collection: 'size', values: { Default: 240 } }
    sys.variables.v_sec_h = { name: 'SecHeight', kind: 'number', collection: 'size', values: { Default: 240 } }

    const sec = node('section', 300, 0, 240, 240)
    sec.name = 'TargetSec'
    sec.bindings = { width: 'v_sec_w', height: 'v_sec_h' }
    const existing = node('frame', 20, 20, 140, 80)
    sec.children = [existing.id]

    const incoming = node('frame', 0, 0, 150, 80)
    incoming.name = 'IncomingArtboard'

    doc.nodes = { [sec.id]: sec, [existing.id]: existing, [incoming.id]: incoming }
    doc.pages[0].children = [incoming.id, sec.id]

    const clip = createClip(doc, doc.pages[0].id, [sec.id])
    doc.animations = [clip]
    recordKeyframe(doc, clip, [sec.id], 500, { kind: 'linear' })

    const editor = trackEditor(doc)
    editor.select([incoming.id])
    const req = sendSelection(editor)
    expect(req).toBeDefined()
    if (!req) return

    const done = sendSketchLayers(editor, req, { id: sec.id })
    expect(done).toBeDefined()

    const secAfter = editor.state.doc.nodes[sec.id]
    expect(secAfter.width).toBeGreaterThan(240)
    expect(secAfter.bindings?.width).toBeUndefined()
    // Unchanged height axis retains its variable binding
    expect(secAfter.bindings?.height).toBe('v_sec_h')
    const secTrack = editor.state.doc.animations?.[0]?.tracks.find(t => t.nodeId === sec.id)
    expect(secTrack?.keyframes[0].value.width).toBe(secAfter.width)
    expect(() => validateDocument(editor.state.doc)).not.toThrow()

    editor.undo()
    expect(editor.state.doc.nodes[sec.id].width).toBe(240)
    expect(editor.state.doc.nodes[sec.id].bindings?.width).toBe('v_sec_w')
  })

  test('reparent-page-migration remaps split animation clipId inside prototype elseIf branches', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('ElseIf Split Remap')
    doc.schemaVersion = 38
    const page1 = doc.pages[0]
    const page2 = { id: uid(), name: 'Page 2', children: [] as string[], background: page1.background }
    doc.pages.push(page2)

    const movingFrame = node('frame', 0, 0, 100, 80)
    const stayingFrame = node('frame', 150, 0, 100, 80)
    doc.nodes = { [movingFrame.id]: movingFrame, [stayingFrame.id]: stayingFrame }
    page1.children = [movingFrame.id, stayingFrame.id]

    const sharedClip = createClip(doc, page1.id, [movingFrame.id, stayingFrame.id])
    sharedClip.name = 'SharedClip'
    doc.animations = [sharedClip]
    doc.prototype = {
      interactions: {
        [movingFrame.id]: [
          {
            trigger: 'click',
            actions: [
              {
                kind: 'if',
                expression: { kind: 'literal', value: false },
                thenActions: [],
                elseIf: [
                  {
                    condition: { kind: 'literal', value: true },
                    actions: [{ kind: 'play-animation', clipId: sharedClip.id }],
                  },
                ],
                elseActions: [],
              },
            ],
          },
        ],
      },
    }

    const editor = trackEditor(doc)
    editor.select([movingFrame.id])
    const req = sendSelection(editor)
    expect(req).toBeDefined()
    if (!req) return

    const done = sendSketchLayers(editor, req, { id: page2.id })
    expect(done).toBeDefined()

    const after = editor.state.doc
    const page2Clip = after.animations?.find(c => c.pageId === page2.id)
    expect(page2Clip).toBeDefined()
    expect(page2Clip?.id).not.toBe(sharedClip.id)
    const ifAction = after.prototype?.interactions[movingFrame.id]?.[0]?.actions[0]
    expect(ifAction?.kind).toBe('if')
    const elseIfClipId = ifAction?.elseIf?.[0]?.actions?.[0]?.clipId
    expect(elseIfClipId).toBe(page2Clip?.id)
    expect(() => validateDocument(after)).not.toThrow()
  })

  test('layerDropPlan, canReparentRoots, pageMoveRoots, and sketchUnionDropOperands reject protected pages', () => {
    const f = protectedPagesFixture()
    const libRect2 = node('rectangle', 260, 0, 40, 40)
    f.doc.nodes[libRect2.id] = libRect2
    f.doc.pages.find(p => p.id === f.libPageId)?.children.push(libRect2.id)

    const editor = trackEditor(f.doc)
    const doc = editor.state.doc
    const parents = editor.parentMap(doc)

    expect(layerDropPlan(doc, f.libPageId, [f.libExtraChild.id], f.libExtraFrame.id, 'below', parents)).toBeUndefined()
    expect(canReparentRoots(doc, f.libPageId, [f.libExtraChild.id], parents)).toBe(false)
    expect(canReparentRoots(doc, f.libExtraFrame.id, [f.userInstHidden.id], parents)).toBe(false)
    expect(canReparentRoots(doc, f.libPageId, [f.userInstHidden.id], parents)).toBe(false)
    expect(pageMoveRoots(doc, f.libPageId, [f.libExtraFrame.id], parents)).toBeUndefined()
    expect(sketchUnionDropOperands(doc, f.libPageId, [f.libExtraChild.id], libRect2.id, parents)).toBeUndefined()

    // Also rejects internal and auxiliary pages.
    expect(canReparentRoots(doc, f.internalPageId, [f.userInstHidden.id], parents)).toBe(false)
    expect(canReparentRoots(doc, f.auxPageId, [f.userInstHidden.id], parents)).toBe(false)
    expect(layerDropPlan(doc, f.auxPageId, [f.auxChild.id], null, 'below', parents)).toBeUndefined()
  })

  test('appendDocument rejects protected target pages and excludes protected source pages from imported groups', () => {
    const targetF = protectedPagesFixture()
    const sourceF = protectedPagesFixture()
    sourceF.doc.name = 'SourceDoc'
    const visibleRect = node('rectangle', 20, 20, 80, 60)
    visibleRect.name = 'VisibleSourceRect'
    sourceF.doc.nodes[visibleRect.id] = visibleRect
    sourceF.doc.pages[0].children.push(visibleRect.id)

    // 1. Target is protected -> throws and leaves target untouched.
    expect(() => appendDocument(structuredClone(targetF.doc), sourceF.doc, targetF.libPageId)).toThrow(/受保护|只读/)
    expect(() => appendDocument(structuredClone(targetF.doc), sourceF.doc, targetF.internalPageId)).toThrow(/受保护|只读/)
    expect(() => appendDocument(structuredClone(targetF.doc), sourceF.doc, targetF.auxPageId)).toThrow(/受保护|只读/)

    // 2. Target is visible user page -> imports ONLY visible source page, NEVER External Library / Internal Canvas / Auxiliary Page.
    const editor = trackEditor(targetF.doc)
    const groups = editor.appendDocument(sourceF.doc)
    expect(groups).toHaveLength(1)
    const after = editor.state.doc
    const names = groups.map(id => after.nodes[id].name)
    expect(names).toEqual(['SourceDoc'])
    expect(names.join(',')).not.toMatch(/External Library|Internal Canvas|Auxiliary Page/)
    expect(() => validateDocument(after)).not.toThrow()
  })
})
