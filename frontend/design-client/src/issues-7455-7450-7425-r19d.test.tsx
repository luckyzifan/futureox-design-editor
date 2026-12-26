import { afterEach, describe, expect, test } from 'vitest'
import { emptySystem, effectiveVariableModesForNode, variableValue } from './design-system'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { kernelLayout } from './kernel/picking'
import {
  blank,
  node,
  paint,
  uid,
  validateDocument,
  type DesignDocument,
  type DesignNode,
} from './model'
import { assignSlot, declareSlot } from './component-slots'
import { insertInstance, stampKeys } from './components'
import { addSketchEffectCommand } from './sketch-effect-command'
import { applySketchCornerCommand, canEditSketchCorners, editSketchCorners } from './sketch-corner-commands'
import {
  canConvertToHotspot,
  canRemovePrototypeLinks,
  canSetPrototypeStart,
  convertSelectionToHotspot,
  removePrototypeLinks,
  setPrototypeStart,
} from './sketch-prototype-actions'
import { canEditSketchOverlayFrame, canEditSketchOverlayLink, setSketchOverlay, sketchOverlay } from './sketch-overlay'
import { isSketchHotspot } from './sketch-hotspot'
import {
  canPopulateSketchDataSelection,
  countBoundSketchDataNodes,
  detachSketchData,
  insertSketchData,
  populateSketchData,
  refreshSketchData,
} from './sketch-data'
import { boardObjects, nextStickyNoteObjects, resizeTable, stepTableCellTextId } from './board-tools'
import {
  canEditBitmapSelection,
  canResizeBitmapToOriginalSize,
  closeBitmapEdit,
  commitEditedBitmapToLayer,
  encodeRgbaToPngDataUrl,
  requestBitmapEdit,
  resizeSelectionToOriginalSize,
} from './bitmap-pixel-edit'
import {
  placeSketchTemplate,
  replaceSketchTemplateWith,
  sketchTemplates,
  sketchTemplateTargetGate,
} from './sketch-templates'
import { initialPrototype, prototypeDocument, prototypeEvent } from './prototype'
import { readSliceIncludedLayerIds, setSliceLayerMode } from './slice-export-layers'
import { setSketchNodeBinding } from './sketch-node-bindings'

function solidPng(width: number, height: number, rgba: [number, number, number, number]): string {
  const buf = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    const o = i * 4
    buf[o] = rgba[0]
    buf[o + 1] = rgba[1]
    buf[o + 2] = rgba[2]
    buf[o + 3] = rgba[3]
  }
  return encodeRgbaToPngDataUrl(buf, width, height)
}

function addProtectedPages(doc: DesignDocument) {
  const system = (doc.designSystem ??= emptySystem())
  const libPageId = uid()
  const internalPageId = uid()
  const auxPageId = uid()
  doc.pages.push(
    { id: libPageId, name: 'External Library', children: [], background: '#ffffff' },
    { id: internalPageId, name: 'Internal Only', children: [], background: '#ffffff' },
    { id: auxPageId, name: 'Symbols Aux', children: [], background: '#ffffff' },
  )
  system.libraries['ext-lib'] = {
    name: 'External Lib',
    version: 1,
    digest: 'd1',
    pageId: libPageId,
    componentIds: [],
    nodeMap: {},
  }
  system.sketchContainers = {
    ...(system.sketchContainers ?? {}),
    figDocument: { source: 'figma', internalPages: [internalPageId] },
    sketchAuxiliaryPages: { [auxPageId]: 'symbols' },
  }
  return { libPageId, internalPageId, auxPageId }
}

function makeReadOnlyEditor(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editor.setMutationRestriction('只读文档不可编辑', 'file-readonly')
  return editor
}

afterEach(() => {
  interfacePreference.reset()
  closeBitmapEdit()
})

// ============================================================================
// #7455 — sketch-effect-command.ts & sketch-corner-commands.ts
// ============================================================================
describe('#7455 Sketch effect command & corner command guards and autoCorners reset', () => {
  test('addSketchEffectCommand blocks readOnly, protected pages, and Figma locked / mixed-locked layers', () => {
    const doc = blank('Effect Guards')
    doc.schemaVersion = 38
    const { libPageId, internalPageId, auxPageId } = addProtectedPages(doc)

    const openRect = node('rectangle', 0, 0, 100, 100)
    const lockedRect = node('rectangle', 120, 0, 100, 100)
    lockedRect.locked = true
    const lockedParent = node('frame', 240, 0, 120, 120)
    lockedParent.locked = true
    const childUnderLocked = node('rectangle', 10, 10, 40, 40)
    lockedParent.children = [childUnderLocked.id]
    doc.nodes[openRect.id] = openRect
    doc.nodes[lockedRect.id] = lockedRect
    doc.nodes[lockedParent.id] = lockedParent
    doc.nodes[childUnderLocked.id] = childUnderLocked
    doc.pages[0].children = [openRect.id, lockedRect.id, lockedParent.id]

    const libRect = node('rectangle', 0, 0, 80, 80)
    const intRect = node('rectangle', 0, 0, 80, 80)
    const auxRect = node('rectangle', 0, 0, 80, 80)
    doc.nodes[libRect.id] = libRect
    doc.nodes[intRect.id] = intRect
    doc.nodes[auxRect.id] = auxRect
    doc.pages.find(p => p.id === libPageId)?.children.push(libRect.id)
    doc.pages.find(p => p.id === internalPageId)?.children.push(intRect.id)
    doc.pages.find(p => p.id === auxPageId)?.children.push(auxRect.id)

    // 1. Read-only editor rejects in both Figma and Sketch modes.
    const roEditor = makeReadOnlyEditor(structuredClone(doc))
    try {
      for (const mode of ['figma', 'sketch'] as const) {
        interfacePreference.set({ uiMode: mode })
        addSketchEffectCommand(roEditor, [openRect.id], 'sketch-add-layer-blur')
        addSketchEffectCommand(roEditor, [openRect.id], 'sketch-add-glass')
        expect(roEditor.state.doc.nodes[openRect.id].effects).toHaveLength(0)
      }
    } finally {
      roEditor.dispose()
    }

    // 2. Editable editor: protected pages & Figma locked/mixed-locked selections rejected atomically.
    const editor = new Editor(doc)
    try {
      interfacePreference.set({ uiMode: 'figma' })

      // Figma mode locked layer & descendant of locked ancestor & mixed locked+unlocked selection.
      addSketchEffectCommand(editor, [lockedRect.id], 'sketch-add-layer-blur')
      expect(editor.state.doc.nodes[lockedRect.id].effects).toHaveLength(0)

      addSketchEffectCommand(editor, [childUnderLocked.id], 'sketch-add-background-blur')
      expect(editor.state.doc.nodes[childUnderLocked.id].effects).toHaveLength(0)

      addSketchEffectCommand(editor, [lockedRect.id, openRect.id], 'sketch-add-layer-blur')
      expect(editor.state.doc.nodes[lockedRect.id].effects).toHaveLength(0)
      expect(editor.state.doc.nodes[openRect.id].effects).toHaveLength(0)

      // Protected pages rejected even when activated or targeted directly.
      for (const [pageId, nodeId] of [
        [libPageId, libRect.id],
        [internalPageId, intRect.id],
        [auxPageId, auxRect.id],
      ] as const) {
        editor.set({ page: pageId, selection: [nodeId] })
        addSketchEffectCommand(editor, [nodeId], 'sketch-add-layer-blur')
        expect(editor.state.doc.nodes[nodeId].effects).toHaveLength(0)
      }

      // Positive control on normal editable page succeeds.
      editor.set({ page: doc.pages[0].id, selection: [openRect.id] })
      addSketchEffectCommand(editor, [openRect.id], 'sketch-add-layer-blur')
      expect(editor.state.doc.nodes[openRect.id].effects).toHaveLength(1)
      expect(() => validateDocument(editor.state.doc)).not.toThrow()
    } finally {
      editor.dispose()
    }
  })

  test('canEditSketchCorners / editSketchCorners reject protected pages and clear autoCorners on explicit corner styles', () => {
    const doc = blank('Corner Guards')
    doc.schemaVersion = 38
    const { libPageId, internalPageId, auxPageId } = addProtectedPages(doc)

    const parent = node('frame', 0, 0, 300, 200)
    parent.radii = [32, 32, 32, 32]
    const child = node('rectangle', 16, 16, 268, 168)
    child.autoCorners = true
    parent.children = [child.id]
    const box = node('rectangle', 340, 0, 120, 80)
    box.radii = [12, 12, 12, 12]
    box.autoCorners = true
    doc.nodes[parent.id] = parent
    doc.nodes[child.id] = child
    doc.nodes[box.id] = box
    doc.pages[0].children = [parent.id, box.id]

    const libRect = node('rectangle', 0, 0, 100, 80)
    const intRect = node('rectangle', 0, 0, 100, 80)
    const auxRect = node('rectangle', 0, 0, 100, 80)
    doc.nodes[libRect.id] = libRect
    doc.nodes[intRect.id] = intRect
    doc.nodes[auxRect.id] = auxRect
    doc.pages.find(p => p.id === libPageId)?.children.push(libRect.id)
    doc.pages.find(p => p.id === internalPageId)?.children.push(intRect.id)
    doc.pages.find(p => p.id === auxPageId)?.children.push(auxRect.id)

    const editor = new Editor(doc)
    try {
      // Protected pages must fail closed.
      for (const [pageId, nodeId] of [
        [libPageId, libRect.id],
        [internalPageId, intRect.id],
        [auxPageId, auxRect.id],
      ] as const) {
        editor.set({ page: pageId, selection: [nodeId] })
        expect(canEditSketchCorners(editor)).toBe(false)
        expect(editSketchCorners(editor, 'sketch-corners-angled')).toBe(false)
        expect(editor.state.doc.nodes[nodeId].cornerStyle).toBeUndefined()
      }

      // Switching away from Auto clears autoCorners across all 5 explicit style commands.
      editor.set({ page: doc.pages[0].id, selection: [box.id] })
      expect(editSketchCorners(editor, 'sketch-corners-angled')).toBe(true)
      expect(editor.state.doc.nodes[box.id].autoCorners).toBeUndefined()
      expect(editor.state.doc.nodes[box.id].cornerStyle).toBe('angled')

      expect(editSketchCorners(editor, 'sketch-corners-auto')).toBe(true)
      expect(editor.state.doc.nodes[box.id].autoCorners).toBe(true)
      expect(editSketchCorners(editor, 'sketch-corners-smooth')).toBe(true)
      expect(editor.state.doc.nodes[box.id].autoCorners).toBeUndefined()
      expect(editor.state.doc.nodes[box.id].smoothing).toBeCloseTo(0.6, 6)

      // Pure helper check on all 5 explicit non-auto commands.
      for (const cmd of [
        'sketch-corners-rounded',
        'sketch-corners-smooth',
        'sketch-corners-angled',
        'sketch-corners-inside-square',
        'sketch-corners-inside-arc',
      ] as const) {
        const scratch = node('rectangle', 0, 0, 80, 80)
        scratch.autoCorners = true
        expect(applySketchCornerCommand(scratch, cmd)).toBe(true)
        expect(scratch.autoCorners).toBeUndefined()
      }

      // Concentric child switched to Angled keeps cornerStyle='angled' past layout resolve_auto_corners.
      editor.select([child.id])
      expect(editSketchCorners(editor, 'sketch-corners-angled')).toBe(true)
      expect(editor.state.doc.nodes[child.id].autoCorners).toBeUndefined()
      expect(editor.state.doc.nodes[child.id].cornerStyle).toBe('angled')
      expect(() => validateDocument(editor.state.doc)).not.toThrow()
    } finally {
      editor.dispose()
    }
  })
})

// ============================================================================
// #7454 — sketch-prototype-actions.ts, sketch-overlay.ts, sketch-hotspot.ts
// ============================================================================
describe('#7454 Sketch prototype actions, overlay protected-page guards, atomic locks, and hotspot cleanup', () => {
  test('readOnly and protected pages block start, removeLinks, convertHotspot, and overlay edits', () => {
    const doc = blank('Proto Guards')
    doc.schemaVersion = 39
    const { libPageId, internalPageId, auxPageId } = addProtectedPages(doc)

    const screenA = node('frame', 0, 0, 320, 640)
    const screenB = node('frame', 360, 0, 320, 640)
    const btn = node('rectangle', 20, 20, 100, 40)
    screenA.children = [btn.id]
    doc.nodes[screenA.id] = screenA
    doc.nodes[screenB.id] = screenB
    doc.nodes[btn.id] = btn
    doc.pages[0].children = [screenA.id, screenB.id]
    doc.prototype = {
      interactions: {
        [btn.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: screenB.id }] }],
      },
    }

    const libFrame = node('frame', 0, 0, 200, 200)
    const libBtn = node('rectangle', 10, 10, 60, 30)
    libFrame.children = [libBtn.id]
    const intFrame = node('frame', 0, 0, 200, 200)
    const auxFrame = node('frame', 0, 0, 200, 200)
    doc.nodes[libFrame.id] = libFrame
    doc.nodes[libBtn.id] = libBtn
    doc.nodes[intFrame.id] = intFrame
    doc.nodes[auxFrame.id] = auxFrame
    doc.pages.find(p => p.id === libPageId)?.children.push(libFrame.id)
    doc.pages.find(p => p.id === internalPageId)?.children.push(intFrame.id)
    doc.pages.find(p => p.id === auxPageId)?.children.push(auxFrame.id)

    // 1. Read-only editor rejects all prototype actions.
    const roEditor = makeReadOnlyEditor(structuredClone(doc))
    try {
      roEditor.select([screenA.id])
      expect(canSetPrototypeStart(roEditor)).toBe(false)
      expect(setPrototypeStart(roEditor)).toBe(false)
      expect(roEditor.state.doc.prototype?.startNode).toBeUndefined()

      roEditor.select([btn.id])
      expect(canRemovePrototypeLinks(roEditor)).toBe(false)
      expect(removePrototypeLinks(roEditor)).toBe(false)
      expect(roEditor.state.doc.prototype?.interactions[btn.id]).toHaveLength(1)

      expect(canConvertToHotspot(roEditor)).toBe(false)
      expect(convertSelectionToHotspot(roEditor)).toBe(false)
      expect(isSketchHotspot(roEditor.state.doc, roEditor.state.doc.nodes[btn.id])).toBe(false)
    } finally {
      roEditor.dispose()
    }

    // 2. Protected pages reject start, overlay, and hotspot conversion.
    const editor = new Editor(doc)
    try {
      for (const [pageId, frameId] of [
        [libPageId, libFrame.id],
        [internalPageId, intFrame.id],
        [auxPageId, auxFrame.id],
      ] as const) {
        editor.set({ page: pageId, selection: [frameId] })
        expect(canSetPrototypeStart(editor)).toBe(false)
        expect(setPrototypeStart(editor)).toBe(false)
        expect(canEditSketchOverlayFrame(editor.state.doc, editor.state.doc.nodes[frameId])).toBe(false)
        const overlayDraft = structuredClone(editor.state.doc)
        setSketchOverlay(overlayDraft, frameId, 0)
        expect(sketchOverlay(overlayDraft, overlayDraft.nodes[frameId])).toBeUndefined()
      }
      expect(canEditSketchOverlayLink(editor.state.doc, editor.state.doc.nodes[libBtn.id])).toBe(false)
      editor.set({ page: libPageId, selection: [libBtn.id] })
      expect(canConvertToHotspot(editor)).toBe(false)
      expect(convertSelectionToHotspot(editor)).toBe(false)
    } finally {
      editor.dispose()
    }
  })

  test('mixed locked + unlocked selections reject removePrototypeLinks and convertSelectionToHotspot atomically', () => {
    const doc = blank('Atomic Lock Proto')
    doc.schemaVersion = 39
    const home = node('frame', 0, 0, 320, 640)
    const dest = node('frame', 360, 0, 320, 640)
    const lockedBtn = node('rectangle', 20, 20, 80, 40)
    lockedBtn.locked = true
    const openBtn = node('rectangle', 20, 80, 80, 40)
    home.children = [lockedBtn.id, openBtn.id]
    doc.nodes = { [home.id]: home, [dest.id]: dest, [lockedBtn.id]: lockedBtn, [openBtn.id]: openBtn }
    doc.pages[0].children = [home.id, dest.id]
    doc.prototype = {
      startNode: home.id,
      interactions: {
        [lockedBtn.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: dest.id }] }],
        [openBtn.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: dest.id }] }],
      },
    }

    const editor = new Editor(doc)
    try {
      editor.select([lockedBtn.id, openBtn.id])
      expect(canRemovePrototypeLinks(editor)).toBe(false)
      expect(removePrototypeLinks(editor)).toBe(false)
      expect(editor.state.doc.prototype?.interactions[lockedBtn.id]).toHaveLength(1)
      expect(editor.state.doc.prototype?.interactions[openBtn.id]).toHaveLength(1)

      expect(canConvertToHotspot(editor)).toBe(false)
      expect(convertSelectionToHotspot(editor)).toBe(false)
      expect(isSketchHotspot(editor.state.doc, editor.state.doc.nodes[lockedBtn.id])).toBe(false)
      expect(isSketchHotspot(editor.state.doc, editor.state.doc.nodes[openBtn.id])).toBe(false)
    } finally {
      editor.dispose()
    }
  })

  test('converting a group to a hotspot cleans slice includedLayerIds and migrates review anchors', () => {
    const doc = blank('Hotspot Cleanup')
    doc.schemaVersion = 39
    const group = node('group', 40, 50, 120, 60)
    const child = node('rectangle', 10, 15, 40, 30)
    const other = node('rectangle', 200, 50, 50, 50)
    const slice = node('slice', 0, 0, 300, 200)
    group.children = [child.id]
    doc.nodes = { [group.id]: group, [child.id]: child, [other.id]: other, [slice.id]: slice }
    doc.pages[0].children = [group.id, other.id, slice.id]
    setSketchNodeBinding(doc, child, 'sketchObjectId', 'UUID-CHILD-HS')
    setSliceLayerMode(doc, slice, 2, [child.id, 'UUID-CHILD-HS', other.id])
    doc.reviews = [
      {
        id: 'rev-child-comment',
        pageId: doc.pages[0].id,
        nodeId: child.id,
        kind: 'comment',
        resolved: false,
        position: { x: 5, y: 6 },
        messages: [{ id: 'm1', author: 'Designer', text: 'Pin on child', createdAt: 1 }],
      },
      {
        id: 'rev-child-ann',
        pageId: doc.pages[0].id,
        nodeId: child.id,
        kind: 'annotation',
        resolved: false,
        position: { x: 2, y: 3 },
        messages: [{ id: 'm2', author: 'Designer', text: 'Annotation on child', createdAt: 2 }],
      },
      {
        id: 'rev-group',
        pageId: doc.pages[0].id,
        nodeId: group.id,
        kind: 'comment',
        resolved: false,
        position: { x: 12, y: 14 },
        messages: [{ id: 'm3', author: 'Designer', text: 'Pin on group', createdAt: 3 }],
      },
    ]

    const editor = new Editor(doc)
    try {
      editor.select([group.id])
      expect(convertSelectionToHotspot(editor)).toBe(true)
      const after = editor.state.doc
      expect(after.nodes[child.id]).toBeUndefined()
      expect(isSketchHotspot(after, after.nodes[group.id])).toBe(true)

      const included = readSliceIncludedLayerIds(after, after.nodes[slice.id])
      expect(included).toEqual([other.id])

      const commentReview = after.reviews?.find(r => r.id === 'rev-child-comment')
      expect(commentReview?.nodeId).toBe(group.id)
      expect(commentReview?.position).toEqual({ x: 15, y: 21 })
      const annReview = after.reviews?.find(r => r.id === 'rev-child-ann')
      expect(annReview?.nodeId).toBe(group.id)
      expect(after.reviews?.find(r => r.id === 'rev-group')?.nodeId).toBe(group.id)
      expect(() => validateDocument(after)).not.toThrow()

      editor.undo()
      expect(editor.state.doc.nodes[child.id]).toBeDefined()
      expect(readSliceIncludedLayerIds(editor.state.doc, editor.state.doc.nodes[slice.id])).toContain(child.id)
      expect(editor.state.doc.reviews?.find(r => r.id === 'rev-child-comment')?.nodeId).toBe(child.id)
    } finally {
      editor.dispose()
    }
  })
})

// ============================================================================
// #7453 — sketch-data.ts
// ============================================================================
describe('#7453 Sketch Data protected-page isolation, readOnly/lock atomicity, and Figma fill style detach', () => {
  test('countBoundSketchDataNodes excludes protected pages; write operations reject readOnly, protected pages, and mixed locked selections', () => {
    const doc = blank('Sketch Data Guards')
    doc.schemaVersion = 38
    const { libPageId, internalPageId, auxPageId } = addProtectedPages(doc)

    const openText = node('text', 0, 0, 120, 24)
    openText.text = 'Open Original'
    openText.sketchData = { datasetId: 'builtin-names', order: 'sequential', cursor: 0 }
    const lockedText = node('text', 0, 40, 120, 24)
    lockedText.text = 'Keep Locked'
    lockedText.locked = true
    lockedText.sketchData = { datasetId: 'builtin-names', order: 'sequential', cursor: 0 }
    doc.nodes[openText.id] = openText
    doc.nodes[lockedText.id] = lockedText
    doc.pages[0].children = [openText.id, lockedText.id]

    const libText = node('text', 0, 0, 120, 24)
    libText.text = 'Lib Label'
    libText.sketchData = { datasetId: 'builtin-names', order: 'sequential', cursor: 0 }
    const intText = node('text', 0, 0, 120, 24)
    intText.text = 'Internal Label'
    intText.sketchData = { datasetId: 'builtin-names', order: 'sequential', cursor: 0 }
    const auxText = node('text', 0, 0, 120, 24)
    auxText.text = 'Aux Label'
    auxText.sketchData = { datasetId: 'builtin-names', order: 'sequential', cursor: 0 }
    doc.nodes[libText.id] = libText
    doc.nodes[intText.id] = intText
    doc.nodes[auxText.id] = auxText
    doc.pages.find(p => p.id === libPageId)?.children.push(libText.id)
    doc.pages.find(p => p.id === internalPageId)?.children.push(intText.id)
    doc.pages.find(p => p.id === auxPageId)?.children.push(auxText.id)

    // 1. countBoundSketchDataNodes ignores external library, internal, and auxiliary pages.
    expect(countBoundSketchDataNodes(doc)).toBe(2)
    expect(countBoundSketchDataNodes(doc, [openText.id, libText.id, intText.id, auxText.id])).toBe(1)

    // 2. Read-only editor blocks populate, insert, detach, refresh.
    const roEditor = makeReadOnlyEditor(structuredClone(doc))
    try {
      roEditor.select([openText.id])
      expect(canPopulateSketchDataSelection(roEditor)).toBe(false)
      expect(() => populateSketchData(roEditor, { datasetId: 'builtin-names' })).toThrow()
      expect(() => insertSketchData(roEditor, { datasetId: 'builtin-names' })).toThrow()
      expect(() => detachSketchData(roEditor)).toThrow()
      expect(() => refreshSketchData(roEditor)).toThrow()
      expect(roEditor.state.doc.nodes[openText.id].text).toBe('Open Original')
    } finally {
      roEditor.dispose()
    }

    // 3. Protected pages and mixed locked+unlocked selections fail closed atomically.
    const editor = new Editor(doc)
    try {
      editor.set({ page: libPageId, selection: [libText.id] })
      expect(canPopulateSketchDataSelection(editor)).toBe(false)
      expect(() => populateSketchData(editor, { datasetId: 'builtin-names' })).toThrow()
      expect(() => insertSketchData(editor, { datasetId: 'builtin-names' })).toThrow()
      expect(() => detachSketchData(editor)).toThrow()
      expect(() => refreshSketchData(editor)).toThrow()
      expect(editor.state.doc.nodes[libText.id].text).toBe('Lib Label')
      expect(editor.state.doc.nodes[libText.id].sketchData).toBeDefined()

      editor.set({ page: doc.pages[0].id, selection: [lockedText.id, openText.id] })
      expect(canPopulateSketchDataSelection(editor)).toBe(false)
      expect(() => populateSketchData(editor, { datasetId: 'builtin-names' })).toThrow()
      expect(() => detachSketchData(editor)).toThrow()
      expect(() => refreshSketchData(editor)).toThrow()
      expect(editor.state.doc.nodes[lockedText.id].text).toBe('Keep Locked')
      expect(editor.state.doc.nodes[openText.id].text).toBe('Open Original')
      expect(editor.state.doc.nodes[openText.id].sketchData).toBeDefined()
    } finally {
      editor.dispose()
    }
  })

  test('Figma mode image fill on a styleRefs.fills layer replaces fill, detaches fill style, and avoids sketchLayerStyleOverridden', () => {
    const doc = blank('Figma Fill Style Data')
    doc.schemaVersion = 38
    const sys = (doc.designSystem = emptySystem())
    sys.styles['fill-brand'] = { name: 'Brand Blue', kind: 'paint', value: [paint('#3b82f6')] }

    const figmaBox = node('rectangle', 0, 0, 100, 100)
    figmaBox.fills = [paint('#3b82f6')]
    figmaBox.styleRefs = { fills: 'fill-brand' }
    const sketchBox = node('rectangle', 140, 0, 100, 100)
    sketchBox.fills = [paint('#3b82f6')]
    sketchBox.styleRefs = { fills: 'fill-brand' }
    doc.nodes[figmaBox.id] = figmaBox
    doc.nodes[sketchBox.id] = sketchBox
    doc.pages[0].children = [figmaBox.id, sketchBox.id]

    const editor = new Editor(doc)
    try {
      // Figma mode: single image fill, detached styleRefs.fills, no sketchLayerStyleOverridden.
      interfacePreference.set({ uiMode: 'figma' })
      populateSketchData(editor, { datasetId: 'builtin-avatars', targetIds: [figmaBox.id] })
      const afterFigma = editor.state.doc.nodes[figmaBox.id]
      expect(afterFigma.fills).toHaveLength(1)
      expect(afterFigma.fills[0].kind).toBe('image')
      expect(afterFigma.styleRefs?.fills).toBeUndefined()
      expect(afterFigma.styleRefs).toBeUndefined()
      expect(afterFigma.sketchLayerStyleOverridden).toBeUndefined()

      // Sketch mode: preserves styleRefs.fills and marks sketchLayerStyleOverridden.
      interfacePreference.set({ uiMode: 'sketch' })
      populateSketchData(editor, { datasetId: 'builtin-avatars', targetIds: [sketchBox.id] })
      const afterSketch = editor.state.doc.nodes[sketchBox.id]
      expect(afterSketch.styleRefs?.fills).toBe('fill-brand')
      expect(afterSketch.sketchLayerStyleOverridden).toBe(true)
      expect(() => validateDocument(editor.state.doc)).not.toThrow()
    } finally {
      editor.dispose()
    }
  })
})

// ============================================================================
// #7452 — board-tools.ts
// ============================================================================
describe('#7452 Board table guards, locked cell shrink atomicity, slice cleanup, and sticky variableModes', () => {
  test('resizeTable and stepTableCellTextId reject readOnly, protected pages, and shrinking over locked cells; shrinking cleans slices', () => {
    const doc = blank('Board Table Guards')
    doc.schemaVersion = 39
    const { libPageId } = addProtectedPages(doc)

    const built = boardObjects('table', { x: 0, y: 0, width: 480, height: 192 }, 'en', { rows: 3, columns: 3 })
    for (const n of built.nodes) doc.nodes[n.id] = n
    doc.pages[0].children.push(built.root)

    const libTable = boardObjects('table', { x: 0, y: 0, width: 320, height: 128 }, 'en', { rows: 2, columns: 2 })
    for (const n of libTable.nodes) doc.nodes[n.id] = n
    doc.pages.find(p => p.id === libPageId)?.children.push(libTable.root)

    const tableRoot = doc.nodes[built.root]
    const lastCell = doc.nodes[tableRoot.children[tableRoot.children.length - 1]]
    const lastCellTextId = lastCell.children[0]

    // 1. Read-only editor blocks resizeTable AND Tab-overflow stepTableCellTextId.
    const roEditor = makeReadOnlyEditor(structuredClone(doc))
    try {
      resizeTable(roEditor, built.root, 4, 3)
      expect(roEditor.state.doc.nodes[built.root].board?.rows).toBe(3)
      const stepped = stepTableCellTextId(roEditor, lastCellTextId, 1)
      expect(stepped).toBeNull()
      expect(roEditor.state.doc.nodes[built.root].board?.rows).toBe(3)
    } finally {
      roEditor.dispose()
    }

    // 2. External read-only library page rejects resizeTable and stepTableCellTextId.
    const editor = new Editor(doc)
    try {
      const libRoot = editor.state.doc.nodes[libTable.root]
      const libLastTextId = editor.state.doc.nodes[libRoot.children[libRoot.children.length - 1]].children[0]
      editor.set({ page: libPageId, selection: [libTable.root] })
      resizeTable(editor, libTable.root, 3, 2)
      expect(editor.state.doc.nodes[libTable.root].board?.rows).toBe(2)
      expect(stepTableCellTextId(editor, libLastTextId, 1)).toBeNull()
      expect(editor.state.doc.nodes[libTable.root].board?.rows).toBe(2)

      // 3. Shrinking 3x3 -> 2x2 with a locked cell in the dropped row/column rejects atomically.
      editor.set({ page: doc.pages[0].id, selection: [built.root] })
      const droppedCellId = editor.state.doc.nodes[built.root].children[8] // row 2, col 2
      const keptCellId = editor.state.doc.nodes[built.root].children[0] // row 0, col 0
      editor.update([droppedCellId], n => { n.locked = true }, 'Lock cell')
      resizeTable(editor, built.root, 2, 2)
      expect(editor.state.doc.nodes[built.root].board?.rows).toBe(3)
      expect(editor.state.doc.nodes[built.root].board?.columns).toBe(3)
      expect(editor.state.doc.nodes[droppedCellId]).toBeDefined()

      // 4. Unlocking and shrinking 3x3 -> 2x2 prunes deleted cells from Sketch slice includedLayerIds.
      editor.update([droppedCellId], { locked: false }, '切换锁定')
      const slice = node('slice', 0, 0, 500, 300)
      editor.change('Add slice', draft => {
        draft.nodes[slice.id] = slice
        draft.pages[0].children.push(slice.id)
        setSliceLayerMode(draft, slice, 2, [keptCellId, droppedCellId])
      })
      resizeTable(editor, built.root, 2, 2)
      expect(editor.state.doc.nodes[built.root].board?.rows).toBe(2)
      expect(editor.state.doc.nodes[droppedCellId]).toBeUndefined()
      expect(readSliceIncludedLayerIds(editor.state.doc, editor.state.doc.nodes[slice.id])).toEqual([keptCellId])
      expect(() => validateDocument(editor.state.doc)).not.toThrow()
    } finally {
      editor.dispose()
    }
  })

  test('nextStickyNoteObjects preserves root.variableModes alongside fill bindings', () => {
    const sticky = boardObjects('sticky', { x: 20, y: 30, width: 240, height: 240 }, 'en')
    const root = sticky.nodes.find(n => n.id === sticky.root) as DesignNode
    root.bindings = { 'fills.0.color': 'var_sticky' }
    root.variableModes = { 'col-theme': 'Dark' }

    const next = nextStickyNoteObjects(root, 'en')
    const nextRoot = next.nodes.find(n => n.id === next.root) as DesignNode
    expect(nextRoot.bindings).toEqual({ 'fills.0.color': 'var_sticky' })
    expect(nextRoot.variableModes).toEqual({ 'col-theme': 'Dark' })
    // Cloned independently so mutating original does not mutate sibling.
    root.variableModes['col-theme'] = 'Light'
    expect(nextRoot.variableModes).toEqual({ 'col-theme': 'Dark' })
  })
})

// ============================================================================
// #7451 — bitmap-pixel-edit.ts
// ============================================================================
describe('#7451 Bitmap original-size reset & pixel crop guards, atomic locks, animation rebase, and child offset compensation', () => {
  test('protected pages and mixed locked+unlocked selections fail closed across all bitmap edit APIs', async () => {
    const png100x80 = solidPng(100, 80, [40, 120, 240, 255])
    const png50x40 = solidPng(50, 40, [40, 120, 240, 255])
    const doc = blank('Bitmap Guards')
    doc.schemaVersion = 38
    const { libPageId, internalPageId, auxPageId } = addProtectedPages(doc)

    const makeImg = (x: number, y: number, w: number, h: number, locked = false) => {
      const r = node('rectangle', x, y, w, h)
      r.locked = locked
      const p = paint('#ffffff', 'image')
      p.image = png100x80
      p.fit = 'cover'
      r.fills = [p]
      return { node: r, paintId: p.id }
    }

    const lockedImg = makeImg(0, 0, 40, 40, true)
    const openImg = makeImg(60, 0, 40, 40, false)
    doc.nodes[lockedImg.node.id] = lockedImg.node
    doc.nodes[openImg.node.id] = openImg.node
    doc.pages[0].children = [lockedImg.node.id, openImg.node.id]

    const libImg = makeImg(0, 0, 40, 40)
    const intImg = makeImg(0, 0, 40, 40)
    const auxImg = makeImg(0, 0, 40, 40)
    doc.nodes[libImg.node.id] = libImg.node
    doc.nodes[intImg.node.id] = intImg.node
    doc.nodes[auxImg.node.id] = auxImg.node
    doc.pages.find(p => p.id === libPageId)?.children.push(libImg.node.id)
    doc.pages.find(p => p.id === internalPageId)?.children.push(intImg.node.id)
    doc.pages.find(p => p.id === auxPageId)?.children.push(auxImg.node.id)

    const editor = new Editor(doc)
    try {
      // 1. All protected pages block resize, edit, request, and commit.
      for (const [pageId, entry] of [
        [libPageId, libImg],
        [internalPageId, intImg],
        [auxPageId, auxImg],
      ] as const) {
        editor.set({ page: pageId, selection: [entry.node.id] })
        expect(canResizeBitmapToOriginalSize(editor)).toBe(false)
        expect(canEditBitmapSelection(editor)).toBe(false)
        expect(await resizeSelectionToOriginalSize(editor)).toBe(false)
        expect(requestBitmapEdit(editor, entry.node.id, entry.paintId)).toBe(false)
        expect(commitEditedBitmapToLayer(editor, { nodeId: entry.node.id, paintId: entry.paintId }, png50x40, {
          sourceWidth: 100,
          sourceHeight: 80,
          rect: { x: 20, y: 10, width: 50, height: 40 },
        })).toBe(false)
        expect(editor.state.doc.nodes[entry.node.id].width).toBe(40)
        expect(editor.state.doc.nodes[entry.node.id].height).toBe(40)
      }

      // 2. Mixed locked + unlocked selection rejects atomically.
      editor.set({ page: doc.pages[0].id, selection: [lockedImg.node.id, openImg.node.id] })
      expect(canResizeBitmapToOriginalSize(editor)).toBe(false)
      expect(await resizeSelectionToOriginalSize(editor)).toBe(false)
      expect(editor.state.doc.nodes[lockedImg.node.id].width).toBe(40)
      expect(editor.state.doc.nodes[openImg.node.id].width).toBe(40)
    } finally {
      editor.dispose()
    }
  })

  test('resizeSelectionToOriginalSize(center) rebases own animations and compensates child offsets; crop rebases own animations', async () => {
    const png100x80 = solidPng(100, 80, [30, 180, 90, 255])
    const png50x40 = solidPng(50, 40, [220, 80, 60, 255])
    const doc = blank('Bitmap Rebase')
    doc.schemaVersion = 38

    const animFrame = node('frame', 200, 200, 40, 40)
    const frameFill = paint('#ffffff', 'image')
    frameFill.image = png100x80
    frameFill.fit = 'cover'
    animFrame.fills = [frameFill]

    const frameChild = node('rectangle', 10, 10, 16, 16)
    animFrame.children = [frameChild.id]

    const cropBmp = node('rectangle', 100, 300, 100, 80)
    const cropFill = paint('#ffffff', 'image')
    cropFill.image = png100x80
    cropFill.fit = 'stretch'
    cropBmp.fills = [cropFill]

    doc.nodes = { [animFrame.id]: animFrame, [frameChild.id]: frameChild, [cropBmp.id]: cropBmp }
    doc.pages[0].children = [animFrame.id, cropBmp.id]
    doc.animations = [
      {
        id: 'clip-1',
        pageId: doc.pages[0].id,
        name: 'Clip',
        durationMs: 1000,
        delayMs: 0,
        repeat: 'once',
        tracks: [
          {
            nodeId: animFrame.id,
            rotationTurns: 0,
            keyframes: [
              {
                timeMs: 0,
                easing: { kind: 'linear' },
                value: {
                  kind: 'frame',
                  transform: [1, 0, 0, 1, 200, 200],
                  width: 40,
                  height: 40,
                  opacity: 1,
                  radii: [0, 0, 0, 0],
                  smoothing: 0,
                  fills: [{ ...frameFill }],
                  strokes: [],
                  effects: [],
                },
              },
              {
                timeMs: 1000,
                easing: { kind: 'linear' },
                value: {
                  kind: 'frame',
                  transform: [1, 0, 0, 1, 260, 200],
                  width: 40,
                  height: 40,
                  opacity: 1,
                  radii: [0, 0, 0, 0],
                  smoothing: 0,
                  fills: [{ ...frameFill }],
                  strokes: [],
                  effects: [],
                },
              },
            ],
            properties: {
              position: [{ timeMs: 0, easing: { kind: 'linear' }, value: { x: 200, y: 200 } }],
              size: [{ timeMs: 0, easing: { kind: 'linear' }, value: { width: 40, height: 40 } }],
            },
          },
          {
            nodeId: frameChild.id,
            rotationTurns: 0,
            keyframes: [
              {
                timeMs: 0,
                easing: { kind: 'linear' },
                value: {
                  kind: 'rectangle',
                  transform: [1, 0, 0, 1, 10, 10],
                  width: 16,
                  height: 16,
                  opacity: 1,
                  radii: [0, 0, 0, 0],
                  smoothing: 0,
                  fills: [paint('#cccccc')],
                  strokes: [],
                  effects: [],
                },
              },
            ],
          },
          {
            nodeId: cropBmp.id,
            rotationTurns: 0,
            keyframes: [
              {
                timeMs: 0,
                easing: { kind: 'linear' },
                value: {
                  kind: 'rectangle',
                  transform: [1, 0, 0, 1, 100, 300],
                  width: 100,
                  height: 80,
                  opacity: 1,
                  radii: [0, 0, 0, 0],
                  smoothing: 0,
                  fills: [{ ...cropFill }],
                  strokes: [],
                  effects: [],
                },
              },
            ],
            properties: {
              position: [{ timeMs: 0, easing: { kind: 'linear' }, value: { x: 100, y: 300 } }],
              size: [{ timeMs: 0, easing: { kind: 'linear' }, value: { width: 100, height: 80 } }],
            },
          },
        ],
      },
    ]

    const editor = new Editor(doc)
    try {
      // 1. Center-anchored original size reset on animFrame.
      editor.select([animFrame.id])
      expect(await resizeSelectionToOriginalSize(editor, { anchor: 'center' })).toBe(true)

      const frameAfter = editor.state.doc.nodes[animFrame.id]
      expect([frameAfter.transform[4], frameAfter.transform[5], frameAfter.width, frameAfter.height]).toEqual([170, 180, 100, 80])

      // Direct child local offset compensated (+30, +20) so world position stays (210, 210).
      const childAfter = editor.state.doc.nodes[frameChild.id]
      expect([childAfter.transform[4], childAfter.transform[5]]).toEqual([40, 30])

      const frameTrack = editor.state.doc.animations?.[0]?.tracks.find(t => t.nodeId === animFrame.id)
      const kf0 = frameTrack?.keyframes[0]?.value
      expect([kf0?.transform[4], kf0?.transform[5], kf0?.width, kf0?.height]).toEqual([170, 180, 100, 80])
      expect(frameTrack?.properties?.position?.[0]?.value).toEqual({ x: 170, y: 180 })
      expect(frameTrack?.properties?.size?.[0]?.value).toEqual({ width: 100, height: 80 })
      expect(kf0?.fills[0]?.transform).toBeUndefined()

      const childTrack = editor.state.doc.animations?.[0]?.tracks.find(t => t.nodeId === frameChild.id)
      expect([childTrack?.keyframes[0]?.value.transform[4], childTrack?.keyframes[0]?.value.transform[5]]).toEqual([40, 30])

      // 2. Cropping cropBmp rebases its own animation track so playback never stretches back to 100x80.
      expect(commitEditedBitmapToLayer(editor, { nodeId: cropBmp.id, paintId: cropFill.id }, png50x40, {
        sourceWidth: 100,
        sourceHeight: 80,
        rect: { x: 20, y: 10, width: 50, height: 40 },
      })).toBe(true)

      const cropAfter = editor.state.doc.nodes[cropBmp.id]
      expect([cropAfter.transform[4], cropAfter.transform[5], cropAfter.width, cropAfter.height]).toEqual([120, 310, 50, 40])
      const cropTrack = editor.state.doc.animations?.[0]?.tracks.find(t => t.nodeId === cropBmp.id)
      const cropKf0 = cropTrack?.keyframes[0]?.value
      expect([cropKf0?.transform[4], cropKf0?.transform[5], cropKf0?.width, cropKf0?.height]).toEqual([120, 310, 50, 40])
      expect(cropKf0?.fills[0]?.image).toBe(png50x40)
      expect(cropTrack?.properties?.position?.[0]?.value).toEqual({ x: 120, y: 310 })
      expect(cropTrack?.properties?.size?.[0]?.value).toEqual({ width: 50, height: 40 })
      expect(() => validateDocument(editor.state.doc)).not.toThrow()
    } finally {
      editor.dispose()
    }
  })
})

// ============================================================================
// #7450 — sketch-templates.ts
// ============================================================================
describe('#7450 Sketch templates filtering, readOnly/protected guards, locked child protection, ref preservation, and component slot replace', () => {
  test('sketchTemplates excludes hidden/auxiliary pages; readOnly, protected pages, and locked children block place/replace', () => {
    const doc = blank('Template Guards')
    doc.schemaVersion = 39
    const { libPageId, internalPageId, auxPageId } = addProtectedPages(doc)

    const userTpl = node('frame', 0, 0, 200, 120)
    userTpl.name = 'Card Template'
    userTpl.sketchTemplate = true
    const hiddenTpl = node('frame', 0, 0, 200, 120)
    hiddenTpl.name = 'Hidden Tpl'
    hiddenTpl.sketchTemplate = true
    const auxTpl = node('frame', 0, 0, 200, 120)
    auxTpl.name = 'Aux Tpl'
    auxTpl.sketchTemplate = true
    const libTpl = node('frame', 0, 0, 200, 120)
    libTpl.name = 'Library Tpl'
    libTpl.sketchTemplate = true
    doc.designSystem!.libraries['ext-lib'].nodeMap['orig-lib-tpl'] = libTpl.id

    const targetFrame = node('frame', 300, 0, 240, 160)
    const lockedChild = node('rectangle', 10, 10, 40, 40)
    lockedChild.locked = true
    targetFrame.children = [lockedChild.id]

    const libTarget = node('frame', 240, 0, 200, 120)

    doc.nodes = {
      [userTpl.id]: userTpl,
      [hiddenTpl.id]: hiddenTpl,
      [auxTpl.id]: auxTpl,
      [libTpl.id]: libTpl,
      [targetFrame.id]: targetFrame,
      [lockedChild.id]: lockedChild,
      [libTarget.id]: libTarget,
    }
    doc.pages[0].children = [userTpl.id, targetFrame.id]
    doc.pages.find(p => p.id === internalPageId)?.children.push(hiddenTpl.id)
    doc.pages.find(p => p.id === auxPageId)?.children.push(auxTpl.id)
    doc.pages.find(p => p.id === libPageId)?.children.push(libTpl.id, libTarget.id)

    // 1. sketchTemplates excludes hidden internal and Sketch auxiliary pages, while keeping user + installed library templates.
    const listedNames = sketchTemplates(doc, false).map(t => t.node.name)
    expect(listedNames).toContain('Card Template')
    expect(listedNames).toContain('Library Tpl')
    expect(listedNames).not.toContain('Hidden Tpl')
    expect(listedNames).not.toContain('Aux Tpl')

    // 2. Read-only editor rejects place & replace.
    const roDoc = structuredClone(doc)
    roDoc.nodes[lockedChild.id].locked = false
    const roEditor = makeReadOnlyEditor(roDoc)
    try {
      expect(placeSketchTemplate(roEditor, userTpl.id)).toBeUndefined()
      roEditor.select([targetFrame.id])
      expect(replaceSketchTemplateWith(roEditor, userTpl.id)).toBeUndefined()
      expect(roEditor.state.doc.nodes[targetFrame.id]).toBeDefined()
    } finally {
      roEditor.dispose()
    }

    // 3. Protected pages and locked descendant reject gate/place/replace.
    const editor = new Editor(doc)
    try {
      editor.set({ page: libPageId, selection: [libTarget.id] })
      expect(sketchTemplateTargetGate(editor.state.doc, libPageId, [libTarget.id], editor.parentMap())).toBe('locked')
      expect(placeSketchTemplate(editor, userTpl.id)).toBeUndefined()
      expect(replaceSketchTemplateWith(editor, userTpl.id)).toBeUndefined()
      expect(editor.state.doc.nodes[libTarget.id]).toBeDefined()

      editor.set({ page: doc.pages[0].id, selection: [targetFrame.id] })
      expect(sketchTemplateTargetGate(editor.state.doc, doc.pages[0].id, [targetFrame.id], editor.parentMap())).toBe('locked')
      expect(replaceSketchTemplateWith(editor, userTpl.id)).toBeUndefined()
      expect(editor.state.doc.nodes[lockedChild.id]).toBeDefined()
    } finally {
      editor.dispose()
    }
  })

  test('replaceSketchTemplateWith preserves startNode, flows, navigate links, reviews, slice refs, exportSettings, devStatus, and component slot ownership', () => {
    const doc = blank('Template Replace Semantics')
    doc.schemaVersion = 39

    const tpl = node('frame', 0, 0, 200, 120)
    tpl.name = 'Clean Card Template'
    tpl.sketchTemplate = true
    const tplInner = node('rectangle', 10, 10, 40, 40)
    tpl.children = [tplInner.id]

    const target = node('frame', 300, 0, 240, 160)
    target.name = 'Old Screen'
    target.exportSettings = [{ id: 'exp-1', format: 'png', scale: 2, suffix: '@2x' }]
    target.devStatus = 'ready'
    const targetChild = node('rectangle', 12, 12, 40, 40)
    target.children = [targetChild.id]

    const otherScreen = node('frame', 600, 0, 240, 160)
    const navBtn = node('rectangle', 20, 20, 80, 32)
    otherScreen.children = [navBtn.id]

    const slice = node('slice', 280, 0, 280, 200)

    // Component with a declared slot + instance holding a user-authored frame inside the slot.
    const comp = node('frame', 0, 300, 220, 160)
    comp.component = { variants: {}, properties: {} }
    const slotBox = node('frame', 10, 10, 200, 140)
    comp.children = [slotBox.id]
    const slotUserFrame = node('frame', 400, 300, 120, 80)
    slotUserFrame.name = 'Slot User Frame'

    doc.nodes = {
      [tpl.id]: tpl,
      [tplInner.id]: tplInner,
      [target.id]: target,
      [targetChild.id]: targetChild,
      [otherScreen.id]: otherScreen,
      [navBtn.id]: navBtn,
      [slice.id]: slice,
      [comp.id]: comp,
      [slotBox.id]: slotBox,
      [slotUserFrame.id]: slotUserFrame,
    }
    doc.pages[0].children = [tpl.id, target.id, otherScreen.id, slice.id, comp.id, slotUserFrame.id]
    setSliceLayerMode(doc, slice, 2, [target.id, targetChild.id, otherScreen.id])
    doc.prototype = {
      startNode: target.id,
      flows: [{ id: 'flow-1', name: 'Main Flow', startNode: target.id }],
      interactions: {
        [navBtn.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: target.id }] }],
      },
    }
    doc.reviews = [
      {
        id: 'rev-target',
        pageId: doc.pages[0].id,
        nodeId: target.id,
        kind: 'comment',
        resolved: false,
        position: { x: 10, y: 10 },
        messages: [{ id: 'm1', author: 'Designer', text: 'Keep review', createdAt: 1 }],
      },
    ]

    stampKeys(doc, comp.id)
    const slotId = declareSlot(doc, slotBox.id, 'Body')
    const instId = insertInstance(doc, comp.id, doc.pages[0].id, { x: 300, y: 300 })

    const editor = new Editor(doc)
    try {
      // Assign slotUserFrame into the instance slot via real transaction.
      const assigned = editor.change('Assign slot', draft => {
        assignSlot(draft, instId, slotId, [slotUserFrame.id])
      })
      expect(assigned.status).toBe('committed')

      // 1. Replace top-level target frame and verify all references & delivery metadata.
      editor.select([target.id])
      const placedId = replaceSketchTemplateWith(editor, tpl.id)
      expect(placedId).toBeTruthy()
      const after = editor.state.doc
      expect(after.nodes[target.id]).toBeUndefined()
      expect(after.prototype?.startNode).toBe(placedId)
      expect(after.prototype?.flows?.[0]?.startNode).toBe(placedId)
      expect(after.prototype?.interactions[navBtn.id]?.[0]?.actions[0]?.target).toBe(placedId)
      expect(after.reviews?.find(r => r.id === 'rev-target')?.nodeId).toBe(placedId)
      expect(readSliceIncludedLayerIds(after, after.nodes[slice.id])).toEqual([placedId, otherScreen.id])
      expect(after.nodes[placedId as string].exportSettings).toEqual([{ id: 'exp-1', format: 'png', scale: 2, suffix: '@2x' }])
      expect(after.nodes[placedId as string].devStatus).toBe('ready')
      expect(() => validateDocument(after)).not.toThrow()

      // 2. Replace user frame inside component slot: gate reports 'ready' AND commit succeeds cleanly!
      editor.select([slotUserFrame.id])
      expect(sketchTemplateTargetGate(editor.state.doc, editor.state.page, [slotUserFrame.id], editor.parentMap())).toBe('ready')
      const slotPlacedId = replaceSketchTemplateWith(editor, tpl.id)
      expect(slotPlacedId).toBeTruthy()
      const afterSlot = editor.state.doc
      expect(afterSlot.nodes[slotUserFrame.id]).toBeUndefined()
      expect(afterSlot.nodes[instId].instance?.slotContents?.[slotId]).toEqual([slotPlacedId])
      expect(() => validateDocument(afterSlot)).not.toThrow()

      // Undo restores the original slot frame cleanly.
      editor.undo()
      expect(editor.state.doc.nodes[instId].instance?.slotContents?.[slotId]).toEqual([slotUserFrame.id])
      expect(editor.state.doc.nodes[slotUserFrame.id]).toBeDefined()
    } finally {
      editor.dispose()
    }
  })
})

// ============================================================================
// #7425 — prototype.ts (prototypeDocument / SET_VARIABLE_MODE vs page.variableModes)
// ============================================================================
describe('#7425 Prototype SET_VARIABLE_MODE overrides page.variableModes while preserving local container overrides', () => {
  test('switching theme mode updates TS evaluation, conditional logic, variant bindings, and Rust kernelLayout even when page.variableModes is set', () => {
    const doc = blank('Proto Page Variable Modes')
    doc.schemaVersion = 39
    const sys = (doc.designSystem = emptySystem())
    sys.collections['col-theme'] = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    sys.collections['col-density'] = { name: 'Density', modes: ['Compact', 'Comfortable'], defaultMode: 'Compact' }
    sys.activeModes['col-theme'] = 'Light'
    sys.activeModes['col-density'] = 'Compact'
    sys.variables['surface-bg'] = {
      name: 'surface/bg',
      collection: 'col-theme',
      kind: 'color',
      values: { Light: '#fef08a', Dark: '#0f172a' },
    }
    sys.variables['is-dark'] = {
      name: 'isDark',
      collection: 'col-theme',
      kind: 'boolean',
      values: { Light: false, Dark: true },
    }
    sys.variables['theme-axis'] = {
      name: 'themeAxis',
      collection: 'col-theme',
      kind: 'string',
      values: { Light: 'Light', Dark: 'Dark' },
    }
    sys.variables['spacing-unit'] = {
      name: 'spacing/unit',
      collection: 'col-density',
      kind: 'number',
      values: { Compact: 8, Comfortable: 16 },
    }

    // Page explicitly sets variableModes (the exact trigger condition of #7425).
    doc.pages[0].variableModes = { 'col-theme': 'Light', 'col-density': 'Compact' }

    // Variant component set bound to theme-axis.
    const compSet = node('frame', 600, 0, 260, 120)
    compSet.componentSet = true
    const lightVariant = node('frame', 10, 10, 100, 40)
    lightVariant.component = { variants: { Theme: 'Light' }, properties: {} }
    lightVariant.fills = [paint('#fef08a')]
    const darkVariant = node('frame', 120, 10, 100, 40)
    darkVariant.component = { variants: { Theme: 'Dark' }, properties: {} }
    darkVariant.fills = [paint('#0f172a')]
    compSet.children = [lightVariant.id, darkVariant.id]

    const screen1 = node('frame', 0, 0, 360, 640)
    const screenDarkTarget = node('frame', 400, 0, 360, 640)

    const surfaceBox = node('rectangle', 20, 20, 120, 80)
    surfaceBox.fills = [paint('#fef08a')]
    surfaceBox.bindings = { 'fills.0.color': 'surface-bg' }

    // Local container pinning Light mode (must retain local precedence over global switch!).
    const pinnedCard = node('frame', 20, 120, 140, 80)
    pinnedCard.variableModes = { 'col-theme': 'Light' }
    const pinnedSwatch = node('rectangle', 10, 10, 60, 60)
    pinnedSwatch.fills = [paint('#fef08a')]
    pinnedSwatch.bindings = { 'fills.0.color': 'surface-bg' }
    pinnedCard.children = [pinnedSwatch.id]

    const toggleBtn = node('rectangle', 20, 220, 120, 40)
    const condBtn = node('rectangle', 20, 280, 120, 40)
    const scopedBtn = node('rectangle', 20, 340, 120, 40)

    screen1.children = [surfaceBox.id, pinnedCard.id, toggleBtn.id, condBtn.id, scopedBtn.id]
    doc.nodes = {
      [compSet.id]: compSet,
      [lightVariant.id]: lightVariant,
      [darkVariant.id]: darkVariant,
      [screen1.id]: screen1,
      [screenDarkTarget.id]: screenDarkTarget,
      [surfaceBox.id]: surfaceBox,
      [pinnedCard.id]: pinnedCard,
      [pinnedSwatch.id]: pinnedSwatch,
      [toggleBtn.id]: toggleBtn,
      [condBtn.id]: condBtn,
      [scopedBtn.id]: scopedBtn,
    }
    doc.pages[0].children = [screen1.id, screenDarkTarget.id, compSet.id]
    const variantInstId = insertInstance(doc, lightVariant.id, doc.pages[0].id, { x: 180, y: 20 }, screen1.id)
    doc.nodes[variantInstId].bindings = { 'componentVariants.Theme': 'theme-axis' }

    doc.prototype = {
      startNode: screen1.id,
      interactions: {
        [toggleBtn.id]: [{
          trigger: 'click',
          actions: [{ kind: 'set-variable', targetVariableSetId: 'col-theme', targetVariableModeId: 'Dark' }],
        }],
        [condBtn.id]: [{
          trigger: 'click',
          actions: [{
            kind: 'if',
            expression: { kind: 'variable', id: 'is-dark' },
            thenActions: [{ kind: 'navigate', target: screenDarkTarget.id }],
            elseActions: [],
          }],
        }],
        [scopedBtn.id]: [{
          trigger: 'click',
          actions: [{
            kind: 'set-variable',
            targetVariableSetId: 'col-theme',
            targetVariableModeId: 'Dark',
            targetNodeId: pinnedCard.id,
          }],
        }],
      },
    }

    expect(() => validateDocument(doc)).not.toThrow()
    const st0 = initialPrototype(doc, screen1.id)

    // Before clicking: Light mode across TS & Rust WASM kernelLayout.
    const live0 = prototypeDocument(doc, st0)
    expect(effectiveVariableModesForNode(live0, surfaceBox.id)['col-theme']).toBe('Light')
    const laid0 = kernelLayout(live0, undefined, false, false, doc.pages[0].id)
    expect(laid0.nodes[surfaceBox.id].fills[0].color).toBe('#fef08a')
    expect(live0.nodes[variantInstId].instance?.componentId).toBe(lightVariant.id)
    // Condition stays false in Light mode.
    expect(prototypeEvent(doc, st0, condBtn.id, 'click').current).toBe(screen1.id)

    // Click toggleBtn -> SET_VARIABLE_MODE('col-theme', 'Dark').
    const st1 = prototypeEvent(doc, st0, toggleBtn.id, 'click')
    expect(st1.activeModes?.['col-theme']).toBe('Dark')

    const live1 = prototypeDocument(doc, st1)
    // Input authored doc is never mutated in place.
    expect(doc.pages[0].variableModes?.['col-theme']).toBe('Light')
    // Runtime doc updates matching page mode while keeping unrelated page collections intact.
    expect(live1.designSystem?.activeModes['col-theme']).toBe('Dark')
    expect(live1.pages[0].variableModes?.['col-theme']).toBe('Dark')
    expect(live1.pages[0].variableModes?.['col-density']).toBe('Compact')

    // TS evaluation, conditional branch, variant binding, AND real Rust kernelLayout all switch to Dark!
    expect(effectiveVariableModesForNode(live1, surfaceBox.id)['col-theme']).toBe('Dark')
    expect(variableValue(live1.designSystem!, 'surface-bg', effectiveVariableModesForNode(live1, surfaceBox.id))).toBe('#0f172a')
    expect(variableValue(live1.designSystem!, 'is-dark', effectiveVariableModesForNode(live1, surfaceBox.id))).toBe(true)
    expect(live1.nodes[variantInstId].instance?.componentId).toBe(darkVariant.id)
    expect(prototypeEvent(doc, st1, condBtn.id, 'click').current).toBe(screenDarkTarget.id)

    const laid1 = kernelLayout(live1, undefined, false, false, doc.pages[0].id)
    expect(laid1.nodes[surfaceBox.id].fills[0].color).toBe('#0f172a')
    expect(() => validateDocument(live1)).not.toThrow()

    // Local container override on pinnedCard retains its explicit Light mode despite global Dark switch!
    expect(effectiveVariableModesForNode(live1, pinnedSwatch.id)['col-theme']).toBe('Light')
    expect(laid1.nodes[pinnedSwatch.id].fills[0].color).toBe('#fef08a')

    // Scoped SET_VARIABLE_MODE targeting pinnedCard overrides pinnedCard to Dark cleanly!
    const st2 = prototypeEvent(doc, st1, scopedBtn.id, 'click')
    const live2 = prototypeDocument(doc, st2)
    expect(effectiveVariableModesForNode(live2, pinnedSwatch.id)['col-theme']).toBe('Dark')
    const laid2 = kernelLayout(live2, undefined, false, false, doc.pages[0].id)
    expect(laid2.nodes[pinnedSwatch.id].fills[0].color).toBe('#0f172a')
  })
})

// ============================================================================
// #7460 — sketch-data.ts (nested symbols in cards, rich textRuns overrides, single JSON field insert)
// ============================================================================
describe('#7460 Sketch Data nested symbols in containers, rich textRuns override clamping, and single JSON field insert', () => {
  test('populating a card with nested text and avatar symbols updates inner symbol overrides without painting avatar root fills', () => {
    const doc = blank('Card Nested Symbols')
    doc.schemaVersion = 38
    const origPng = solidPng(16, 16, [120, 120, 120, 255])

    // RoleBadge component containing a text layer named 'role'.
    const badgeComp = node('frame', 0, 300, 120, 32)
    badgeComp.name = 'RoleBadge'
    badgeComp.component = { variants: {}, properties: {} }
    const badgeText = node('text', 8, 6, 100, 20)
    badgeText.name = 'role'
    badgeText.text = 'Placeholder Role'
    badgeComp.children = [badgeText.id]

    // AvatarSymbol component containing an inner photo ellipse (named 'Photo', NOT 'avatar',
    // while the instance placed in the card is named 'avatar'!).
    const avatarComp = node('frame', 160, 300, 64, 64)
    avatarComp.name = 'AvatarSymbol'
    avatarComp.component = { variants: {}, properties: {} }
    avatarComp.fills = [paint('#e2e8f0')]
    const avatarCircle = node('ellipse', 4, 4, 56, 56)
    avatarCircle.name = 'Photo'
    const origFill = paint('#ffffff', 'image')
    origFill.image = origPng
    origFill.fit = 'cover'
    avatarCircle.fills = [origFill]
    avatarComp.children = [avatarCircle.id]

    // MemberCard container with direct 'name' text + nested RoleBadge & avatar symbol instances.
    const card = node('frame', 0, 0, 280, 160)
    card.name = 'MemberCard'
    const cardName = node('text', 80, 20, 180, 24)
    cardName.name = 'name'
    cardName.text = 'Placeholder Name'
    card.children = [cardName.id]

    doc.nodes = {
      [badgeComp.id]: badgeComp,
      [badgeText.id]: badgeText,
      [avatarComp.id]: avatarComp,
      [avatarCircle.id]: avatarCircle,
      [card.id]: card,
      [cardName.id]: cardName,
    }
    doc.pages[0].children = [card.id, badgeComp.id, avatarComp.id]
    stampKeys(doc, badgeComp.id)
    stampKeys(doc, avatarComp.id)

    const badgeInstId = insertInstance(doc, badgeComp.id, doc.pages[0].id, { x: 80, y: 56 }, card.id)
    doc.nodes[badgeInstId].name = 'RoleBadge'
    const avatarInstId = insertInstance(doc, avatarComp.id, doc.pages[0].id, { x: 12, y: 20 }, card.id)
    doc.nodes[avatarInstId].name = 'avatar'
    const beforeAvatarRootFills = doc.nodes[avatarInstId].fills.length

    const editor = new Editor(doc)
    try {
      const res = populateSketchData(editor, {
        datasetId: 'builtin-team-json',
        targetIds: [card.id],
        order: 'sequential',
        locale: 'en',
      })
      expect(res.populated).toBe(1)

      const after = editor.state.doc
      expect(after.nodes[cardName.id].text).toBe('Alex Morgan')

      // Nested RoleBadge text override updated (NOT skipped).
      const badgeKey = badgeText.componentKey as string
      expect(after.nodes[badgeInstId].instance?.overrides[badgeKey]?.text).toBeTruthy()
      const matBadgeText = Object.values(after.nodes).find(
        n => n.instanceOrigin?.owner === badgeInstId && n.instanceOrigin.key === badgeKey,
      )
      expect(matBadgeText?.text).not.toBe('Placeholder Role')
      expect(matBadgeText?.text).toBe('Staff Product Designer')

      // Nested avatar symbol root fills NOT polluted; inner Photo child override updated instead!
      expect(after.nodes[avatarInstId].fills).toHaveLength(beforeAvatarRootFills)
      expect(after.nodes[avatarInstId].fills.some(f => f.kind === 'image')).toBe(false)
      const photoKey = avatarCircle.componentKey as string
      const matPhoto = Object.values(after.nodes).find(
        n => n.instanceOrigin?.owner === avatarInstId && n.instanceOrigin.key === photoKey,
      )
      expect(matPhoto?.fills[0]?.kind).toBe('image')
      expect(matPhoto?.fills[0]?.image).toMatch(/^data:image\/png;base64,/)
      expect(matPhoto?.fills[0]?.image).not.toBe(origPng)
      expect(() => validateDocument(after)).not.toThrow()
    } finally {
      editor.dispose()
    }
  })

  test('populating short text into an instance with rich textRuns override clamps runs and prunes out-of-range run bindings without Rust error', () => {
    const doc = blank('Rich TextRuns Override')
    doc.schemaVersion = 38
    const sys = (doc.designSystem = emptySystem())
    sys.collections['c1'] = { name: 'Colors', modes: ['M'], defaultMode: 'M' }
    sys.activeModes['c1'] = 'M'
    sys.variables['v-color'] = { name: 'Accent', collection: 'c1', kind: 'color', values: { M: '#ef4444' } }

    const comp = node('frame', 0, 200, 240, 60)
    comp.component = { variants: {}, properties: {} }
    const heading = node('text', 10, 10, 220, 40)
    heading.name = 'Title'
    heading.text = 'Default Heading'
    comp.children = [heading.id]
    doc.nodes = { [comp.id]: comp, [heading.id]: heading }
    doc.pages[0].children = [comp.id]
    stampKeys(doc, comp.id)

    const instId = insertInstance(doc, comp.id, doc.pages[0].id, { x: 0, y: 0 })
    const key = heading.componentKey as string
    doc.nodes[instId].instance!.overrides[key] = {
      text: 'Very Long Overridden Heading Text',
      textRuns: [
        { start: 0, end: 10, weight: 700 },
        { start: 10, end: 33, italic: true },
      ],
      bindings: {
        'textRuns.0.color': 'v-color',
        'textRuns.1.color': 'v-color',
      },
    }

    const editor = new Editor(doc)
    try {
      const res = populateSketchData(editor, {
        datasetId: 'builtin-names',
        targetIds: [instId],
        order: 'sequential',
        locale: 'zh-CN',
      })
      expect(res.populated).toBe(1)

      const after = editor.state.doc
      const matHeading = Object.values(after.nodes).find(
        n => n.instanceOrigin?.owner === instId && n.instanceOrigin.key === key,
      )
      expect(matHeading?.text).toBe('林知夏')
      expect(matHeading?.textRuns).toEqual([{ start: 0, end: 3, weight: 700 }])
      expect(after.nodes[instId].instance?.overrides[key]?.bindings).toEqual({ 'textRuns.0.color': 'v-color' })
      expect(() => validateDocument(after)).not.toThrow()
    } finally {
      editor.dispose()
    }
  })

  test('insertSketchData with explicit JSON field inserts a single bound text or image layer and refreshes cleanly', () => {
    const doc = blank('JSON Single Field Insert')
    doc.schemaVersion = 38
    const editor = new Editor(doc)
    try {
      // 1. Text field ('email') -> single text layer (NOT a 5-child group).
      const emailRes = insertSketchData(editor, {
        datasetId: 'builtin-team-json',
        field: 'email',
        order: 'sequential',
        locale: 'en',
      })
      expect(emailRes.inserted).toBe(1)
      const emailId = emailRes.ids[0]
      const emailNode = editor.state.doc.nodes[emailId]
      expect(emailNode.kind).toBe('text')
      expect(emailNode.name).toBe('email')
      expect(emailNode.children).toHaveLength(0)
      expect(emailNode.text).toContain('@')
      expect(emailNode.sketchData).toMatchObject({ datasetId: 'builtin-team-json', field: 'email' })
      const firstEmail = emailNode.text

      // Refreshing advances to the next record's email cleanly.
      refreshSketchData(editor, [emailId], 1, 'en')
      expect(editor.state.doc.nodes[emailId].text).not.toBe(firstEmail)
      expect(editor.state.doc.nodes[emailId].text).toContain('@')

      // 2. Image field ('avatar') -> single image rectangle (NOT a 5-child group).
      const avatarRes = insertSketchData(editor, {
        datasetId: 'builtin-team-json',
        field: 'avatar',
        order: 'sequential',
        locale: 'en',
      })
      const avatarNode = editor.state.doc.nodes[avatarRes.ids[0]]
      expect(avatarNode.kind).toBe('rectangle')
      expect(avatarNode.name).toBe('avatar')
      expect(avatarNode.children).toHaveLength(0)
      expect(avatarNode.fills[0]?.kind).toBe('image')
      expect(avatarNode.sketchData).toMatchObject({ datasetId: 'builtin-team-json', field: 'avatar' })

      // 3. Omitting field still inserts the full linked-data group.
      const groupRes = insertSketchData(editor, {
        datasetId: 'builtin-team-json',
        order: 'sequential',
        locale: 'en',
      })
      const groupNode = editor.state.doc.nodes[groupRes.ids[0]]
      expect(groupNode.kind).toBe('group')
      expect(groupNode.children).toHaveLength(5)
      expect(() => validateDocument(editor.state.doc)).not.toThrow()
    } finally {
      editor.dispose()
    }
  })
})
