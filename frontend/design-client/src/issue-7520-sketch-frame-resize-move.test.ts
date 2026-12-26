import { afterEach, describe, expect, test } from 'vitest'
import { emptySystem } from './design-system'
import { serializeDocumentJson } from './document-compact-json'
import { Editor } from './engine'
import { validate_document_json } from './generated/design-kernel/design_kernel'
import { worldMatrix } from './geometry'
import { interfacePreference } from './interface-preference'
import {
  blank,
  defaultSizing,
  node,
  uid,
  validateDocument,
  type DesignDocument,
  type DesignNode,
} from './model'
import {
  applySketchFrameContentPatches,
  applySketchFrameResizePatches,
  setSketchFrameAdjustsContent,
  sketchFrameAdjustsContent,
  sketchFrameContentPatches,
} from './sketch-frame-resize'
import {
  moveSketchLayersToFrame,
  sketchFrameMovePlan,
} from './sketch-hierarchy-commands'

const editors: Editor[] = []

afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})

function makeEditor(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function assertWasmValid(doc: DesignDocument) {
  validateDocument(doc)
  validate_document_json(serializeDocumentJson(doc))
}

function addNestedFrameChain(doc: DesignDocument, prefix: string) {
  const outer = node('frame', 0, 0, 260, 200)
  outer.name = `${prefix}Outer`
  const innerGroup = node('group', 20, 20, 140, 100)
  innerGroup.name = `${prefix}InnerGrp`
  const innerLeaf = node('rectangle', 15, 10, 60, 40)
  innerLeaf.name = `${prefix}InnerLeaf`
  innerGroup.children = [innerLeaf.id]
  outer.children = [innerGroup.id]
  doc.nodes[outer.id] = outer
  doc.nodes[innerGroup.id] = innerGroup
  doc.nodes[innerLeaf.id] = innerLeaf
  return { outer, innerGroup, innerLeaf }
}

describe('#7520: Sketch frame resize lock/protected guards & moveSketchLayersToFrame protected-page guards', () => {
  test('#7520-1: sketchFrameContentPatches / applySketchFrameResizePatches / applySketchFrameContentPatches never patch locked or effectively-locked children when resizesContent=false', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Sketch Frame Resize Locked 7520')
    doc.schemaVersion = 42

    const artboard = node('frame', 500, 0, 200, 200)
    artboard.name = 'Artboard'

    const lockedChild = node('rectangle', 20, 20, 100, 100)
    lockedChild.name = 'LockedChild'
    lockedChild.locked = true
    lockedChild.sizing = {
      ...defaultSizing(),
      width: 'relative',
      height: 'relative',
      widthRatio: 0.5,
      heightRatio: 0.5,
    }
    lockedChild.constraints = {
      horizontal: 'end',
      vertical: 'end',
      referenceWidth: 200,
      referenceHeight: 200,
    }

    const unlockedSibling = node('rectangle', 20, 20, 100, 100)
    unlockedSibling.name = 'UnlockedSibling'
    unlockedSibling.sizing = {
      ...defaultSizing(),
      width: 'relative',
      height: 'relative',
      widthRatio: 0.5,
      heightRatio: 0.5,
    }
    unlockedSibling.constraints = {
      horizontal: 'end',
      vertical: 'end',
      referenceWidth: 200,
      referenceHeight: 200,
    }

    const lockedGroup = node('group', 10, 10, 80, 80)
    lockedGroup.name = 'LockedGroup'
    lockedGroup.locked = true
    const scopedInLockedGroup = node('rectangle', 0, 0, 40, 40)
    scopedInLockedGroup.name = 'ScopedInLockedGroup'
    scopedInLockedGroup.constraints = {
      horizontal: 'end',
      vertical: 'stretch',
      frameScoped: true,
      referenceWidth: 200,
      referenceHeight: 200,
    }
    lockedGroup.children = [scopedInLockedGroup.id]

    const unlockedGroup = node('group', 100, 10, 80, 80)
    unlockedGroup.name = 'UnlockedGroup'
    const lockedScopedInUnlockedGroup = node('rectangle', 0, 0, 30, 30)
    lockedScopedInUnlockedGroup.name = 'LockedScopedInUnlockedGroup'
    lockedScopedInUnlockedGroup.locked = true
    lockedScopedInUnlockedGroup.constraints = {
      horizontal: 'end',
      vertical: 'stretch',
      frameScoped: true,
      referenceWidth: 200,
      referenceHeight: 200,
    }
    const unlockedScopedInUnlockedGroup = node('rectangle', 40, 0, 30, 30)
    unlockedScopedInUnlockedGroup.name = 'UnlockedScopedInUnlockedGroup'
    unlockedScopedInUnlockedGroup.constraints = {
      horizontal: 'end',
      vertical: 'stretch',
      frameScoped: true,
      referenceWidth: 200,
      referenceHeight: 200,
    }
    unlockedGroup.children = [lockedScopedInUnlockedGroup.id, unlockedScopedInUnlockedGroup.id]

    artboard.children = [lockedChild.id, unlockedSibling.id, lockedGroup.id, unlockedGroup.id]
    doc.nodes = {
      [artboard.id]: artboard,
      [lockedChild.id]: lockedChild,
      [unlockedSibling.id]: unlockedSibling,
      [lockedGroup.id]: lockedGroup,
      [scopedInLockedGroup.id]: scopedInLockedGroup,
      [unlockedGroup.id]: unlockedGroup,
      [lockedScopedInUnlockedGroup.id]: lockedScopedInUnlockedGroup,
      [unlockedScopedInUnlockedGroup.id]: unlockedScopedInUnlockedGroup,
    }
    doc.pages[0].children = [artboard.id]
    setSketchFrameAdjustsContent(doc, artboard, false)
    expect(sketchFrameAdjustsContent(doc, artboard)).toBe(false)
    assertWasmValid(doc)

    const resizePatch: Partial<DesignNode> = {
      transform: [1, 0, 0, 1, 450, 0],
      width: 400,
      height: 300,
    }

    // 1. sketchFrameContentPatches skips all locked & effectively-locked descendants while compensating unlocked siblings.
    const contentPatches = sketchFrameContentPatches(doc, artboard.id, resizePatch)
    expect(contentPatches).toBeDefined()
    expect(Object.hasOwn(contentPatches!, lockedChild.id)).toBe(false)
    expect(Object.hasOwn(contentPatches!, lockedGroup.id)).toBe(false)
    expect(Object.hasOwn(contentPatches!, scopedInLockedGroup.id)).toBe(false)
    expect(Object.hasOwn(contentPatches!, lockedScopedInUnlockedGroup.id)).toBe(false)

    expect(contentPatches![unlockedSibling.id]?.transform).toEqual([1, 0, 0, 1, 70, 20])
    expect(contentPatches![unlockedSibling.id]?.constraints).toMatchObject({
      horizontal: 'end',
      vertical: 'end',
      referenceWidth: 400,
      referenceHeight: 300,
    })
    expect(contentPatches![unlockedSibling.id]?.sizing?.widthRatio).toBeCloseTo(0.25, 10)
    expect(contentPatches![unlockedSibling.id]?.sizing?.heightRatio).toBeCloseTo(100 / 300, 10)
    expect(contentPatches![unlockedScopedInUnlockedGroup.id]?.constraints).toMatchObject({
      referenceWidth: 400,
      referenceHeight: 300,
    })

    // 2. applySketchFrameResizePatches omits all locked & effectively-locked children from the merged patch map.
    const basePatches: Record<string, Partial<DesignNode>> = { [artboard.id]: resizePatch }
    const merged = applySketchFrameResizePatches(doc, [artboard.id], basePatches)
    expect(Object.hasOwn(merged, lockedChild.id)).toBe(false)
    expect(Object.hasOwn(merged, lockedGroup.id)).toBe(false)
    expect(Object.hasOwn(merged, scopedInLockedGroup.id)).toBe(false)
    expect(Object.hasOwn(merged, lockedScopedInUnlockedGroup.id)).toBe(false)
    expect(merged[unlockedSibling.id]?.transform).toEqual([1, 0, 0, 1, 70, 20])
    expect(merged[unlockedSibling.id]?.sizing?.widthRatio).toBeCloseTo(0.25, 10)

    // 3. applySketchFrameContentPatches leaves locked children completely untouched on the transaction draft.
    const draft = structuredClone(doc)
    const draftArtboard = draft.nodes[artboard.id]
    draftArtboard.transform = [1, 0, 0, 1, 450, 0]
    draftArtboard.width = 400
    draftArtboard.height = 300
    applySketchFrameContentPatches(doc, draft, draftArtboard)

    expect(draft.nodes[lockedChild.id].transform).toEqual([1, 0, 0, 1, 20, 20])
    expect(draft.nodes[lockedChild.id].sizing?.widthRatio).toBe(0.5)
    expect(draft.nodes[lockedChild.id].sizing?.heightRatio).toBe(0.5)
    expect(draft.nodes[lockedChild.id].constraints).toMatchObject({
      horizontal: 'end',
      vertical: 'end',
      referenceWidth: 200,
      referenceHeight: 200,
    })
    expect(draft.nodes[scopedInLockedGroup.id].constraints?.referenceWidth).toBe(200)
    expect(draft.nodes[lockedScopedInUnlockedGroup.id].constraints?.referenceWidth).toBe(200)

    expect(draft.nodes[unlockedSibling.id].transform).toEqual([1, 0, 0, 1, 70, 20])
    expect(draft.nodes[unlockedSibling.id].sizing?.widthRatio).toBeCloseTo(0.25, 10)
    expect(draft.nodes[unlockedSibling.id].constraints?.referenceWidth).toBe(400)
    expect(draft.nodes[unlockedScopedInUnlockedGroup.id].constraints?.referenceWidth).toBe(400)
  })

  test('#7520-2: real WASM Editor commit preserves locked children untouched by sketch-frame-resize while compensating unlocked siblings and blocking locked/protected frames', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('WASM Sketch Frame Resize 7520')
    doc.schemaVersion = 42

    const artboard = node('frame', 500, 0, 200, 200)
    artboard.name = 'Artboard'

    const lockedFixed = node('rectangle', 20, 20, 80, 60)
    lockedFixed.name = 'LockedFixed'
    lockedFixed.locked = true

    const lockedRelative = node('rectangle', 20, 20, 100, 100)
    lockedRelative.name = 'LockedRelative'
    lockedRelative.locked = true
    lockedRelative.sizing = {
      ...defaultSizing(),
      width: 'relative',
      height: 'relative',
      widthRatio: 0.5,
      heightRatio: 0.5,
    }

    const unlockedSibling = node('rectangle', 20, 20, 100, 100)
    unlockedSibling.name = 'UnlockedSibling'
    unlockedSibling.sizing = {
      ...defaultSizing(),
      width: 'relative',
      height: 'relative',
      widthRatio: 0.5,
      heightRatio: 0.5,
    }
    unlockedSibling.constraints = {
      horizontal: 'end',
      vertical: 'end',
      referenceWidth: 200,
      referenceHeight: 200,
    }

    artboard.children = [lockedFixed.id, lockedRelative.id, unlockedSibling.id]

    // Locked frame and frame inside locked ancestor.
    const lockedFrame = node('frame', 0, 300, 200, 200)
    lockedFrame.locked = true
    const lockedFrameChild = node('rectangle', 20, 20, 100, 100)
    lockedFrameChild.constraints = { horizontal: 'end', vertical: 'end', referenceWidth: 200, referenceHeight: 200 }
    lockedFrame.children = [lockedFrameChild.id]

    const lockedAncestor = node('frame', 260, 300, 300, 300)
    lockedAncestor.locked = true
    const nestedArtboard = node('frame', 10, 10, 200, 200)
    const nestedChild = node('rectangle', 20, 20, 100, 100)
    nestedChild.constraints = { horizontal: 'end', vertical: 'end', referenceWidth: 200, referenceHeight: 200 }
    nestedArtboard.children = [nestedChild.id]
    lockedAncestor.children = [nestedArtboard.id]

    // Protected external library page frame with resizesContent=false.
    const system = (doc.designSystem ??= emptySystem())
    const libPageId = uid()
    const libFrame = node('frame', 0, 0, 200, 200)
    const libChild = node('rectangle', 20, 20, 100, 100)
    libChild.constraints = { horizontal: 'end', vertical: 'end', referenceWidth: 200, referenceHeight: 200 }
    libFrame.children = [libChild.id]
    system.libraries['ext-lib-resize'] = {
      name: 'External UI Kit',
      version: 1,
      digest: 'digest-7520-resize',
      pageId: libPageId,
      componentIds: [libFrame.id],
      nodeMap: { [libFrame.id]: libFrame.id },
    }

    doc.nodes = {
      [artboard.id]: artboard,
      [lockedFixed.id]: lockedFixed,
      [lockedRelative.id]: lockedRelative,
      [unlockedSibling.id]: unlockedSibling,
      [lockedFrame.id]: lockedFrame,
      [lockedFrameChild.id]: lockedFrameChild,
      [lockedAncestor.id]: lockedAncestor,
      [nestedArtboard.id]: nestedArtboard,
      [nestedChild.id]: nestedChild,
      [libFrame.id]: libFrame,
      [libChild.id]: libChild,
    }
    doc.pages[0].children = [artboard.id, lockedFrame.id, lockedAncestor.id]
    doc.pages.push({ id: libPageId, name: 'External UI Kit', children: [libFrame.id], background: '#ffffff' })
    setSketchFrameAdjustsContent(doc, artboard, false)
    setSketchFrameAdjustsContent(doc, lockedFrame, false)
    setSketchFrameAdjustsContent(doc, nestedArtboard, false)
    setSketchFrameAdjustsContent(doc, libFrame, false)
    assertWasmValid(doc)

    // Locked frame, effectively-locked frame, and protected-page frame never produce content patches.
    expect(sketchFrameContentPatches(doc, lockedFrame.id, { width: 400, height: 300 })).toBeUndefined()
    expect(sketchFrameContentPatches(doc, nestedArtboard.id, { width: 400, height: 300 })).toBeUndefined()
    expect(sketchFrameContentPatches(doc, libFrame.id, { width: 400, height: 300 })).toBeUndefined()
    const libBase: Record<string, Partial<DesignNode>> = {
      [libFrame.id]: { transform: [1, 0, 0, 1, -50, 0], width: 400, height: 300 },
    }
    expect(applySketchFrameResizePatches(doc, [libFrame.id], libBase)).toBe(libBase)
    const libDraft = structuredClone(doc)
    libDraft.nodes[libFrame.id].width = 400
    applySketchFrameContentPatches(doc, libDraft, libDraft.nodes[libFrame.id])
    expect(libDraft.nodes[libChild.id].constraints?.referenceWidth).toBe(200)

    // Path A: canvas gesture resize (applySketchFrameResizePatches -> preview -> commit).
    const editorA = makeEditor(doc)
    const beforeA = editorA.authoredDocument
    const basePatches: Record<string, Partial<DesignNode>> = {
      [artboard.id]: { transform: [1, 0, 0, 1, 450, 0], width: 400, height: 300 },
    }
    const merged = applySketchFrameResizePatches(editorA.state.doc, [artboard.id], basePatches)
    expect(Object.hasOwn(merged, lockedFixed.id)).toBe(false)
    expect(Object.hasOwn(merged, lockedRelative.id)).toBe(false)
    expect(Object.hasOwn(merged, unlockedSibling.id)).toBe(true)

    editorA.begin('缩放画框')
    editorA.preview(merged)
    expect(editorA.commit()?.status).toBe('committed')
    assertWasmValid(editorA.authoredDocument)

    const afterA = editorA.state.doc
    expect(afterA.nodes[artboard.id].width).toBeCloseTo(400, 4)
    expect(afterA.nodes[artboard.id].height).toBeCloseTo(300, 4)
    expect(afterA.nodes[lockedFixed.id].transform).toEqual([1, 0, 0, 1, 20, 20])
    expect(afterA.nodes[lockedFixed.id].width).toBeCloseTo(80, 4)
    expect(afterA.nodes[lockedRelative.id].transform).toEqual([1, 0, 0, 1, 20, 20])
    expect(afterA.nodes[lockedRelative.id].sizing?.widthRatio).toBeCloseTo(0.5, 6)
    expect(afterA.nodes[lockedRelative.id].sizing?.heightRatio).toBeCloseTo(0.5, 6)

    expect(afterA.nodes[unlockedSibling.id].transform).toEqual([1, 0, 0, 1, 70, 20])
    expect(afterA.nodes[unlockedSibling.id].width).toBeCloseTo(100, 4)
    expect(afterA.nodes[unlockedSibling.id].sizing?.widthRatio).toBeCloseTo(0.25, 6)
    expect(afterA.nodes[unlockedSibling.id].sizing?.heightRatio).toBeCloseTo(100 / 300, 6)

    editorA.undo()
    expect(editorA.authoredDocument).toEqual(beforeA)

    // Path B: inspector/keyboard draft path (applySketchFrameContentPatches inside editor.change).
    const editorB = makeEditor(doc)
    const sourceB = editorB.state.doc
    const commitRes = editorB.change('调整画框尺寸', draft => {
      const target = draft.nodes[artboard.id]
      target.transform = [1, 0, 0, 1, 450, 0]
      target.width = 400
      target.height = 300
      applySketchFrameContentPatches(sourceB, draft, target)
    })
    expect(commitRes.status).toBe('committed')
    assertWasmValid(editorB.authoredDocument)

    const afterB = editorB.state.doc
    expect(afterB.nodes[lockedFixed.id].transform).toEqual([1, 0, 0, 1, 20, 20])
    expect(afterB.nodes[lockedRelative.id].transform).toEqual([1, 0, 0, 1, 20, 20])
    expect(afterB.nodes[lockedRelative.id].sizing?.widthRatio).toBeCloseTo(0.5, 6)
    expect(afterB.nodes[unlockedSibling.id].transform).toEqual([1, 0, 0, 1, 70, 20])
    expect(afterB.nodes[unlockedSibling.id].width).toBeCloseTo(100, 4)
    expect(afterB.nodes[unlockedSibling.id].sizing?.widthRatio).toBeCloseTo(0.25, 6)

    // Path C: multi-frame resize skips locked children in frame A while rebasing unlocked siblings across both frames.
    const multiDoc = blank('Multi Frame Locked 7520')
    multiDoc.schemaVersion = 42
    const frameA = node('frame', 0, 0, 200, 200)
    const lockedA = node('rectangle', 20, 20, 100, 100)
    lockedA.locked = true
    lockedA.sizing = { ...defaultSizing(), width: 'relative', height: 'relative', widthRatio: 0.5, heightRatio: 0.5 }
    const openA = node('rectangle', 20, 20, 100, 100)
    openA.sizing = { ...defaultSizing(), width: 'relative', height: 'relative', widthRatio: 0.5, heightRatio: 0.5 }
    openA.constraints = { horizontal: 'end', vertical: 'end', referenceWidth: 200, referenceHeight: 200 }
    frameA.children = [lockedA.id, openA.id]

    const frameB = node('frame', 300, 0, 200, 200)
    const openB = node('rectangle', 40, 40, 100, 80)
    openB.constraints = { horizontal: 'end', vertical: 'end', referenceWidth: 200, referenceHeight: 200 }
    frameB.children = [openB.id]

    multiDoc.nodes = {
      [frameA.id]: frameA,
      [lockedA.id]: lockedA,
      [openA.id]: openA,
      [frameB.id]: frameB,
      [openB.id]: openB,
    }
    multiDoc.pages[0].children = [frameA.id, frameB.id]
    setSketchFrameAdjustsContent(multiDoc, frameA, false)
    setSketchFrameAdjustsContent(multiDoc, frameB, false)
    assertWasmValid(multiDoc)

    const multiMerged = applySketchFrameResizePatches(multiDoc, [frameA.id, frameB.id], {
      [frameA.id]: { transform: [1, 0, 0, 1, 0, 0], width: 400, height: 200 },
      [frameB.id]: { transform: [1, 0, 0, 1, 600, 0], width: 400, height: 200 },
    })
    expect(Object.hasOwn(multiMerged, lockedA.id)).toBe(false)
    expect(multiMerged[openA.id]?.sizing?.widthRatio).toBeCloseTo(0.25, 10)
    expect(multiMerged[openA.id]?.constraints?.referenceWidth).toBe(400)
    expect(multiMerged[openB.id]?.constraints?.referenceWidth).toBe(400)
    expect(multiMerged[openB.id]?.transform).toBeUndefined()
  })

  test('#7520-3: sketchFrameMovePlan & moveSketchLayersToFrame fail closed on external library, internal hidden, Sketch aux pages, library-owned nodes, and readOnly editors', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Protected Move To Frame 7520')
    doc.schemaVersion = 42

    // Regular editable chain on page 0.
    const userChain = addNestedFrameChain(doc, 'User')
    // Library-owned component chain living on page 0 (not on a protected page itself).
    const ownedChain = addNestedFrameChain(doc, 'OwnedLib')
    doc.pages[0].children = [userChain.outer.id, ownedChain.outer.id]

    const system = (doc.designSystem ??= emptySystem())
    const containers = (system.sketchContainers ??= {})

    // 1. External read-only library page: LibOuter -> LibInnerGrp -> LibInnerLeaf.
    const libPageId = uid()
    const libChain = addNestedFrameChain(doc, 'Lib')
    doc.pages.push({ id: libPageId, name: 'External Library', children: [libChain.outer.id], background: '#ffffff' })
    system.libraries['ext-lib-hierarchy'] = {
      name: 'External Library',
      version: 1,
      digest: 'digest-7520-hierarchy',
      pageId: libPageId,
      componentIds: [ownedChain.outer.id],
      nodeMap: { [ownedChain.outer.id]: ownedChain.outer.id },
    }

    // 2. Figma internal hidden page.
    const internalPageId = uid()
    const internalChain = addNestedFrameChain(doc, 'Internal')
    doc.pages.push({ id: internalPageId, name: 'Internal Canvas', children: [internalChain.outer.id], background: '#ffffff' })
    containers.figDocument = { source: 'figma', internalPages: [internalPageId] }

    // 3. Sketch auxiliary page.
    const auxPageId = uid()
    const auxChain = addNestedFrameChain(doc, 'Aux')
    doc.pages.push({ id: auxPageId, name: 'Symbols Aux', children: [auxChain.outer.id], background: '#ffffff' })
    containers.sketchAuxiliaryPages = { [auxPageId]: 'symbols' }

    assertWasmValid(doc)
    const editor = makeEditor(doc)

    // Verify all protected pages fail closed without any mutation or undo entry.
    for (const [pageId, chain] of [
      [libPageId, libChain],
      [internalPageId, internalChain],
      [auxPageId, auxChain],
    ] as const) {
      editor.set({ page: pageId, selection: [chain.innerLeaf.id] })
      const before = editor.authoredDocument
      expect(sketchFrameMovePlan(editor)).toBeUndefined()
      expect(sketchFrameMovePlan(editor, true)).toBeUndefined()
      moveSketchLayersToFrame(editor)
      expect(editor.authoredDocument).toBe(before)
      expect(editor.state.doc.nodes[chain.innerGroup.id].children).toEqual([chain.innerLeaf.id])
      expect(editor.state.doc.nodes[chain.outer.id].children).toEqual([chain.innerGroup.id])
      expect(editor.canUndo).toBe(false)
    }

    // Verify library-owned component subtree on regular user page fails closed.
    editor.set({ page: doc.pages[0].id, selection: [ownedChain.innerLeaf.id] })
    const beforeOwned = editor.authoredDocument
    expect(sketchFrameMovePlan(editor)).toBeUndefined()
    expect(sketchFrameMovePlan(editor, true)).toBeUndefined()
    moveSketchLayersToFrame(editor)
    expect(editor.authoredDocument).toBe(beforeOwned)
    expect(editor.state.doc.nodes[ownedChain.innerGroup.id].children).toEqual([ownedChain.innerLeaf.id])
    expect(editor.state.doc.nodes[ownedChain.outer.id].children).toEqual([ownedChain.innerGroup.id])
    expect(editor.canUndo).toBe(false)

    // Verify readOnly editor fails closed on regular user page.
    editor.set({ page: doc.pages[0].id, selection: [userChain.innerLeaf.id] })
    editor.setMutationRestriction('只读文档', 'file-readonly')
    const beforeReadOnly = editor.authoredDocument
    expect(sketchFrameMovePlan(editor)).toBeUndefined()
    expect(sketchFrameMovePlan(editor, true)).toBeUndefined()
    moveSketchLayersToFrame(editor)
    expect(editor.authoredDocument).toBe(beforeReadOnly)
    expect(editor.state.doc.nodes[userChain.innerGroup.id].children).toEqual([userChain.innerLeaf.id])
    expect(editor.canUndo).toBe(false)
    editor.setMutationRestriction(undefined, 'file-readonly')

    // Positive control: editable user page chain still moves cleanly into outer frame preserving world pose & undo.
    const beforeUser = editor.authoredDocument
    const beforeWorld = worldMatrix(beforeUser, userChain.innerLeaf.id)
    const plan = sketchFrameMovePlan(editor, true)
    expect(plan?.roots).toEqual([userChain.innerLeaf.id])
    expect(plan?.destinations.get(userChain.outer.id)).toEqual([userChain.innerLeaf.id])

    moveSketchLayersToFrame(editor)
    const afterUser = editor.authoredDocument
    expect(afterUser.nodes[userChain.outer.id].children).toEqual([userChain.innerLeaf.id])
    expect(afterUser.nodes[userChain.innerGroup.id]).toBeUndefined()
    expect(worldMatrix(afterUser, userChain.innerLeaf.id)).toEqual(beforeWorld)
    assertWasmValid(afterUser)

    editor.undo()
    expect(editor.authoredDocument).toEqual(beforeUser)
  })
})
