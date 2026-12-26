// @vitest-environment jsdom
// Round-18C P1 regression suite:
// - #7390: Dev Mode SwiftUI & Compose absolute ("Ignore Auto Layout") children float in overlay/Box without occupying VStack/Column flow slots
// - #7384: Sketch context menu Text on Path, rotated artboard placement, protected library page rejection, nested frame template guard
// - #7383: Eyedropper bindFigmaColorReference ancestor lock, Sketch allowsOverrides:false / disabledOverrides, Sketch Layer Style retention, overridden style ref skip
// - #7382: Vector vertex K-scale bounds/transform renormalization, cornerSource.radii scaling, instanceOrigin rejection
// - #7392: ResidentCompositeSurface colorSpace propagation, 2D explicit sRGB imageData guard, Display P3 loupe secondary readout, parseable P3 clipboard copy
// - #7393: Atomic mixed-lock rejection for vector vertex K-scale, text-case-*, text-underline/strikethrough, and detach-text-on-path (including locked parent)
import React, { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  bindFigmaColorReference,
  canvasContentPixelAt,
  canvasContentPixelGrid,
  canvasPixelAt,
  figmaEyedropperReferenceForNode,
  pickSelectionColor,
  acceptCanvasColor,
  useCanvasColorPicker,
} from './canvas-color-picker'
import { canvasContextItems } from './canvas-menu-model'
import { parsePickerColor } from './color-field'
import { createMain, insertInstance } from './components'
import { generateDevCode } from './dev-codegen'
import { devHandoffCode } from './dev-handoff'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { apply, allParents, bounds, boxPoints, worldMatrix } from './geometry'
import { interfacePreference } from './interface-preference'
import { contentPlane, registerContentPlane } from './kernel/content-plane'
import { displaySurfaceSpaceCode } from './kernel/display-presentation-plan'
import { ResidentCompositeSurface } from './kernel/ResidentCompositeSurface'
import {
  blank,
  blankForLocale,
  defaultLayout,
  defaultSizing,
  effect,
  node,
  paint,
  stroke,
  uid,
  validateDocument,
  type DesignDocument,
  type DesignNode,
} from './model'
import { setSketchNodeBinding } from './sketch-node-bindings'
import {
  canAttachOrToggleSketchTextOnPath,
  canToggleSketchTemplate,
  createNewSketchFrameFromLayers,
} from './sketch-context-menu-items'
import { shortcutPreference } from './shortcut-preference'
import { editablePointCorners, setEditablePointCorners } from './vector-point-corners'
import { vectorVertexKey } from './vector-vertex-key'
import {
  scaleSelectedVectorVertices,
  selectedVectorScaleFrame,
} from './vector-vertex-scale'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const editors: Editor[] = []
let root: Root | undefined
let mount: HTMLDivElement | undefined

function track(editor: Editor): Editor {
  editors.push(editor)
  return editor
}

beforeEach(() => {
  interfacePreference.reset()
  shortcutPreference.reset()
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  if (root) {
    await act(async () => {
      root?.unmount()
    })
  }
  root = undefined
  mount?.remove()
  mount = undefined
  while (editors.length) editors.pop()?.dispose()
  interfacePreference.reset()
  shortcutPreference.reset()
  vi.restoreAllMocks()
})

describe('#7390: Dev Mode SwiftUI & Compose isolate Ignore Auto Layout (sizing.absolute) children out of flow stacks', () => {
  function buildReproDoc(): { doc: DesignDocument; outerId: string; rightRailId: string } {
    const doc = blank('SwiftUI Absolute Badge')
    const outer = node('frame', 0, 0, 507, 292)
    outer.name = 'Outer'
    outer.layout = { ...defaultLayout(), mode: 'horizontal', gap: 16, padding: [23, 23, 23, 23], align: 'start', justify: 'start' }

    const leftRail = node('frame', 0, 0, 237, 246)
    leftRail.name = 'Left Rail'
    leftRail.layout = { ...defaultLayout(), mode: 'vertical', gap: 12, padding: [14, 14, 14, 14], align: 'start', justify: 'start' }

    const rightRail = node('frame', 0, 0, 208, 246)
    rightRail.name = 'Right Rail'
    rightRail.layout = { ...defaultLayout(), mode: 'vertical', gap: 12, padding: [14, 14, 14, 14], align: 'start', justify: 'start' }
    rightRail.fills = [paint('#f3f4f6')]

    const rightGreen = node('rectangle', 14, 14, 112, 42)
    rightGreen.name = 'Right Green'
    rightGreen.fills = [paint('#22c55e')]

    const absBadge = node('rectangle', 137, 15, 55, 36)
    absBadge.name = 'Absolute Badge'
    absBadge.fills = [paint('#ec4899')]
    absBadge.sizing = { ...defaultSizing(), absolute: true }

    const rightBlue = node('rectangle', 14, 68, 112, 48)
    rightBlue.name = 'Right Blue'
    rightBlue.fills = [paint('#3b82f6')]

    rightRail.children = [rightGreen.id, absBadge.id, rightBlue.id]
    outer.children = [leftRail.id, rightRail.id]
    doc.nodes = {
      [outer.id]: outer,
      [leftRail.id]: leftRail,
      [rightRail.id]: rightRail,
      [rightGreen.id]: rightGreen,
      [absBadge.id]: absBadge,
      [rightBlue.id]: rightBlue,
    }
    doc.pages[0].children = [outer.id]
    validateDocument(doc)
    return { doc, outerId: outer.id, rightRailId: rightRail.id }
  }

  test('SwiftUI generateDevCode & devHandoffCode place absolute badge in .overlay(alignment: .topLeading) outside VStack', () => {
    const { doc, rightRailId } = buildReproDoc()
    const pageId = doc.pages[0].id

    const swift = generateDevCode(doc, { pageId, nodeIds: [rightRailId], platform: 'swiftui', unit: 'pt', unitScale: 1 })
    const vstackStart = swift.indexOf('VStack(alignment: .leading, spacing: 12) {')
    const overlayStart = swift.indexOf('.overlay(alignment: .topLeading) {')
    expect(vstackStart).toBeGreaterThanOrEqual(0)
    expect(overlayStart).toBeGreaterThan(vstackStart)
    const vstackBody = swift.slice(vstackStart, overlayStart)
    const overlayBody = swift.slice(overlayStart)

    // VStack contains ONLY Right Green (112x42) and Right Blue (112x48); never the 55x36 absolute badge.
    expect(vstackBody).toContain('.frame(width: 112, height: 42)')
    expect(vstackBody).toContain('.frame(width: 112, height: 48)')
    expect(vstackBody).not.toContain('.frame(width: 55, height: 36)')
    expect(vstackBody).not.toContain('.offset(x: 137, y: 15)')

    // Overlay holds the 55x36 badge at exact parent-local (137, 15).
    expect(overlayBody).toContain('.frame(width: 55, height: 36)')
    expect(overlayBody).toContain('.offset(x: 137, y: 15)')
    // Overlay is emitted after .frame(width: 208, height: 246) so (137, 15) is relative to the rail's top-leading corner, not padded content.
    expect(swift.indexOf('.frame(width: 208, height: 246)')).toBeLessThan(overlayStart)

    // devHandoffCode SwiftUI also excludes the absolute badge from VStack and puts it in .overlay(alignment: .topLeading).
    const handoffSwift = devHandoffCode(doc, pageId, [rightRailId], 'swiftui', 'pt').text
    const hVstackStart = handoffSwift.indexOf('VStack(alignment: .leading, spacing: 12) {')
    const hOverlayStart = handoffSwift.indexOf('.overlay(alignment: .topLeading) {')
    expect(hVstackStart).toBeGreaterThanOrEqual(0)
    expect(hOverlayStart).toBeGreaterThan(hVstackStart)
    expect(handoffSwift.slice(hVstackStart, hOverlayStart)).not.toContain('Absolute Badge')
    expect(handoffSwift.slice(hOverlayStart)).toContain('Absolute Badge')
    expect(handoffSwift.slice(hOverlayStart)).toContain('.offset(x: 137, y: 15)')
  })

  test('Compose generateDevCode & devHandoffCode wrap flow Column and absolute badge as Box siblings so badge takes no Column slot', () => {
    const { doc, rightRailId } = buildReproDoc()
    const pageId = doc.pages[0].id

    const compose = generateDevCode(doc, { pageId, nodeIds: [rightRailId], platform: 'compose', unit: 'dp', unitScale: 1 })
    expect(compose).toContain('Box(')
    const colStart = compose.indexOf('Column(')
    expect(colStart).toBeGreaterThan(compose.indexOf('Box('))
    // Badge offset appears AFTER the Column block closes, as a sibling inside Box.
    const badgeOffset = compose.indexOf('.offset(x = 137.dp, y = 15.dp)')
    expect(badgeOffset).toBeGreaterThan(colStart)
    const betweenColAndBadge = compose.slice(colStart, badgeOffset)
    expect(betweenColAndBadge).toContain('.size(width = 112.dp, height = 42.dp)')
    expect(betweenColAndBadge).toContain('.size(width = 112.dp, height = 48.dp)')
    expect(betweenColAndBadge).not.toContain('.size(width = 55.dp, height = 36.dp)')

    const handoffCompose = devHandoffCode(doc, pageId, [rightRailId], 'compose', 'dp').text
    const hcColStart = handoffCompose.indexOf('Column(')
    const hcBadgeAt = handoffCompose.indexOf('// Absolute Badge')
    expect(hcColStart).toBeGreaterThanOrEqual(0)
    expect(hcBadgeAt).toBeGreaterThan(hcColStart)
    expect(handoffCompose.slice(hcColStart, hcBadgeAt)).not.toContain('Absolute Badge')
    expect(handoffCompose.slice(hcBadgeAt)).toContain('.offset(x = 137.dp, y = 15.dp)')
  })

  test('SwiftUI handles multiple absolute children in one auto-layout container via ZStack inside .overlay(alignment: .topLeading)', () => {
    const { doc, rightRailId } = buildReproDoc()
    const secondBadge = node('rectangle', 10, 180, 40, 20)
    secondBadge.name = 'Second Badge'
    secondBadge.fills = [paint('#eab308')]
    secondBadge.sizing = { ...defaultSizing(), absolute: true }
    doc.nodes[secondBadge.id] = secondBadge
    doc.nodes[rightRailId].children.push(secondBadge.id)
    validateDocument(doc)

    const swift = generateDevCode(doc, { pageId: doc.pages[0].id, nodeIds: [rightRailId], platform: 'swiftui', unit: 'pt', unitScale: 1 })
    const overlayStart = swift.indexOf('.overlay(alignment: .topLeading) {')
    expect(overlayStart).toBeGreaterThan(0)
    const overlayBody = swift.slice(overlayStart)
    expect(overlayBody).toContain('ZStack(alignment: .topLeading) {')
    expect(overlayBody).toContain('.offset(x: 137, y: 15)')
    expect(overlayBody).toContain('.offset(x: 10, y: 180)')
  })
})

describe('#7384: Sketch standard context menu Text on Path, rotated frame placement, read-only library page, and nested template guards', () => {
  test('canAttachOrToggleSketchTextOnPath requires either solo text with textPath or text + path shape', () => {
    const doc = blank('Text on Path guards')
    doc.schemaVersion = 10
    const t1 = node('text', 0, 0, 120, 30)
    t1.text = 'Solo'
    const t2 = node('text', 0, 40, 120, 30)
    t2.text = 'Second'
    const rect = node('rectangle', 0, 80, 120, 60)
    const attached = node('text', 0, 160, 120, 30)
    attached.text = 'Attached'
    attached.textPath = {
      network: {
        vertices: [{ id: 'p0', x: 0, y: 0 }, { id: 'p1', x: 100, y: 0 }],
        edges: [{ id: 'e0', from: 'p0', to: 'p1' }],
        fillRule: 'nonzero',
      },
      offset: 0,
      normal: 0,
      reverse: false,
    }
    doc.nodes = { [t1.id]: t1, [t2.id]: t2, [rect.id]: rect, [attached.id]: attached }
    doc.pages[0].children = [t1.id, t2.id, rect.id, attached.id]
    validateDocument(doc)
    const parents = allParents(doc)

    // Solo plain text and two plain texts (no path shape) must NOT enable Text on Path.
    expect(canAttachOrToggleSketchTextOnPath(doc, [t1], parents)).toBe(false)
    expect(canAttachOrToggleSketchTextOnPath(doc, [t1, t2], parents)).toBe(false)

    // Solo text that already has textPath MAY toggle detach.
    expect(canAttachOrToggleSketchTextOnPath(doc, [attached], parents)).toBe(true)

    // Text + valid path shape enables Text on Path.
    expect(canAttachOrToggleSketchTextOnPath(doc, [t1, rect], parents)).toBe(true)

    // Menu item reflects disabled: true when only 1 plain text layer is selected.
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const editor = track(new Editor(doc))
    editor.select([t1.id])
    const items = canvasContextItems(editor, { profile: 'sketch-like', platform: 'mac', uiMode: 'sketch' }, 'sketch', 'canvas')
    expect(items.find(item => item.command === 'sketch-text-on-path')?.disabled).toBe(true)
  })

  test('createNewSketchFrameFromLayers uses world bounds for rotated artboards and blocks protected library/internal pages', () => {
    const doc = blank('Rotated artboard & library page')
    doc.schemaVersion = 4
    const rotated = node('frame', 0, 390, 390, 844)
    rotated.transform = [0, -1, 1, 0, 0, 390]
    doc.nodes = { [rotated.id]: rotated }
    doc.pages[0].children = [rotated.id]
    const libPageId = uid()
    const internalPageId = uid()
    doc.pages.push({ id: libPageId, name: 'External Library', background: '#f5f5f5', children: [] })
    doc.pages.push({ id: internalPageId, name: 'Internal', background: '#f5f5f5', children: [] })
    doc.designSystem = {
      collections: {},
      variables: {},
      activeModes: {},
      styles: {},
      libraries: {
        ext: { name: 'Ext Kit', version: 1, digest: 'sha256:0', componentIds: [], nodeMap: {}, pageId: libPageId },
      },
      sketchContainers: {
        figDocument: { source: 'figma', internalPages: [internalPageId] },
      },
    }
    validateDocument(doc)

    const editor = track(new Editor(doc))
    const rotWorldBox = bounds(
      boxPoints({ x: 0, y: 0, width: rotated.width, height: rotated.height }).map(p => apply(worldMatrix(editor.state.doc, rotated.id, allParents(editor.state.doc)), p)),
    )
    expect(rotWorldBox).toEqual({ x: 0, y: 0, width: 844, height: 390 })

    // Creating a new frame next to the rotated 0..844 artboard places it at x = 844 + 80 = 924 (no overlap!).
    const createdId = createNewSketchFrameFromLayers(editor, 'en')
    expect(createdId).not.toBeNull()
    const created = createdId ? editor.state.doc.nodes[createdId] : undefined
    expect(created?.transform[4]).toBe(924)
    expect(created?.transform[5]).toBe(0)

    // External read-only library page and internal page reject frame creation cleanly.
    editor.set({ page: libPageId })
    expect(createNewSketchFrameFromLayers(editor, 'en')).toBeNull()
    expect(editor.state.doc.pages.find(p => p.id === libPageId)?.children).toEqual([])

    editor.set({ page: internalPageId })
    expect(createNewSketchFrameFromLayers(editor, 'en')).toBeNull()
    expect(editor.state.doc.pages.find(p => p.id === internalPageId)?.children).toEqual([])
  })

  test('canToggleSketchTemplate & sketch-toggle-template only permit top-level editable artboards, rejecting nested child frames', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Nested frame template guard')
    const outer = node('frame', 0, 0, 400, 400)
    const nested = node('frame', 20, 20, 120, 120)
    outer.children = [nested.id]
    doc.nodes = { [outer.id]: outer, [nested.id]: nested }
    doc.pages[0].children = [outer.id]
    validateDocument(doc)

    expect(canToggleSketchTemplate(doc, [outer])).toBe(true)
    expect(canToggleSketchTemplate(doc, [nested])).toBe(false)

    const editor = track(new Editor(doc))
    editor.select([nested.id])
    await dispatchEditorCommand(editor, 'sketch-toggle-template')
    expect(editor.state.doc.nodes[nested.id].sketchTemplate).toBeUndefined()

    editor.select([outer.id])
    await dispatchEditorCommand(editor, 'sketch-toggle-template')
    expect(editor.state.doc.nodes[outer.id].sketchTemplate).toBe(true)
  })
})

describe('#7383: bindFigmaColorReference & figmaEyedropperReferenceForNode enforce ancestor locks, symbol override locks, and Sketch layer styles', () => {
  test('blocks ancestor-locked children, respects Sketch allowsOverrides:false & disabledOverrides, preserves Sketch Layer Style on fill bind, and skips overridden style ref', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Eyedropper color ref guards')
    doc.schemaVersion = 26
    doc.designSystem = {
      collections: { col_brand: { name: 'Brand', modes: ['Light'], defaultMode: 'Light' } },
      activeModes: { col_brand: 'Light' },
      variables: {
        var_accent: { name: 'Accent', collection: 'col_brand', kind: 'color', values: { Light: '#16A34A' } },
      },
      styles: {
        st_sketch_card: {
          name: 'Card Style',
          kind: 'paint',
          value: [paint('#2563EB')],
          strokes: [stroke('#111827', 2)],
          effects: [effect('shadow')],
        },
      },
      libraries: {},
    }

    // Case A: Ancestor-locked child
    const lockedParent = node('frame', 0, 0, 200, 200)
    lockedParent.locked = true
    const lockedChild = node('rectangle', 10, 10, 80, 80)
    lockedChild.fills = [paint('#FFFFFF')]
    lockedParent.children = [lockedChild.id]

    // Case B: Layer linked to Sketch Layer Style (with strokes + effects)
    const styledLayer = node('rectangle', 220, 0, 100, 80)
    styledLayer.fills = [paint('#2563EB')]
    styledLayer.styleRefs = { fills: 'st_sketch_card' }

    // Case C: Source layer with overridden Sketch Layer Style
    const overriddenSource = node('rectangle', 340, 0, 100, 80)
    overriddenSource.fills = [paint('#DC2626')]
    overriddenSource.styleRefs = { fills: 'st_sketch_card' }
    overriddenSource.sketchLayerStyleOverridden = true

    // Case D: Sketch Symbol with allowsOverrides: false
    const symRect = node('rectangle', 0, 0, 60, 40)
    symRect.fills = [paint('#FFFFFF')]

    // Case E: Component with component.disabledOverrides for child key
    const disRect = node('rectangle', 0, 0, 60, 40)
    disRect.fills = [paint('#FFFFFF')]

    doc.nodes = {
      [lockedParent.id]: lockedParent,
      [lockedChild.id]: lockedChild,
      [styledLayer.id]: styledLayer,
      [overriddenSource.id]: overriddenSource,
      [symRect.id]: symRect,
      [disRect.id]: disRect,
    }
    doc.pages[0].children = [lockedParent.id, styledLayer.id, overriddenSource.id, symRect.id, disRect.id]

    const symMasterId = createMain(doc, [symRect.id], doc.pages[0].id)
    setSketchNodeBinding(doc, doc.nodes[symMasterId], 'sketchLayerFlags', JSON.stringify({ allowsOverrides: false }))
    const symInstId = insertInstance(doc, symMasterId, doc.pages[0].id, { x: 0, y: 240 })

    const disMasterId = createMain(doc, [disRect.id], doc.pages[0].id)
    const disChildKey = doc.nodes[disRect.id].componentKey ?? disRect.id
    const disMasterComp = doc.nodes[disMasterId].component
    if (disMasterComp) disMasterComp.disabledOverrides = [disChildKey]
    const disInstId = insertInstance(doc, disMasterId, doc.pages[0].id, { x: 120, y: 240 })

    validateDocument(doc)
    const editor = track(new Editor(doc))

    // A: Ancestor lock blocks bindFigmaColorReference.
    expect(bindFigmaColorReference(editor, [lockedChild.id], { variableId: 'var_accent', channel: 'fill' })).toBe(0)
    expect(editor.state.doc.nodes[lockedChild.id].fills[0].color).toBe('#FFFFFF')
    expect(editor.state.doc.nodes[lockedChild.id].bindings).toBeUndefined()

    // B: Binding fill variable on Sketch Layer Style preserves styleRefs.fills, materializes strokes/effects, and sets sketchLayerStyleOverridden.
    expect(bindFigmaColorReference(editor, [styledLayer.id], { variableId: 'var_accent', channel: 'fill' })).toBe(1)
    const styledAfter = editor.state.doc.nodes[styledLayer.id]
    expect(styledAfter.fills[0].color).toBe('#16A34A')
    expect(styledAfter.bindings?.['fills.0.color']).toBe('var_accent')
    expect(styledAfter.styleRefs?.fills).toBe('st_sketch_card')
    expect(styledAfter.sketchLayerStyleOverridden).toBe(true)
    expect(styledAfter.strokes.length).toBe(1)
    expect(styledAfter.effects.length).toBe(1)

    // C: figmaEyedropperReferenceForNode ignores stale styleRefs.fills when sketchLayerStyleOverridden is true.
    expect(figmaEyedropperReferenceForNode(editor, overriddenSource.id)).toBeNull()

    // D: Symbol instance child under allowsOverrides:false is blocked.
    const symChildId = editor.state.doc.nodes[symInstId].children[0]
    expect(bindFigmaColorReference(editor, [symChildId], { variableId: 'var_accent', channel: 'fill' })).toBe(0)
    expect(editor.state.doc.nodes[symChildId].fills[0].color).toBe('#FFFFFF')
    expect(editor.state.doc.nodes[symChildId].bindings?.['fills.0.color']).toBeUndefined()
    expect(bindFigmaColorReference(editor, [symChildId], { styleId: 'st_sketch_card', channel: 'fill' })).toBe(0)

    // E: Component child listed in component.disabledOverrides is also blocked.
    const disChildId = editor.state.doc.nodes[disInstId].children[0]
    expect(bindFigmaColorReference(editor, [disChildId], { variableId: 'var_accent', channel: 'fill' })).toBe(0)
    expect(editor.state.doc.nodes[disChildId].fills[0].color).toBe('#FFFFFF')
  })
})

describe('#7382 & #7393: Vector vertex K-scale normalizes bounds/transform, scales cornerSource.radii, blocks instanceOrigin, and rejects mixed locks atomically', () => {
  function makeRectVector(x: number, y: number, w: number, h: number): DesignNode {
    const v = node('vector', x, y, w, h)
    v.network = {
      vertices: [
        { id: 'v0', x: 0, y: 0 },
        { id: 'v1', x: w, y: 0 },
        { id: 'v2', x: w, y: h },
        { id: 'v3', x: 0, y: h },
      ],
      edges: [
        { id: 'e0', from: 'v0', to: 'v1' },
        { id: 'e1', from: 'v1', to: 'v2' },
        { id: 'e2', from: 'v2', to: 'v3' },
        { id: 'e3', from: 'v3', to: 'v0' },
      ],
      fillRule: 'nonzero',
    }
    return v
  }

  test('2x scale normalizes width/height/transform and scales vectorGeometry.cornerSource.radii proportionally', () => {
    const doc = blank('Vector vertex scale normalization & cornerSource')
    doc.schemaVersion = 16
    const plain = makeRectVector(100, 300, 100, 100)
    const rounded = makeRectVector(100, 100, 100, 100)
    const corners = editablePointCorners(rounded, rounded.network as NonNullable<DesignNode['network']>, ['v0', 'v1', 'v2', 'v3'])
    expect(corners).toBeDefined()
    if (corners) setEditablePointCorners(rounded, corners, 12)
    expect(rounded.vectorGeometry?.cornerSource?.radii).toEqual([12, 12, 12, 12])

    doc.nodes = { [plain.id]: plain, [rounded.id]: rounded }
    doc.pages[0].children = [plain.id, rounded.id]
    validateDocument(doc)
    const editor = track(new Editor(doc))

    // 1. Plain vector 2x around centroid -> width/height become 200x200, transform shifts to (50, 250), vertices in [0..200].
    editor.select([plain.id])
    editor.set({ tool: 'vector', editingVertex: 'v0', editingVertices: ['v0', 'v1', 'v2', 'v3'] })
    editor.set({ tool: 'scale' })
    expect(scaleSelectedVectorVertices(editor, 2, 4, false)).toBe(true)

    const plainAfter = editor.state.doc.nodes[plain.id]
    expect(plainAfter.width).toBeCloseTo(200, 4)
    expect(plainAfter.height).toBeCloseTo(200, 4)
    expect(plainAfter.transform).toEqual([1, 0, 0, 1, 50, 250])
    expect(plainAfter.network?.vertices.map(v => [v.x, v.y])).toEqual([[0, 0], [200, 0], [200, 200], [0, 200]])

    // 2. Rounded vectorGeometry.cornerSource 2x around centroid -> radii scale from 12 to 24 and bounds become 200x200 at (50, 50).
    editor.select([rounded.id])
    editor.set({ tool: 'vector', editingVertex: 'v0', editingVertices: ['v0', 'v1', 'v2', 'v3'] })
    editor.set({ tool: 'scale' })
    expect(scaleSelectedVectorVertices(editor, 2, 4, false)).toBe(true)

    const roundedAfter = editor.state.doc.nodes[rounded.id]
    expect(roundedAfter.width).toBeCloseTo(200, 4)
    expect(roundedAfter.height).toBeCloseTo(200, 4)
    expect(roundedAfter.transform).toEqual([1, 0, 0, 1, 50, 50])
    expect(roundedAfter.vectorGeometry?.cornerSource?.radii).toEqual([24, 24, 24, 24])
    const csVerts = roundedAfter.vectorGeometry?.cornerSource?.network.vertices ?? []
    expect(Math.min(...csVerts.map(v => v.x))).toBeCloseTo(0, 4)
    expect(Math.max(...csVerts.map(v => v.x))).toBeCloseTo(200, 4)
  })

  test('selectedVectorScaleFrame & scaleSelectedVectorVertices fail closed for instanceOrigin vectors and mixed locked/unlocked selections', () => {
    const doc = blank('Instance origin & mixed lock scale rejection')
    const innerVec = makeRectVector(0, 0, 80, 80)
    const lockedVec = makeRectVector(200, 0, 80, 80)
    lockedVec.locked = true
    const unlockedVec = makeRectVector(320, 0, 80, 80)
    doc.nodes = { [innerVec.id]: innerVec, [lockedVec.id]: lockedVec, [unlockedVec.id]: unlockedVec }
    doc.pages[0].children = [innerVec.id, lockedVec.id, unlockedVec.id]

    const masterId = createMain(doc, [innerVec.id], doc.pages[0].id)
    const instId = insertInstance(doc, masterId, doc.pages[0].id, { x: 0, y: 120 })
    validateDocument(doc)
    const editor = track(new Editor(doc))

    // Instance internal vector fails closed.
    const instChildId = editor.state.doc.nodes[instId].children[0]
    expect(editor.state.doc.nodes[instChildId].instanceOrigin).toBeTruthy()
    editor.select([instChildId])
    editor.set({ tool: 'vector', editingVertex: 'v0', editingVertices: ['v0', 'v1', 'v2', 'v3'] })
    editor.set({ tool: 'scale' })
    expect(selectedVectorScaleFrame(editor.state.doc, [instChildId], ['v0', 'v1', 'v2', 'v3'], 'v0', false)).toBeNull()
    expect(scaleSelectedVectorVertices(editor, 1.5, 4, false)).toBe(false)
    expect(editor.state.doc.nodes[instChildId].width).toBe(80)

    // Mixed [lockedVec, unlockedVec] fails closed atomically — neither vector is scaled.
    const kL0 = vectorVertexKey(lockedVec.id, 'v0')
    const kL1 = vectorVertexKey(lockedVec.id, 'v1')
    const kU0 = vectorVertexKey(unlockedVec.id, 'v0')
    const kU1 = vectorVertexKey(unlockedVec.id, 'v1')
    const mixedVerts = [kL0, kL1, kU0, kU1]
    editor.select([lockedVec.id, unlockedVec.id])
    editor.set({ tool: 'vector', editingVertex: kU0, editingVertices: mixedVerts })
    editor.set({ tool: 'scale' })
    expect(selectedVectorScaleFrame(editor.state.doc, [lockedVec.id, unlockedVec.id], mixedVerts, kU0, false)).toBeNull()
    expect(scaleSelectedVectorVertices(editor, 1.5, 4, false)).toBe(false)
    expect(editor.state.doc.nodes[unlockedVec.id].network?.vertices.find(v => v.id === 'v1')).toEqual({ id: 'v1', x: 80, y: 0 })
    expect(editor.state.doc.nodes[lockedVec.id].network?.vertices.find(v => v.id === 'v1')).toEqual({ id: 'v1', x: 80, y: 0 })
  })
})

describe('#7393: Atomic mixed-lock rejection for text-case-*, text-underline/strikethrough, and detach-text-on-path', () => {
  test('text-case-upper, text-underline, text-strikethrough, and detach-text-on-path reject mixed direct/ancestor locks atomically', async () => {
    const doc = blank('Atomic text command lock rejection')
    doc.schemaVersion = 15
    const unlockedText = node('text', 0, 0, 120, 30)
    unlockedText.text = 'hello'
    const lockedText = node('text', 0, 40, 120, 30)
    lockedText.text = 'world'
    lockedText.locked = true

    const pathNet = {
      vertices: [{ id: 'p0', x: 0, y: 0 }, { id: 'p1', x: 100, y: 0 }],
      edges: [{ id: 'e0', from: 'p0', to: 'p1' }],
      fillRule: 'nonzero' as const,
    }
    const openPathText = node('text', 0, 80, 120, 30)
    openPathText.text = 'open'
    openPathText.textPath = { network: pathNet, offset: 0, normal: 0, reverse: false }
    const lockedPathText = node('text', 0, 120, 120, 30)
    lockedPathText.text = 'locked'
    lockedPathText.locked = true
    lockedPathText.textPath = { network: pathNet, offset: 0, normal: 0, reverse: false }

    const lockedGroup = node('group', 0, 160, 140, 40)
    lockedGroup.locked = true
    const childPathText = node('text', 0, 0, 120, 30)
    childPathText.text = 'in-locked-group'
    childPathText.textPath = { network: pathNet, offset: 0, normal: 0, reverse: false }
    lockedGroup.children = [childPathText.id]

    doc.nodes = {
      [unlockedText.id]: unlockedText,
      [lockedText.id]: lockedText,
      [openPathText.id]: openPathText,
      [lockedPathText.id]: lockedPathText,
      [lockedGroup.id]: lockedGroup,
      [childPathText.id]: childPathText,
    }
    doc.pages[0].children = [unlockedText.id, lockedText.id, openPathText.id, lockedPathText.id, lockedGroup.id]
    validateDocument(doc)
    const editor = track(new Editor(doc))

    for (const uiMode of ['figma', 'sketch'] as const) {
      interfacePreference.set({ uiMode, locale: 'en' })
      editor.select([unlockedText.id, lockedText.id])
      await dispatchEditorCommand(editor, 'text-case-upper')
      expect(editor.state.doc.nodes[unlockedText.id].textStyle?.textCase).not.toBe('upper')
      await dispatchEditorCommand(editor, 'text-underline')
      expect(editor.state.doc.nodes[unlockedText.id].textRuns?.some(r => r.underline)).toBeFalsy()
      await dispatchEditorCommand(editor, 'text-strikethrough')
      expect(editor.state.doc.nodes[unlockedText.id].textRuns?.some(r => r.strikethrough)).toBeFalsy()

      // detach-text-on-path with direct lock mixed selection
      editor.select([openPathText.id, lockedPathText.id])
      await dispatchEditorCommand(editor, 'detach-text-on-path')
      expect(editor.state.doc.nodes[openPathText.id].textPath).toBeDefined()
      expect(editor.state.doc.nodes[lockedPathText.id].textPath).toBeDefined()

      // detach-text-on-path with locked parent container (both mixed and solo)
      editor.select([openPathText.id, childPathText.id])
      await dispatchEditorCommand(editor, 'detach-text-on-path')
      expect(editor.state.doc.nodes[openPathText.id].textPath).toBeDefined()
      expect(editor.state.doc.nodes[childPathText.id].textPath).toBeDefined()

      editor.select([childPathText.id])
      await dispatchEditorCommand(editor, 'detach-text-on-path')
      expect(editor.state.doc.nodes[childPathText.id].textPath).toBeDefined()
    }

    // Positive control: purely unlocked selection still commits normally.
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    editor.select([unlockedText.id])
    await dispatchEditorCommand(editor, 'text-case-upper')
    expect(editor.state.doc.nodes[unlockedText.id].textStyle?.textCase).toBe('upper')
    await dispatchEditorCommand(editor, 'text-underline')
    expect(editor.state.doc.nodes[unlockedText.id].textRuns?.every(r => r.underline)).toBe(true)

    editor.select([openPathText.id])
    await dispatchEditorCommand(editor, 'detach-text-on-path')
    expect(editor.state.doc.nodes[openPathText.id].textPath).toBeUndefined()
  })
})

describe('#7392: Display P3 surface colorSpace forwarding, explicit sRGB imageData guard, loupe secondary readout, and parseable clipboard copy', () => {
  test('ResidentCompositeSurface forwards presented displaySurfaceSpace to dataset.colorSpace and content-plane reader', async () => {
    const doc = blankForLocale('en', 'P3 Resident', 'display-p3')
    let onPresentationCb: ((stats: Record<string, unknown>) => void) | undefined
    const origTransfer = (HTMLCanvasElement.prototype as unknown as { transferControlToOffscreen?: unknown }).transferControlToOffscreen
    Object.defineProperty(HTMLCanvasElement.prototype, 'transferControlToOffscreen', {
      configurable: true,
      value: () => ({ width: 64, height: 64 }),
    })
    const client = {
      attachPresentation: vi.fn(),
      present: vi.fn(),
      releasePresented: vi.fn(),
      readContentPixel: vi.fn(async () => [255, 0, 0, 255]),
      captureContentBitmap: vi.fn(async () => {
        throw new Error('use pixel fallback')
      }),
      presentationDiagnosticsEnabled: () => false,
      get onPresentation() {
        return onPresentationCb
      },
      set onPresentation(fn: ((stats: Record<string, unknown>) => void) | undefined) {
        onPresentationCb = fn
      },
    } as unknown as import('./kernel/client').KernelClient

    try {
      await act(async () => {
        root?.render(
          <ResidentCompositeSurface
            client={client}
            items={[]}
            view={{ x: 0, y: 0, zoom: 1 }}
            width={64}
            height={64}
            dpr={1}
            pageId={doc.pages[0].id}
            rasterProfile="figma"
            backend="webgpu"
            onReady={() => {}}
            sourceDocument={doc}
            contentRevision={1}
            translationItems={[]}
            allowPageTranslation={false}
            onGone={() => {}}
            onFailure={() => {}}
            presentation={null}
          />,
        )
      })

      const canvas = mount?.querySelector<HTMLCanvasElement>('canvas.kernel-compositor')
      expect(canvas).not.toBeNull()
      if (!canvas) return
      const reader = contentPlane(canvas)
      expect(reader).toBeDefined()
      expect(onPresentationCb).toBeDefined()

      // Display-P3 surface stats (displaySurfaceSpace = 2, fallback = 0) forward colorSpace: 'display-p3'.
      await act(async () => {
        onPresentationCb?.({
          displaySurfaceSpace: displaySurfaceSpaceCode['display-p3'],
          displaySurfaceFallback: 0,
        })
      })
      expect(canvas.dataset.colorSpace).toBe('display-p3')
      expect(reader?.colorSpace).toBe('display-p3')

      // Fallback or SDR8 sRGB surface stats (displaySurfaceSpace = 1) stay 'srgb' (never mislabeling sRGB bytes as P3).
      await act(async () => {
        onPresentationCb?.({
          displaySurfaceSpace: displaySurfaceSpaceCode.srgb,
          displaySurfaceFallback: 0,
        })
      })
      expect(canvas.dataset.colorSpace).toBe('srgb')
      expect(reader?.colorSpace).toBe('srgb')

      await act(async () => {
        onPresentationCb?.({
          displaySurfaceSpace: displaySurfaceSpaceCode['display-p3'],
          displaySurfaceFallback: 1,
        })
      })
      expect(canvas.dataset.colorSpace).toBe('srgb')
      expect(reader?.colorSpace).toBe('srgb')
    } finally {
      if (origTransfer === undefined) {
        delete (HTMLCanvasElement.prototype as unknown as { transferControlToOffscreen?: unknown }).transferControlToOffscreen
      } else {
        Object.defineProperty(HTMLCanvasElement.prototype, 'transferControlToOffscreen', {
          configurable: true,
          value: origTransfer,
        })
      }
    }
  })

  test('2D detectColorSpace honors explicit imageData.colorSpace === srgb even when canvas.dataset.colorSpace is display-p3', () => {
    const host = document.createElement('div')
    const canvas = document.createElement('canvas')
    canvas.width = 4
    canvas.height = 4
    canvas.dataset.frameVisible = 'true'
    canvas.dataset.colorSpace = 'display-p3'
    const rect = { left: 0, top: 0, width: 4, height: 4, right: 4, bottom: 4, x: 0, y: 0, toJSON() { return {} } } as DOMRect
    host.getBoundingClientRect = () => rect
    canvas.getBoundingClientRect = () => rect
    for (const el of [canvas, host, document.body, document.documentElement]) el.style.opacity = '1'
    host.append(canvas)
    document.body.append(host)

    const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => ({
      getContextAttributes: () => ({ colorSpace: 'display-p3' }),
      getImageData: (_x: number, _y: number, w: number, h: number) => ({
        data: new Uint8ClampedArray(w * h * 4).map((_, idx) => [255, 0, 0, 255][idx % 4]),
        width: w,
        height: h,
        // Browser 2D fallback explicitly returned sRGB-encoded bytes!
        colorSpace: 'srgb',
      }),
    })) as unknown as typeof HTMLCanvasElement.prototype.getContext)

    try {
      const sampled = canvasPixelAt(host, 2, 2, 'display-p3')
      // Must convert sRGB red [255,0,0] into Display P3 (~0.9175, 0.2003, 0.1386) instead of mislabeling as color(display-p3 1 0 0)!
      expect(sampled).not.toBe('color(display-p3 1 0 0)')
      const parsed = parsePickerColor(sampled)
      expect(parsed?.space).toBe('display-p3')
      expect(parsed?.rgb[0]).toBeCloseTo(0.9175, 3)
      expect(parsed?.rgb[1]).toBeCloseTo(0.2003, 3)
    } finally {
      spy.mockRestore()
      host.remove()
    }
  })

  test('canvasContentPixelAt / Grid preserve Display P3 via displaySurfaceSpace=2, loupe populates secondary readout without trailing dot, and clipboard copy is valid CSS', async () => {
    const p3Host = document.createElement('div')
    const p3Canvas = document.createElement('canvas')
    p3Canvas.width = 4
    p3Canvas.height = 4
    p3Canvas.dataset.frameVisible = 'true'
    p3Canvas.dataset.compositor = 'webgpu-resident'
    p3Canvas.dataset.displaySurfaceSpace = String(displaySurfaceSpaceCode['display-p3'])
    p3Canvas.dataset.displaySurfaceFallback = '0'
    const rect = { left: 0, top: 0, width: 4, height: 4, right: 4, bottom: 4, x: 0, y: 0, toJSON() { return {} } } as DOMRect
    p3Host.getBoundingClientRect = () => rect
    p3Canvas.getBoundingClientRect = () => rect
    for (const el of [p3Canvas, p3Host, document.body, document.documentElement]) el.style.opacity = '1'
    p3Host.append(p3Canvas)
    document.body.append(p3Host)

    const unregister = registerContentPlane(p3Canvas, {
      colorSpace: 'display-p3',
      pixel: async () => [255, 0, 0, 255],
      capture: async () => {
        throw new Error('use pixel fallback')
      },
    })
    const doc = blankForLocale('en', 'P3 Loupe & Clipboard', 'display-p3')
    const editor = track(new Editor(doc))
    const written: string[] = []
    const origClipboard = navigator.clipboard
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => { written.push(text) } },
    })

    try {
      // Display-P3 content plane preserves exact pure P3 red (no double conversion).
      expect(await canvasContentPixelAt(p3Host, 2, 2, 'display-p3')).toBe('color(display-p3 1 0 0)')
      const grid = await canvasContentPixelGrid(p3Host, 2, 2, 3, 'display-p3')
      expect(grid[4]).toBe('color(display-p3 1 0 0)')

      // No-selection copy writes valid parseable CSS color(display-p3 1 0 0), never "P3 color(...)".
      const picking = pickSelectionColor(editor)
      acceptCanvasColor(editor, 'color(display-p3 1 0 0)')
      await picking
      expect(written).toEqual(['color(display-p3 1 0 0)'])
      expect(parsePickerColor(written[0])).toEqual({ space: 'display-p3', rgb: [1, 0, 0], editable: true })

      // Loupe hook populates BOTH hex and rgb for P3 (no stray trailing dot) and respects Tab model cycling.
      editor.set({ tool: 'eyedropper' })
      const pickHolder: { current: ReturnType<typeof useCanvasColorPicker> } = { current: null }
      function Probe() {
        const ref = useRef<HTMLDivElement | null>(null)
        pickHolder.current = useCanvasColorPicker(editor, ref)
        return <div ref={ref} data-testid="p3-loupe-probe" style={{ width: 4, height: 4 }} />
      }
      await act(async () => {
        root?.render(<Probe />)
      })
      const probe = mount?.querySelector<HTMLDivElement>('[data-testid="p3-loupe-probe"]')
      if (probe) {
        probe.getBoundingClientRect = () => rect
        probe.style.opacity = '1'
        if (mount) mount.style.opacity = '1'
        probe.append(p3Canvas)
      }
      await act(async () => {
        const move = new MouseEvent('pointermove', { bubbles: true, cancelable: true, clientX: 2, clientY: 2 })
        Object.defineProperty(move, 'pointerId', { value: 1 })
        p3Canvas.dispatchEvent(move)
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(pickHolder.current?.label).toBe('color(display-p3 1 0 0)')
      expect(pickHolder.current?.hex).toBe('#FF0000')
      expect(pickHolder.current?.rgb).toBe('p3(1, 0, 0)')

      // Tab cycles Display P3 readout to RGB model cleanly.
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
      })
      expect(pickHolder.current?.label).toBe('RGB 255 0 0')
    } finally {
      unregister()
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: origClipboard })
      p3Host.remove()
    }
  })
})
