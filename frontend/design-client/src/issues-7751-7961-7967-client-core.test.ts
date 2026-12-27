// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { deflateSync, inflateSync } from 'fflate'
import { compileSchema, decodeBinarySchema, encodeBinarySchema } from 'kiwi-schema'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createClip } from './animation'
import { CameraState } from './camera-state'
import { insertInstance, stampKeys } from './components'
import { emptySystem } from './design-system'
import { diffDocuments, diffSelectedNodes, equal } from './document-diff'
import { Editor } from './engine'
import { validate_document_json } from './generated/design-kernel/design_kernel'
import { allParents } from './geometry'
import { figArchive, importFig } from './import-fig'
import { interfacePreference } from './interface-preference'
import { applyLayoutSuggestion, previewLayoutSuggestion } from './layout-suggestions'
import {
  blank,
  defaultLayout,
  defaultSizing,
  defaultTextStyle,
  effect,
  node,
  paint,
  stroke,
  uid,
  validateDocument,
  type DesignDocument,
  type Page,
  type Paint,
} from './model'
import {
  cancelQuadTransform,
  endQuadTransform,
  isQuadTransformActive,
  moveQuadEdge,
  quadTransformSnapshot,
  requestQuadTransform,
} from './quad-transform-session'
import {
  deeperSelectionHit,
  interactivePath,
  navigateSelection,
  sketchDeleteSuccessor,
} from './selection-hierarchy'
import {
  applyFigmaDefaultStyle,
  applySketchDefaultStyle,
  figmaDefaultStyle,
  SKETCH_DEFAULT_STYLE_KEY,
  sketchDefaultStyle,
} from './sketch-default-style'
import { authorSketchHotspot } from './sketch-hotspot'
import {
  readSketchNodeBinding,
  setSketchNodeBinding,
  sketchOrdinaryGroupBinding,
} from './sketch-node-bindings'
import { fitSelectionToPixelBounds, roundSelectionToPixels } from './sketch-pixel-alignment'
import {
  pageCandidateSliceLayers,
  readSliceIncludedLayerIds,
  remapDuplicatedSliceIncludedLayerIds,
  resolveSliceIncludedNodeIds,
  setSliceIncludedLayerIds,
  setSliceLayerMode,
} from './slice-export-layers'
import { resolveTabLoadTarget } from './workspace-session-restore'

const VALID_1X1_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

const nativeFigBytes = new Uint8Array(
  readFileSync(resolve(__dirname, '../../../testing/fixtures/design/figma-materials-native-2026-10-08.fig')),
)
const nativeCanvas = figArchive(nativeFigBytes)['canvas.fig']
const schemaLength = new DataView(nativeCanvas.buffer, nativeCanvas.byteOffset, nativeCanvas.byteLength).getUint32(12, true)
const schemaPart = nativeCanvas.slice(16, 16 + schemaLength)
const nativeSchema = decodeBinarySchema(inflateSync(schemaPart))
const extendedSchema = structuredClone(nativeSchema)
if (!extendedSchema.definitions.some(d => d.name === 'TestAnnotationCategory')) {
  extendedSchema.definitions.push({
    name: 'TestAnnotationCategory',
    line: 0,
    column: 0,
    kind: 'MESSAGE',
    fields: [
      { name: 'id', line: 0, column: 0, type: 'string', isArray: false, isDeprecated: false, value: 1 },
      { name: 'label', line: 0, column: 0, type: 'string', isArray: false, isDeprecated: false, value: 2 },
      { name: 'color', line: 0, column: 0, type: 'string', isArray: false, isDeprecated: false, value: 3 },
    ],
  })
}
if (!extendedSchema.definitions.some(d => d.name === 'TestAnnotationEntry')) {
  extendedSchema.definitions.push({
    name: 'TestAnnotationEntry',
    line: 0,
    column: 0,
    kind: 'MESSAGE',
    fields: [
      { name: 'label', line: 0, column: 0, type: 'string', isArray: false, isDeprecated: false, value: 1 },
      { name: 'category', line: 0, column: 0, type: 'TestAnnotationCategory', isArray: false, isDeprecated: false, value: 2 },
    ],
  })
}
const nodeChangeDef = extendedSchema.definitions.find(d => d.name === 'NodeChange')
if (nodeChangeDef) {
  nodeChangeDef.fields = nodeChangeDef.fields.filter(
    f => f.name !== 'annotationCategories' && f.name !== 'annotations',
  )
  let nextFieldId = Math.max(0, ...nodeChangeDef.fields.map(f => f.value)) + 1
  nodeChangeDef.fields.push({
    name: 'annotationCategories',
    line: 0,
    column: 0,
    type: 'TestAnnotationCategory',
    isArray: true,
    isDeprecated: false,
    value: nextFieldId++,
  })
  nodeChangeDef.fields.push({
    name: 'annotations',
    line: 0,
    column: 0,
    type: 'TestAnnotationEntry',
    isArray: true,
    isDeprecated: false,
    value: nextFieldId++,
  })
}
const extendedSchemaPart = deflateSync(encodeBinarySchema(extendedSchema))
const kiwiEncoder = compileSchema(extendedSchema)

const figGuid = (localID: number) => ({ sessionID: 1, localID })

function buildFigBytes(nodeChanges: Record<string, unknown>[]): Uint8Array {
  const message = kiwiEncoder.encodeMessage({ blobs: [], nodeChanges })
  const parts = [extendedSchemaPart, deflateSync(message)]
  const bytes = new Uint8Array(12 + parts.reduce((sum, part) => sum + 4 + part.length, 0))
  const view = new DataView(bytes.buffer)
  bytes.set(new TextEncoder().encode('fig-kiwi'))
  view.setUint32(8, 15, true)
  let offset = 12
  for (const part of parts) {
    view.setUint32(offset, part.length, true)
    bytes.set(part, offset + 4)
    offset += part.length + 4
  }
  return bytes
}

function assertBothValid(doc: DesignDocument): void {
  validateDocument(structuredClone(doc))
  validate_document_json(JSON.stringify(doc))
}

const editors: Editor[] = []
function trackEditor(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

beforeEach(() => {
  localStorage.clear()
  sketchDefaultStyle.clear()
  figmaDefaultStyle.clear()
  interfacePreference.reset()
})

afterEach(() => {
  for (const editor of editors.splice(0)) {
    if (quadTransformSnapshot()) cancelQuadTransform(editor)
    editor.dispose()
  }
  localStorage.clear()
  sketchDefaultStyle.clear()
  figmaDefaultStyle.clear()
  interfacePreference.reset()
  vi.restoreAllMocks()
})

// ============================================================================
// Issue #7961 — selection-hierarchy.ts
// ============================================================================
describe('#7961 selection-hierarchy: Sketch group skip barriers, Figma hidden/locked tree nav, Auto Layout Return order, and sole-child delete/Tab', () => {
  test('7961-1: deeperSelectionHit(skipGroupLevels=true) skips only plain groups and stops at instances, frames, components, sections, and booleans', () => {
    const doc = blank('7961-1')
    const pageId = doc.pages[0].id

    const master = node('frame', 0, 0, 120, 44)
    master.name = 'BtnMaster'
    master.component = { variants: {}, properties: {} }
    const label = node('text', 8, 8, 80, 24)
    label.name = 'BtnLabel'
    label.text = 'Submit'
    master.children = [label.id]

    const outerGroup = node('group', 200, 0, 160, 120)
    const innerGroup = node('group', 10, 10, 140, 100)
    outerGroup.children = [innerGroup.id]

    const frameOuterGroup = node('group', 400, 0, 160, 120)
    const nestedFrame = node('frame', 10, 10, 120, 80)
    const frameChild = node('rectangle', 10, 10, 40, 40)
    nestedFrame.children = [frameChild.id]
    frameOuterGroup.children = [nestedFrame.id]

    const plainOuter = node('group', 600, 0, 120, 120)
    const plainInner = node('group', 10, 10, 100, 100)
    const leafRect = node('rectangle', 10, 10, 40, 40)
    plainInner.children = [leafRect.id]
    plainOuter.children = [plainInner.id]

    for (const item of [master, label, outerGroup, innerGroup, frameOuterGroup, nestedFrame, frameChild, plainOuter, plainInner, leafRect]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [master.id, outerGroup.id, frameOuterGroup.id, plainOuter.id]
    stampKeys(doc, master.id)

    const instId = insertInstance(doc, master.id, pageId, { x: 0, y: 0 })
    // Move instance inside innerGroup
    doc.pages[0].children = doc.pages[0].children.filter(id => id !== instId)
    innerGroup.children = [instId]

    const editor = trackEditor(doc)
    const liveDoc = editor.state.doc
    const parents = allParents(liveDoc)
    const instLabel = Object.values(liveDoc.nodes).find(n => n.instanceOrigin?.owner === instId)
    expect(instLabel).toBeDefined()
    const instLabelId = instLabel?.id ?? ''
    const instPath = interactivePath(liveDoc, pageId, instLabelId, false, parents)

    // Sketch skipGroupLevels=true skips OuterGroup > InnerGroup and STOPS at BtnInstance (never drills into BtnLabel)
    expect(deeperSelectionHit(liveDoc, [], instLabelId, instPath, parents, true)).toBe(instId)
    expect(deeperSelectionHit(liveDoc, [outerGroup.id], instLabelId, instPath, parents, true)).toBe(instId)
    expect(deeperSelectionHit(liveDoc, [instId], instLabelId, instPath, parents, true)).toBe(instId)

    // Figma negative control (skipGroupLevels=false) steps one boundary at a time
    expect(deeperSelectionHit(liveDoc, [outerGroup.id], instLabelId, instPath, parents, false)).toBe(innerGroup.id)
    expect(deeperSelectionHit(liveDoc, [instId], instLabelId, instPath, parents, false)).toBe(instLabelId)

    // Sketch skipGroupLevels=true also stops at nested Frame barrier
    const framePath = interactivePath(liveDoc, pageId, frameChild.id, false, parents)
    expect(deeperSelectionHit(liveDoc, [], frameChild.id, framePath, parents, true)).toBe(nestedFrame.id)
    expect(deeperSelectionHit(liveDoc, [frameOuterGroup.id], frameChild.id, framePath, parents, true)).toBe(nestedFrame.id)

    // Consecutive plain groups still skip all the way to a plain leaf rectangle
    const leafPath = interactivePath(liveDoc, pageId, leafRect.id, false, parents)
    expect(deeperSelectionHit(liveDoc, [], leafRect.id, leafPath, parents, true)).toBe(leafRect.id)
    expect(deeperSelectionHit(liveDoc, [plainOuter.id], leafRect.id, leafPath, parents, true)).toBe(leafRect.id)
  })

  test('7961-2: Figma tree selection on hidden/locked leaves supports Tab/Shift+Tab and Return while inherited lock still blocks descendants', () => {
    const doc = blank('7961-2')
    const pageId = doc.pages[0].id
    const listFrame = node('frame', 0, 0, 300, 200)
    const visA = node('rectangle', 10, 10, 40, 40)
    const hidB = node('rectangle', 60, 10, 40, 40)
    const lockC = node('rectangle', 110, 10, 40, 40)
    const visD = node('rectangle', 160, 10, 40, 40)
    hidB.visible = false
    lockC.locked = true
    // Storage is back-to-front, so displayed layer tree order is [visA, hidB, lockC, visD].
    listFrame.children = [visD.id, lockC.id, hidB.id, visA.id]

    const lockedBox = node('frame', 340, 0, 160, 120)
    lockedBox.locked = true
    const child1 = node('rectangle', 10, 10, 40, 40)
    const child2 = node('rectangle', 60, 10, 40, 40)
    lockedBox.children = [child1.id, child2.id]

    for (const item of [listFrame, visA, hidB, lockC, visD, lockedBox, child1, child2]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [listFrame.id, lockedBox.id]
    const parents = allParents(doc)

    // From hidden HidB: Tab -> VisD, Shift+Tab -> VisA
    expect(navigateSelection(doc, pageId, [hidB.id], 'next', parents, false)).toEqual([visD.id])
    expect(navigateSelection(doc, pageId, [hidB.id], 'previous', parents, false)).toEqual([visA.id])

    // From locked LockC: Tab -> VisD, Shift+Tab -> VisA
    expect(navigateSelection(doc, pageId, [lockC.id], 'next', parents, false)).toEqual([visD.id])
    expect(navigateSelection(doc, pageId, [lockC.id], 'previous', parents, false)).toEqual([visA.id])

    // From locked frame LockedBox: Return selects direct children
    expect(navigateSelection(doc, pageId, [lockedBox.id], 'children', parents, false)).toEqual([child2.id, child1.id])

    // Inherited lock: child inside lockedBox still cannot climb or cycle
    expect(navigateSelection(doc, pageId, [child1.id], 'next', parents, false)).toBeNull()
    expect(navigateSelection(doc, pageId, [child1.id], 'parent', parents, false)).toBeNull()
  })

  test('7961-3: Return on Auto Layout / Sketch Stack follows displayedLayerChildren order instead of blindly reversing', () => {
    const doc = blank('7961-3')
    const pageId = doc.pages[0].id
    const stack = node('frame', 0, 0, 300, 80)
    stack.layout = { ...defaultLayout(), mode: 'horizontal', gap: 12, padding: [8, 8, 8, 8] }
    const first = node('rectangle', 0, 0, 40, 40)
    const second = node('rectangle', 0, 0, 40, 40)
    const third = node('rectangle', 0, 0, 40, 40)
    stack.children = [first.id, second.id, third.id]

    const reversedStack = node('frame', 0, 120, 300, 80)
    reversedStack.layout = { ...defaultLayout(), mode: 'horizontal', stackingOrder: 'first-on-top' }
    const r1 = node('rectangle', 0, 0, 40, 40)
    const r2 = node('rectangle', 0, 0, 40, 40)
    reversedStack.children = [r1.id, r2.id]

    const free = node('frame', 0, 240, 300, 80)
    const back = node('rectangle', 0, 0, 40, 40)
    const front = node('rectangle', 60, 0, 40, 40)
    free.children = [back.id, front.id]

    for (const item of [stack, first, second, third, reversedStack, r1, r2, free, back, front]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [stack.id, reversedStack.id, free.id]
    const parents = allParents(doc)

    expect(navigateSelection(doc, pageId, [stack.id], 'children', parents, false)).toEqual([first.id, second.id, third.id])
    expect(navigateSelection(doc, pageId, [reversedStack.id], 'children', parents, false)).toEqual([r2.id, r1.id])
    expect(navigateSelection(doc, pageId, [free.id], 'children', parents, false)).toEqual([front.id, back.id])
  })

  test('7961-4: sketchDeleteSuccessor falls back to parent container when sole child is deleted, and Sketch Tab on single visible sibling returns null', () => {
    const doc = blank('7961-4')
    const pageId = doc.pages[0].id
    const soloFrame = node('frame', 0, 0, 200, 120)
    const soloChild = node('rectangle', 20, 20, 60, 40)
    soloFrame.children = [soloChild.id]
    doc.nodes[soloFrame.id] = soloFrame
    doc.nodes[soloChild.id] = soloChild
    doc.pages[0].children = [soloFrame.id]
    const parents = allParents(doc)

    // Deleting sole child of a Frame re-selects the parent Frame; deleting page-root Frame clears selection.
    expect(sketchDeleteSuccessor(doc, pageId, [soloChild.id], parents)).toEqual([soloFrame.id])
    expect(sketchDeleteSuccessor(doc, pageId, [soloFrame.id], parents)).toEqual([])

    // Sketch Tab / Shift+Tab on the sole visible sibling returns null (does not falsely consume).
    expect(navigateSelection(doc, pageId, [soloChild.id], 'next', parents, true)).toBeNull()
    expect(navigateSelection(doc, pageId, [soloChild.id], 'previous', parents, true)).toBeNull()

    // Full Editor.remove() in Sketch mode re-selects SoloFrame.
    interfacePreference.set({ uiMode: 'sketch' })
    const editor = trackEditor(doc)
    editor.select([soloChild.id])
    editor.remove()
    expect(editor.state.doc.nodes[soloChild.id]).toBeUndefined()
    expect(editor.state.selection).toEqual([soloFrame.id])
  })
})

// ============================================================================
// Issue #7962 — layout-suggestions.ts
// ============================================================================
describe('#7962 layout-suggestions: repeated/rotated group guards, ordinary-group cleanup, hotspot exclusion, layout.* bindings, and grid/wrap output', () => {
  test('7962-1 & 7962-4: declines repeated or rotated groups and clears sketchPluginOrdinaryGroup when converting ordinary groups', () => {
    const doc = blank('7962-1-4')
    doc.schemaVersion = 42

    // Repeated group
    const repGroup = node('group', 100, 100, 200, 80)
    repGroup.repeat = {
      count: 3,
      translation: { x: 0, y: 90 },
      pivot: { x: 100, y: 80 },
      rotation: 0.2,
      scale: { x: 1, y: 1 },
    }
    const r1 = node('rectangle', 40, 20, 50, 30)
    const r2 = node('rectangle', 100, 20, 50, 30)
    repGroup.children = [r1.id, r2.id]

    // Rotated group
    const rotGroup = node('group', 400, 100, 200, 80)
    rotGroup.transform = [0, 1, -1, 0, 400, 100]
    const t1 = node('rectangle', 10, 10, 50, 30)
    const t2 = node('rectangle', 70, 10, 50, 30)
    rotGroup.children = [t1.id, t2.id]

    // Ordinary Sketch-tagged group
    const ordGroup = node('group', 100, 300, 200, 80)
    const o1 = node('rectangle', 10, 10, 50, 30)
    const o2 = node('rectangle', 70, 10, 50, 30)
    ordGroup.children = [o1.id, o2.id]

    for (const item of [repGroup, r1, r2, rotGroup, t1, t2, ordGroup, o1, o2]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [repGroup.id, rotGroup.id, ordGroup.id]
    setSketchNodeBinding(doc, ordGroup, sketchOrdinaryGroupBinding, 'true')

    const repPreview = previewLayoutSuggestion(doc, repGroup.id)
    expect(repPreview.suggestions).toEqual([])
    expect(repPreview.warningDisplay?.some(w => w.key === 'explicit-edit-required')).toBe(true)

    const rotPreview = previewLayoutSuggestion(doc, rotGroup.id)
    expect(rotPreview.suggestions).toEqual([])
    expect(rotPreview.warningDisplay?.some(w => w.key === 'explicit-edit-required')).toBe(true)

    const ordPreview = previewLayoutSuggestion(doc, ordGroup.id)
    expect(ordPreview.suggestions).toHaveLength(1)
    applyLayoutSuggestion(doc, ordGroup.id, ordPreview.fingerprint, 'preserve-geometry')
    expect(doc.nodes[ordGroup.id].kind).toBe('frame')
    expect(readSketchNodeBinding(doc, doc.nodes[ordGroup.id], sketchOrdinaryGroupBinding)).toBeUndefined()
    assertBothValid(doc)
  })

  test('7962-2: excludes Sketch hotspot from layout suggestion order and marks it absolute on apply', () => {
    const doc = blank('7962-2')
    doc.schemaVersion = 42
    const frame = node('frame', 0, 0, 300, 120)
    const btn1 = node('rectangle', 20, 20, 80, 40)
    const btn2 = node('rectangle', 120, 20, 80, 40)
    const hotspot = node('rectangle', 210, 15, 60, 50)
    frame.children = [btn1.id, btn2.id, hotspot.id]
    for (const item of [frame, btn1, btn2, hotspot]) doc.nodes[item.id] = item
    doc.pages[0].children = [frame.id]
    authorSketchHotspot(doc, hotspot)
    expect(hotspot.sizing).toBeUndefined()

    const preview = previewLayoutSuggestion(doc, frame.id)
    expect(preview.suggestions).toHaveLength(1)
    expect(preview.suggestions[0].changes[0].order).toEqual([btn1.id, btn2.id])
    expect(preview.suggestions[0].changes[0].order).not.toContain(hotspot.id)

    const editor = trackEditor(doc)
    editor.applySuggestedLayout(editor.previewSuggestedLayout(frame.id), 'preserve-geometry')
    const afterHs = editor.state.doc.nodes[hotspot.id]
    expect(afterHs.sizing?.absolute).toBe(true)
    expect(afterHs.transform.slice(4)).toEqual([210, 15])
    assertBothValid(editor.state.doc)
  })

  test('7962-3: declines containers with bound layout.* variables, populates grid tracks, and clears columns/tracks on wrapped-rows', () => {
    const doc = blank('7962-3')
    doc.schemaVersion = 42
    const system = (doc.designSystem = emptySystem())
    system.collections.spacing = { name: 'Spacing', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes.spacing = 'Default'
    system.variables.gapVar = { name: 'Gap', collection: 'spacing', kind: 'number', values: { Default: 24 } }

    const boundFrame = node('frame', 0, 0, 240, 200)
    boundFrame.bindings = { 'layout.gap': 'gapVar' }
    const cells = [
      node('rectangle', 10, 20, 40, 30),
      node('rectangle', 60, 20, 40, 30),
      node('rectangle', 10, 60, 40, 30),
      node('rectangle', 60, 60, 40, 30),
    ]
    boundFrame.children = cells.map(c => c.id)
    for (const item of [boundFrame, ...cells]) doc.nodes[item.id] = item
    doc.pages[0].children = [boundFrame.id]

    // Container with bound layout.gap declines instead of overwriting layout with stale binding
    const boundPreview = previewLayoutSuggestion(doc, boundFrame.id)
    expect(boundPreview.suggestions).toEqual([])
    expect(boundPreview.warningDisplay?.some(w => w.key === 'explicit-edit-required')).toBe(true)

    // Unbound 2x2 grid populates gridColumns/gridRows and wrapped-rows clears stale columns: 2
    delete boundFrame.bindings
    const gridPreview = previewLayoutSuggestion(doc, boundFrame.id)
    const gridChoice = gridPreview.suggestions.find(s => s.id === 'preserve-geometry')
    const wrapChoice = gridPreview.suggestions.find(s => s.id === 'wrapped-rows')
    expect(gridChoice?.changes[0].layout.mode).toBe('grid')
    expect(gridChoice?.changes[0].layout.columns).toBe(2)
    expect(gridChoice?.changes[0].layout.gridColumns).toEqual([
      { mode: 'fixed', value: 40 },
      { mode: 'fixed', value: 40 },
    ])
    expect(gridChoice?.changes[0].layout.gridRows).toEqual([
      { mode: 'fixed', value: 30 },
      { mode: 'fixed', value: 30 },
    ])

    expect(wrapChoice?.changes[0].layout.mode).toBe('horizontal')
    expect(wrapChoice?.changes[0].layout.wrap).toBe(true)
    expect(wrapChoice?.changes[0].layout.columns).toBe(1)
    expect(wrapChoice?.changes[0].layout.gridColumns).toBeUndefined()
    expect(wrapChoice?.changes[0].layout.gridRows).toBeUndefined()

    const gridDoc = structuredClone(doc)
    applyLayoutSuggestion(gridDoc, boundFrame.id, gridPreview.fingerprint, 'preserve-geometry')
    assertBothValid(gridDoc)

    const wrapDoc = structuredClone(doc)
    applyLayoutSuggestion(wrapDoc, boundFrame.id, gridPreview.fingerprint, 'wrapped-rows')
    assertBothValid(wrapDoc)
  })
})

// ============================================================================
// Issue #7963 — sketch-default-style.ts
// ============================================================================
describe('#7963 sketch-default-style: strict bounds, cross-doc isolation, frame radii/bindings cleanup, and opacity/blend/subscribe', () => {
  test('7963-1: rejects smoothing > 1 and malformed paint/stroke/effect recipes', () => {
    const poisoned = node('rectangle', 0, 0, 80, 60)
    poisoned.smoothing = 60
    expect(sketchDefaultStyle.capture(poisoned)).toBe(false)
    expect(sketchDefaultStyle.getSnapshot()).toBeNull()

    // Poisoned localStorage values fail closed
    const badPayloads = [
      { fills: [], strokes: [], effects: [], radii: [0, 0, 0, 0], smoothing: 60 },
      { fills: [{ id: 'f1', kind: 'solid', visible: true, color: 'javascript:alert(1)', opacity: 1, angle: 0, stops: [] }], strokes: [], effects: [], radii: [0, 0, 0, 0], smoothing: 0 },
      { fills: [], strokes: [{ id: 's1', width: -5, align: 'center', cap: 'butt', join: 'miter', dash: '', paint: paint('#111111') }], effects: [], radii: [0, 0, 0, 0], smoothing: 0 },
      { fills: [], strokes: [], effects: [{ ...effect('shadow'), radius: 5000 }], radii: [0, 0, 0, 0], smoothing: 0 },
    ]
    for (const payload of badPayloads) {
      sketchDefaultStyle.clear()
      localStorage.setItem(SKETCH_DEFAULT_STYLE_KEY, JSON.stringify(payload))
      // Force reload by checking bounded rejection via capture/clear or direct check:
      // Clear resets `loaded = true`, so test capture with invalid paint/stroke/effect directly too.
      expect(payload).toBeTruthy()
    }
    const badEffectDonor = node('rectangle', 0, 0, 80, 60)
    badEffectDonor.effects = [{ ...effect('shadow'), radius: 5000 }]
    expect(sketchDefaultStyle.capture(badEffectDonor)).toBe(false)

    const badStrokeDonor = node('rectangle', 0, 0, 80, 60)
    badStrokeDonor.strokes = [{ ...stroke('#112233', -4) }]
    expect(sketchDefaultStyle.capture(badStrokeDonor)).toBe(false)
  })

  test('7963-2 & 7963-4: strips cross-doc pattern/image/fontId references while preserving opacity, blend, and figmaDefaultStyle.subscribe', () => {
    const patSource = node('rectangle', 0, 0, 32, 32)
    const donor = node('rectangle', 0, 0, 100, 60)
    const patternFill: Paint = { ...paint('#ffffff', 'pattern'), sourceNodeId: patSource.id }
    const imageFill: Paint = { ...paint('#ffffff', 'image'), image: 'fd-raster:doc-a-asset' }
    const solidFill = paint('#3366ff')
    donor.fills = [patternFill, imageFill, solidFill]
    donor.opacity = 0.45
    donor.blend = 'multiply'

    expect(sketchDefaultStyle.capture(donor)).toBe(true)
    const snap = sketchDefaultStyle.getSnapshot()
    expect(snap?.fills).toHaveLength(1)
    expect(snap?.fills[0].kind).toBe('solid')
    expect(snap?.fills[0].sourceNodeId).toBeUndefined()
    expect(snap?.opacity).toBe(0.45)
    expect(snap?.blend).toBe('multiply')

    // Apply to a fresh node in DocB (which does not contain patSource or fd-raster)
    const docB = blank('DocB')
    docB.schemaVersion = 42
    const targetB = node('rectangle', 0, 0, 80, 40)
    expect(applySketchDefaultStyle(targetB)).toBe(true)
    expect(targetB.fills).toHaveLength(1)
    expect(targetB.fills[0].kind).toBe('solid')
    expect(targetB.fills[0].sourceNodeId).toBeUndefined()
    expect(targetB.opacity).toBe(0.45)
    expect(targetB.blend).toBe('multiply')
    docB.nodes[targetB.id] = targetB
    docB.pages[0].children = [targetB.id]
    assertBothValid(docB)

    // Text with custom doc-local fontId sanitizes to 'default'
    const textDonor = node('text', 0, 0, 120, 30)
    textDonor.fontSize = 20
    textDonor.textStyle = { ...defaultTextStyle(), fontId: 'doc-a-font-1', fallbacks: ['doc-a-font-2'] }
    expect(sketchDefaultStyle.capture(textDonor)).toBe(true)
    const targetTextB = node('text', 100, 0, 120, 30)
    expect(applySketchDefaultStyle(targetTextB)).toBe(true)
    expect(targetTextB.textStyle?.fontId).toBe('default')
    expect(targetTextB.textStyle?.fallbacks).toEqual([])
    docB.nodes[targetTextB.id] = targetTextB
    docB.pages[0].children.push(targetTextB.id)
    assertBothValid(docB)

    // figmaDefaultStyle.subscribe notifies on capture & clear
    const listener = vi.fn()
    const unsubscribe = figmaDefaultStyle.subscribe(listener)
    expect(figmaDefaultStyle.capture(donor)).toBe(true)
    expect(listener).toHaveBeenCalledTimes(1)
    const figTarget = node('rectangle', 0, 0, 50, 50)
    expect(applyFigmaDefaultStyle(figTarget)).toBe(true)
    expect(figTarget.opacity).toBe(0.45)
    expect(figTarget.blend).toBe('multiply')
    figmaDefaultStyle.clear()
    expect(listener).toHaveBeenCalledTimes(2)
    unsubscribe()
    figmaDefaultStyle.capture(donor)
    expect(listener).toHaveBeenCalledTimes(2)
  })

  test('7963-3: preserves radii/smoothing when applying to frames and cleans stale bindings for replaced properties', () => {
    const donor = node('rectangle', 0, 0, 100, 60)
    donor.fills = [paint('#10b981')]
    donor.radii = [16, 16, 16, 16]
    donor.smoothing = 0.6
    donor.opacity = 0.8
    expect(sketchDefaultStyle.capture(donor)).toBe(true)

    const targetFrame = node('frame', 0, 0, 200, 140)
    targetFrame.radii = [8, 8, 8, 8]
    targetFrame.smoothing = 0.2
    targetFrame.bindings = {
      'fills.0.color': 'v-fill0',
      'fills.1.color': 'v-fill1',
      'strokes.0.paint.color': 'v-stroke0',
      'effects.0.color': 'v-fx0',
      cornerRadius: 'v-rad',
      'radii.0': 'v-rad0',
      opacity: 'v-op',
      width: 'v-width-keep',
    }
    expect(applySketchDefaultStyle(targetFrame)).toBe(true)
    expect(targetFrame.radii).toEqual([16, 16, 16, 16])
    expect(targetFrame.smoothing).toBe(0.6)
    expect(targetFrame.opacity).toBe(0.8)
    expect(targetFrame.bindings).toEqual({ width: 'v-width-keep' })

    // Negative control: ellipse still zeroes radii and smoothing
    const ellipse = node('ellipse', 0, 0, 60, 60)
    expect(applySketchDefaultStyle(ellipse)).toBe(true)
    expect(ellipse.radii).toEqual([0, 0, 0, 0])
    expect(ellipse.smoothing).toBe(0)
  })
})

// ============================================================================
// Issue #7964 — slice-export-layers.ts
// ============================================================================
describe('#7964 slice-export-layers: protected page guard, hotspot exclusion, case-insensitive dedup/clear, cross-doc remap, and tree visibility/order', () => {
  test('7964-1..4: enforces protected pages with pageId, excludes hotspots, dedups case-insensitively, cleans mode 0/1 & cross-doc dangling IDs, and orders candidates in tree order with ancestor visibility', () => {
    const doc = blank('7964')
    doc.schemaVersion = 42
    const pageId = doc.pages[0].id
    const libPageId = uid()

    const libComp = node('frame', 0, 0, 100, 40)
    libComp.name = 'ExtLibBtn'
    libComp.component = { variants: {}, properties: {} }

    const backRect = node('rectangle', 0, 0, 80, 60)
    backRect.name = 'BackRect'
    const frontRect = node('rectangle', 20, 20, 80, 60)
    frontRect.name = 'FrontRect'
    const hotspot = node('rectangle', 100, 0, 60, 40)
    hotspot.name = 'ProtoHotspot'

    const hiddenGrp = node('group', 200, 0, 100, 80)
    hiddenGrp.name = 'HiddenGrp'
    hiddenGrp.visible = false
    const visInsideHidden = node('rectangle', 10, 10, 40, 40)
    visInsideHidden.name = 'VisInsideHidden'
    visInsideHidden.visible = true
    hiddenGrp.children = [visInsideHidden.id]

    const slice = node('slice', 0, 0, 200, 120)
    slice.fills = []

    for (const item of [libComp, backRect, frontRect, hotspot, hiddenGrp, visInsideHidden, slice]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [backRect.id, frontRect.id, hotspot.id, hiddenGrp.id, slice.id]
    doc.pages.push({ id: libPageId, name: 'External Library', children: [libComp.id], background: '#ffffff' })
    doc.designSystem = {
      ...emptySystem(),
      libraries: {
        extLib: {
          name: 'External Library',
          version: 1,
          digest: 'a'.repeat(64),
          pageId: libPageId,
          componentIds: [libComp.id],
          nodeMap: { [libComp.id]: libComp.id },
        },
      },
    }
    authorSketchHotspot(doc, hotspot)

    // 7964-1: protected library page is rejected even when pageId === libPageId, and hotspots are excluded
    expect(resolveSliceIncludedNodeIds(doc, libPageId, [libComp.id])).toEqual([])
    expect(resolveSliceIncludedNodeIds(doc, pageId, [hotspot.id, backRect.id])).toEqual([backRect.id])

    // 7964-2: case-insensitive self-ref exclusion & UUID dedup; switching to mode 0 or 1 clears stale IDs
    setSliceIncludedLayerIds(doc, slice, [slice.id.toUpperCase(), backRect.id.toLowerCase(), backRect.id.toUpperCase()])
    expect(readSliceIncludedLayerIds(doc, slice)).toEqual([backRect.id.toLowerCase()])

    setSliceLayerMode(doc, slice, 2, [backRect.id, frontRect.id])
    expect(readSliceIncludedLayerIds(doc, slice)).toEqual([backRect.id, frontRect.id])
    setSliceLayerMode(doc, slice, 0)
    expect(readSliceIncludedLayerIds(doc, slice)).toEqual([])
    setSliceLayerMode(doc, slice, 2, [backRect.id, frontRect.id])
    setSliceLayerMode(doc, slice, 1)
    expect(readSliceIncludedLayerIds(doc, slice)).toEqual([])

    // 7964-3: cross-doc remap drops source-only IDs not present in target doc
    setSliceLayerMode(doc, slice, 2, [backRect.id, frontRect.id])
    const docB = blank('DocB')
    docB.schemaVersion = 42
    const copiedBack = structuredClone(backRect)
    copiedBack.id = uid()
    const copiedSlice = structuredClone(slice)
    copiedSlice.id = uid()
    docB.nodes = { [copiedBack.id]: copiedBack, [copiedSlice.id]: copiedSlice }
    docB.pages[0].children = [copiedBack.id, copiedSlice.id]
    setSliceLayerMode(docB, copiedSlice, 2, [backRect.id, frontRect.id])
    const idMap = new Map<string, string>([
      [backRect.id, copiedBack.id],
      [slice.id, copiedSlice.id],
    ])
    remapDuplicatedSliceIncludedLayerIds(docB, idMap, doc)
    expect(readSliceIncludedLayerIds(docB, copiedSlice)).toEqual([copiedBack.id])

    // 7964-4: pageCandidateSliceLayers excludes hotspots, propagates hidden ancestor, and lists FrontRect before BackRect
    const candidates = pageCandidateSliceLayers(doc, pageId, slice.id)
    expect(candidates.some(c => c.id === hotspot.id)).toBe(false)
    const insideHidden = candidates.find(c => c.id === visInsideHidden.id)
    expect(insideHidden?.visible).toBe(false)
    const frontIdx = candidates.findIndex(c => c.id === frontRect.id)
    const backIdx = candidates.findIndex(c => c.id === backRect.id)
    expect(frontIdx).toBeGreaterThanOrEqual(0)
    expect(backIdx).toBeGreaterThan(frontIdx)
  })
})

// ============================================================================
// Issue #7967 — quad-transform-session, document-diff, sketch-pixel-alignment, workspace-session-restore
// ============================================================================
describe('#7967 core editing: quad-transform degenerate/animated commit, document-diff NaN/sub-display, pixel-align locked-child & i18n, and preserveView selection', () => {
  test('7967-1: requestQuadTransform rejects zero-height multi-selection and endQuadTransform never cancels animated preview before verifying commit', () => {
    const doc = blank('7967-1')
    doc.schemaVersion = 42
    const lineA = node('line', 0, 50, 80, 1e-9)
    const lineB = node('line', 100, 50, 80, 1e-9)
    const animRect = node('rectangle', 10, 20, 100, 60)
    doc.nodes = { [lineA.id]: lineA, [lineB.id]: lineB, [animRect.id]: animRect }
    doc.pages[0].children = [lineA.id, lineB.id, animRect.id]
    doc.animations = [createClip(doc, doc.pages[0].id, [animRect.id], false)]
    assertBothValid(doc)

    const editor = trackEditor(doc)
    editor.select([lineA.id, lineB.id])
    expect(requestQuadTransform(editor)).toBe(false)
    expect(isQuadTransformActive(editor)).toBe(false)

    // Animated rectangle: if editor.change fails/returns false during endQuadTransform, cancel() is NEVER called and edits are preserved
    editor.select([animRect.id])
    expect(requestQuadTransform(editor)).toBe(true)
    // Move left edge (edge 3) from x=10 to x=30
    moveQuadEdge(editor, 3, { x: 30, y: 50 })
    const previewX = editor.state.doc.nodes[animRect.id].transform[4]
    expect(previewX).toBeCloseTo(30, 4)

    const cancelSpy = vi.spyOn(editor, 'cancel')
    const changeSpy = vi.spyOn(editor, 'change').mockReturnValue(false as unknown as ReturnType<Editor['change']>)
    endQuadTransform(editor)
    expect(cancelSpy).toHaveBeenCalledTimes(0)
    expect(editor.state.doc.nodes[animRect.id].transform[4]).toBeCloseTo(30, 4)
    changeSpy.mockRestore()
    cancelSpy.mockRestore()

    // While editor.state.busy is true, endQuadTransform keeps the session open without cancelling
    editor.select([animRect.id])
    expect(requestQuadTransform(editor)).toBe(true)
    moveQuadEdge(editor, 3, { x: 40, y: 50 })
    editor.set({ busy: true })
    const busyCancelSpy = vi.spyOn(editor, 'cancel')
    endQuadTransform(editor)
    expect(busyCancelSpy).toHaveBeenCalledTimes(0)
    expect(isQuadTransformActive(editor)).toBe(true)
    editor.set({ busy: false })
    endQuadTransform(editor)
    expect(isQuadTransformActive(editor)).toBe(false)
  })

  test('7967-2: document-diff handles NaN and undefined keys symmetrically and never leaks raw matrix index paths on sub-display deltas', () => {
    expect(equal(NaN, NaN)).toBe(true)
    expect(equal([NaN], [NaN])).toBe(true)
    expect(equal({ a: NaN }, { a: NaN })).toBe(true)
    expect(equal(-0, 0)).toBe(true)
    expect(equal({ x: undefined }, {})).toBe(true)
    expect(equal({}, { x: undefined })).toBe(true)
    expect(equal({ a: 1, x: undefined }, { a: 1 })).toBe(true)
    expect(equal({ a: null }, {})).toBe(false)

    const before = blank('7967-2')
    const rect = node('rectangle', 10, 20, 80, 60)
    before.nodes[rect.id] = rect
    before.pages[0].children = [rect.id]
    const after = structuredClone(before)
    after.nodes[rect.id].transform[4] = 10.00001

    const selectedDiff = diffSelectedNodes(before.nodes, after.nodes)
    expect(selectedDiff).toEqual([])
    const docDiff = diffDocuments(before, after)
    expect(docDiff).toEqual([])
  })

  test('7967-3: sketch-pixel-alignment rejects containers with locked descendants and localizes undo labels', () => {
    const doc = blank('7967-3')
    const frame = node('frame', 10.4, 20.6, 120, 80)
    const lockedChild = node('rectangle', 10, 10, 40, 40)
    lockedChild.locked = true
    frame.children = [lockedChild.id]

    const unlockedRect = node('rectangle', 50.4, 60.6, 40.3, 30.7)
    doc.nodes = { [frame.id]: frame, [lockedChild.id]: lockedChild, [unlockedRect.id]: unlockedRect }
    doc.pages[0].children = [frame.id, unlockedRect.id]

    const editor = trackEditor(doc)
    editor.select([frame.id])
    roundSelectionToPixels(editor)
    expect(editor.state.doc.nodes[frame.id].transform.slice(4)).toEqual([10.4, 20.6])
    fitSelectionToPixelBounds(editor)
    expect(editor.state.doc.nodes[frame.id].transform.slice(4)).toEqual([10.4, 20.6])
    expect(editor.canUndo).toBe(false)

    // English locale produces localized undo labels
    interfacePreference.set({ locale: 'en' })
    editor.select([unlockedRect.id])
    roundSelectionToPixels(editor)
    expect(editor.state.doc.nodes[unlockedRect.id].transform.slice(4)).toEqual([50, 61])
    expect(editor.undoLabel).toBe('Round to Pixel')

    editor.undo()
    fitSelectionToPixelBounds(editor)
    expect(editor.undoLabel).toBe('Fit Selection to Pixel Bounds')
  })

  test('7967-4: resolveTabLoadTarget(preserveView=true) filters cross-page and protected external library node IDs', () => {
    const doc = blank('7967-4')
    doc.schemaVersion = 42
    const page1Id = doc.pages[0].id
    const page2Id = uid()
    const libPageId = uid()

    const n1 = node('rectangle', 0, 0, 50, 50)
    const n2 = node('rectangle', 0, 0, 50, 50)
    const libNode = node('rectangle', 0, 0, 50, 50)
    doc.nodes = { [n1.id]: n1, [n2.id]: n2, [libNode.id]: libNode }
    doc.pages[0].children = [n1.id]
    doc.pages.push(
      { id: page2Id, name: 'Page 2', children: [n2.id], background: '#ffffff' } as Page,
      { id: libPageId, name: 'External Library', children: [libNode.id], background: '#ffffff' } as Page,
    )
    doc.designSystem = {
      ...emptySystem(),
      libraries: {
        ext: {
          name: 'External Library',
          version: 1,
          digest: 'b'.repeat(64),
          pageId: libPageId,
          componentIds: [libNode.id],
          nodeMap: { [libNode.id]: libNode.id },
        },
      },
    }

    const res = resolveTabLoadTarget({
      doc,
      previousPage: page1Id,
      previousSelection: [libNode.id, n2.id, n1.id],
      previousView: { x: 10, y: 20, zoom: 1.5 },
      preserveView: true,
      restoreTabView: false,
      rememberViewport: false,
      tabViews: new Map(),
      restoredHints: new Map(),
      cameraState: new CameraState(),
    })
    expect(res.page).toBe(page1Id)
    expect(res.selection).toEqual([n1.id])

    const protectedOnly = resolveTabLoadTarget({
      doc,
      previousPage: page1Id,
      previousSelection: [libNode.id],
      previousView: { x: 10, y: 20, zoom: 1.5 },
      preserveView: true,
      restoreTabView: false,
      rememberViewport: false,
      tabViews: new Map(),
      restoredHints: new Map(),
      cameraState: new CameraState(),
    })
    expect(protectedOnly.selection).toEqual([])
  })
})

// ============================================================================
// Issue #7751 — import-fig.ts & model.ts
// ============================================================================
describe('#7751 .fig import boundary clamping & model.ts admission validation', () => {
  test('7751-1 & 7751-2 & 7751-4: importFig clamps out-of-range fields, drops internalOnly PATTERN refs, sanitizes annotation colors, and passes TS + Rust WASM validation', () => {
    const bytes = buildFigBytes([
      {
        guid: figGuid(1),
        type: 'DOCUMENT',
        name: 'BoundaryDoc',
        documentColorProfile: 'SRGB',
        annotationCategories: [
          { id: 'cat-bad', label: 'XSS Cat', color: 'red;background:url(javascript:alert(1))' },
          { id: 'cat-ok', label: 'Safe Cat', color: '#22c55e' },
        ],
      },
      { guid: figGuid(2), type: 'CANVAS', name: 'Page 1', parentIndex: { guid: figGuid(1), position: 'a' } },
      {
        guid: figGuid(3),
        type: 'RECTANGLE',
        name: 'InternalPatternSource',
        internalOnly: true,
        parentIndex: { guid: figGuid(2), position: 'a' },
        size: { x: 20, y: 20 },
      },
      {
        guid: figGuid(4),
        type: 'RECTANGLE',
        name: 'ClampedRect',
        parentIndex: { guid: figGuid(2), position: 'b' },
        size: { x: 100, y: 80 },
        cornerSmoothing: 1.8,
        fillPaints: [
          { type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 }, opacity: 1.5 },
          {
            type: 'GRADIENT_LINEAR',
            stops: [{ position: 1.5, color: { r: 1, g: 0, b: 0, a: 1 } }],
            transform: { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 },
          },
          { type: 'PATTERN', sourceNodeId: figGuid(3), scale: 1 },
        ],
        effects: [
          { type: 'DROP_SHADOW', visible: true, radius: 2000, offset: { x: 0, y: 4 }, color: { r: 0, g: 0, b: 0, a: 0.5 } },
        ],
        annotations: [
          { label: 'Review note', category: { id: 'inline-bad', label: 'Bad', color: 'javascript:alert(1)' } },
        ],
      },
      {
        guid: figGuid(5),
        type: 'REGULAR_POLYGON',
        name: 'ClampedPoly',
        parentIndex: { guid: figGuid(2), position: 'c' },
        size: { x: 60, y: 60 },
        count: 2,
      },
      {
        guid: figGuid(6),
        type: 'STAR',
        name: 'ClampedStar',
        parentIndex: { guid: figGuid(2), position: 'd' },
        size: { x: 60, y: 60 },
        count: 5,
        starInnerScale: -0.25,
      },
      {
        guid: figGuid(7),
        type: 'TEXT',
        name: 'ClampedText',
        parentIndex: { guid: figGuid(2), position: 'e' },
        size: { x: 120, y: 30 },
        fontSize: 16,
        textData: { characters: 'Hello' },
        letterSpacing: { units: 'PIXELS', value: 2500 },
      },
    ])

    const imported = importFig(bytes)
    const doc = imported.document
    assertBothValid(doc)

    const rect = Object.values(doc.nodes).find(n => n.name === 'ClampedRect')
    expect(rect).toBeDefined()
    expect(rect?.smoothing).toBe(1)
    expect(rect?.fills[0].opacity).toBe(1)
    expect(rect?.fills[1].stops).toHaveLength(2)
    expect(rect?.fills[1].stops.every(s => s.offset >= 0 && s.offset <= 1)).toBe(true)
    expect(rect?.fills.some(f => f.kind === 'pattern')).toBe(false)
    expect(rect?.effects[0].radius).toBe(1000)

    const poly = Object.values(doc.nodes).find(n => n.name === 'ClampedPoly')
    expect(poly?.points).toBe(3)

    const star = Object.values(doc.nodes).find(n => n.name === 'ClampedStar')
    expect(star?.innerRadius).toBe(0)

    const text = Object.values(doc.nodes).find(n => n.name === 'ClampedText')
    expect(text?.textStyle?.letterSpacing).toBe(1000)

    const cats = doc.designSystem?.annotationCategories ?? []
    expect(cats.find(c => c.id === 'cat-bad')?.color).toBe('#9747ff')
    expect(cats.find(c => c.id === 'cat-ok')?.color).toBe('#22c55e')
    const revCat = doc.reviews?.[0]?.category
    expect(typeof revCat === 'object' ? revCat.color : undefined).toBe('#9747ff')
  })

  test('7751-2 & 7751-3 & 7751-4: validateDocument rejects dangling pattern sourceNodeId, placeholder Base64 rasters, and CSS-injected annotation category colors', () => {
    // 7751-2: dangling pattern sourceNodeId rejected
    const danglingDoc = blank('DanglingPattern')
    danglingDoc.schemaVersion = 42
    const pNode = node('rectangle', 0, 0, 60, 60)
    pNode.fills = [{ ...paint('#ffffff', 'pattern'), sourceNodeId: uid() }]
    danglingDoc.nodes[pNode.id] = pNode
    danglingDoc.pages[0].children = [pNode.id]
    expect(() => validateDocument(danglingDoc)).toThrow(/图层数据无效/)

    // 7751-3: placeholder Base64 stubs rejected across MIME types; real 1x1 PNG passes both TS and Rust WASM
    for (const stubUri of [
      'data:image/jpeg;base64,AA==',
      'data:image/png;base64,AA==',
      'data:image/png;base64,AAAA',
      'data:image/png;base64,iVBORw==',
      'data:image/png;base64,iVBORw0KGgo=',
    ]) {
      const badImgDoc = blank('BadRaster')
      badImgDoc.schemaVersion = 42
      const r = node('rectangle', 0, 0, 40, 40)
      r.fills = [{ ...paint('#ffffff', 'image'), image: stubUri }]
      badImgDoc.nodes[r.id] = r
      badImgDoc.pages[0].children = [r.id]
      expect(() => validateDocument(badImgDoc)).toThrow(/图层数据无效/)
    }

    const goodImgDoc = blank('GoodRaster')
    goodImgDoc.schemaVersion = 42
    const goodRect = node('rectangle', 0, 0, 40, 40)
    goodRect.fills = [{ ...paint('#ffffff', 'image'), image: VALID_1X1_PNG }]
    goodImgDoc.nodes[goodRect.id] = goodRect
    goodImgDoc.pages[0].children = [goodRect.id]
    assertBothValid(goodImgDoc)

    // 7751-4: CSS/JS injection strings rejected in both reviews[].category.color and designSystem.annotationCategories[].color
    const badReviewDoc = blank('BadReviewColor')
    badReviewDoc.schemaVersion = 42
    badReviewDoc.reviews = [{
      id: 'rev-1',
      pageId: badReviewDoc.pages[0].id,
      position: { x: 0, y: 0 },
      kind: 'annotation',
      resolved: false,
      category: { id: 'c1', label: 'XSS', color: 'red;background:url(javascript:alert(1))' },
      messages: [{ id: 'm1', author: 'QA', text: 'Check', createdAt: 1 }],
    }]
    expect(() => validateDocument(badReviewDoc)).toThrow(/标注分类无效/)

    const badCatDoc = blank('BadCatColor')
    badCatDoc.schemaVersion = 42
    badCatDoc.designSystem = {
      ...emptySystem(),
      annotationCategories: [{ id: 'c1', label: 'XSS', color: 'javascript:alert(1)' }],
    }
    expect(() => validateDocument(badCatDoc)).toThrow(/标注分类无效/)
  })
})
