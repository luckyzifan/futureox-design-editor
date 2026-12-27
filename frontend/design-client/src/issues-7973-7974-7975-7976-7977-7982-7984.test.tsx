// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createClip } from './animation'
import { clampTimelineContextMenuPosition, Timeline } from './AnimationPanel'
import { planArrangement } from './commands/arrangement-plan'
import { prepareLayoutAdd } from './commands/layout-command'
import { remapReplacedNodeReferences } from './commands/node-replacement-refs'
import { CORE_SELECTION_PROFILE } from './commands/profiles'
import { SelectionCommandError } from './commands/selection-command'
import { planContainerPlacement, translateNodeWithRepeat } from './commands/structure-plan'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { allParents, toNetwork, worldMatrix, type SceneEntry } from './geometry'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, stroke, uid, validateDocument, type DesignDocument, type DesignNode } from './model'
import { usePageNameDialog } from './PageNameDialog'
import { registerPendingEdit } from './pending-edits'
import { areaConstraint, entryOutline, outlineIntersectsConstraints } from './selection-region'
import { detachSketchSymbols } from './sketch-detach'
import { SketchDetachDialog } from './SketchDetachDialog'
import { SketchFindColor } from './SketchFindColor'
import { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'
import {
  canEditVariantSet,
  commitVariantDraft,
  editVariantProperty,
  newValue,
  readVariantDraft,
  removeVariantAxisInDoc,
  reorderVariantAxisInDoc,
} from './sketch-variant-draft'
import {
  FIGMA_VARIANT_AXIS_ORDER,
  setVariantAxisOrder,
  SKETCH_INACTIVE_SPECS,
  SKETCH_VARIANT_PROPERTIES,
} from './sketch-variants'
import { installTestGlobals } from './test-dom'
import { linkedTextPathSourceId, linkTextPathToSource, TEXT_PATH_SOURCE_BINDING } from './text-path-link'
import {
  formatVariantName,
  syncVariantNameFromProperties,
  syncVariantPropertiesFromName,
  validateVariantRenameBatch,
  validVariantAxisName,
} from './variant-names'
import {
  editablePointCorner,
  editablePointCorners,
  editVectorCornerSmoothings,
  setEditablePointCorners,
  setEditablePointSmoothings,
  toggleEditablePointMaxCorners,
} from './vector-point-corners'

const editors: Editor[] = []
let root: Root | undefined
let host: HTMLDivElement | undefined

function trackEditor(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function mountHost(): Root {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  return root
}

function setInputValue(field: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

beforeEach(() => {
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  interfacePreference.reset()
  document.body.replaceChildren()
})

afterEach(async () => {
  if (root) {
    await act(async () => root?.unmount())
    root = undefined
  }
  while (editors.length) editors.pop()?.dispose()
  host = undefined
  document.body.replaceChildren()
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

// ============================================================================
// Issue #7973 — commands/node-replacement-refs.ts
// ============================================================================
describe('#7973 remapReplacedNodeReferences', () => {
  test('remaps elseIf branch action targets and set-variable.targetNodeId cleanly through validateDocument', () => {
    const doc = blank('Proto Replacement')
    doc.schemaVersion = 39
    doc.designSystem = emptySystem()
    doc.designSystem.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    doc.designSystem.activeModes.theme = 'Light'
    doc.designSystem.variables.flag = { name: 'Flag', collection: 'theme', kind: 'number', values: { Light: 1, Dark: 2 } }

    const screen = node('frame', 0, 0, 400, 300)
    const trigger = node('rectangle', 20, 20, 80, 40)
    const oldBox = node('rectangle', 140, 20, 80, 80)
    const newBox = node('vector', 140, 20, 80, 80)
    newBox.network = toNetwork(oldBox)
    screen.children = [trigger.id, oldBox.id]
    doc.nodes = { [screen.id]: screen, [trigger.id]: trigger, [oldBox.id]: oldBox }
    doc.pages[0].children = [screen.id]
    doc.prototype = {
      startNode: screen.id,
      interactions: {
        [trigger.id]: [
          {
            trigger: 'click',
            actions: [
              {
                kind: 'if',
                expression: { kind: 'binary', op: 'eq', left: { kind: 'variable', id: 'flag' }, right: { kind: 'literal', value: 1 } },
                thenActions: [{ kind: 'set-visibility', target: oldBox.id, value: false }],
                elseIf: [
                  {
                    condition: { kind: 'binary', op: 'eq', left: { kind: 'variable', id: 'flag' }, right: { kind: 'literal', value: 2 } },
                    actions: [
                      { kind: 'set-visibility', target: oldBox.id, value: true },
                      {
                        kind: 'set-variable',
                        targetVariableSetId: 'theme',
                        targetVariableModeId: 'Dark',
                        targetNodeId: oldBox.id,
                      },
                    ],
                  },
                ],
                elseActions: [{ kind: 'scroll-to', target: oldBox.id }],
              },
              {
                kind: 'set-variable',
                targetVariableSetId: 'theme',
                targetVariableModeId: 'Light',
                targetNodeId: oldBox.id,
              },
            ],
          },
        ],
      },
    }
    expect(() => validateDocument(doc)).not.toThrow()

    const draft = structuredClone(doc)
    draft.nodes[newBox.id] = newBox
    draft.nodes[screen.id].children.push(newBox.id)
    remapReplacedNodeReferences(draft, oldBox.id, newBox.id, { sourceNode: draft.nodes[oldBox.id] })
    draft.nodes[screen.id].children = draft.nodes[screen.id].children.filter(id => id !== oldBox.id)
    delete draft.nodes[oldBox.id]

    const actions = draft.prototype!.interactions[trigger.id][0].actions
    expect(actions[0].thenActions?.[0].target).toBe(newBox.id)
    expect(actions[0].elseIf?.[0].actions[0].target).toBe(newBox.id)
    expect(actions[0].elseIf?.[0].actions[1].targetNodeId).toBe(newBox.id)
    expect(actions[0].elseActions?.[0].target).toBe(newBox.id)
    expect(actions[1].targetNodeId).toBe(newBox.id)
    expect(() => validateDocument(draft)).not.toThrow()
  })

  test('migrates sketchTextPathSource in node.bindings and sketchContainers.nodeMetadata', () => {
    const doc = blank('Text Path Ref')
    doc.schemaVersion = 39
    const oldCurve = node('rectangle', 0, 0, 120, 60)
    const newCurve = node('vector', 0, 0, 120, 60)
    newCurve.network = toNetwork(oldCurve)
    const curvedText = node('text', 0, 0, 120, 60)
    curvedText.text = 'Hello Path'
    curvedText.textPath = { network: toNetwork(oldCurve), offset: 0, normal: 0, reverse: false }
    linkTextPathToSource(curvedText, oldCurve.id)

    const metaText = node('text', 0, 100, 120, 60)
    metaText.text = 'Meta Path'
    doc.nodes = { [oldCurve.id]: oldCurve, [curvedText.id]: curvedText, [metaText.id]: metaText }
    doc.pages[0].children = [oldCurve.id, curvedText.id, metaText.id]
    setSketchNodeBinding(doc, metaText, TEXT_PATH_SOURCE_BINDING, oldCurve.id)
    expect(() => validateDocument(doc)).not.toThrow()

    const draft = structuredClone(doc)
    draft.nodes[newCurve.id] = newCurve
    draft.pages[0].children.push(newCurve.id)
    remapReplacedNodeReferences(draft, oldCurve.id, newCurve.id, { sourceNode: draft.nodes[oldCurve.id] })
    draft.pages[0].children = draft.pages[0].children.filter(id => id !== oldCurve.id)
    delete draft.nodes[oldCurve.id]

    expect(linkedTextPathSourceId(draft.nodes[curvedText.id])).toBe(newCurve.id)
    expect(readSketchNodeBinding(draft, draft.nodes[metaText.id], TEXT_PATH_SOURCE_BINDING)).toBe(newCurve.id)
    expect(() => validateDocument(draft)).not.toThrow()
  })

  test('clears prototype.startNode and prototype.flows[].startNode when a flow-start frame is replaced by a non-frame', () => {
    const doc = blank('Flow Start Replace')
    doc.schemaVersion = 39
    const oldStartFrame = node('frame', 0, 0, 320, 240)
    const otherFrame = node('frame', 400, 0, 320, 240)
    const newVec = node('vector', 0, 0, 320, 240)
    newVec.network = toNetwork(oldStartFrame)
    doc.nodes = { [oldStartFrame.id]: oldStartFrame, [otherFrame.id]: otherFrame }
    doc.pages[0].children = [oldStartFrame.id, otherFrame.id]
    doc.prototype = {
      startNode: oldStartFrame.id,
      interactions: {},
      flows: [
        { id: 'flow-old', name: 'Flow 1', startNode: oldStartFrame.id },
        { id: 'flow-keep', name: 'Flow 2', startNode: otherFrame.id },
      ],
    }
    expect(() => validateDocument(doc)).not.toThrow()

    const draft = structuredClone(doc)
    draft.nodes[newVec.id] = newVec
    draft.pages[0].children.push(newVec.id)
    remapReplacedNodeReferences(draft, oldStartFrame.id, newVec.id, { sourceNode: draft.nodes[oldStartFrame.id] })
    draft.pages[0].children = draft.pages[0].children.filter(id => id !== oldStartFrame.id)
    delete draft.nodes[oldStartFrame.id]

    expect(draft.prototype?.startNode).toBeUndefined()
    expect(draft.prototype?.flows).toEqual([{ id: 'flow-keep', name: 'Flow 2', startNode: otherFrame.id }])
    expect(() => validateDocument(draft)).not.toThrow()
  })
})

// ============================================================================
// Issue #7974 — vector-point-corners.ts
// ============================================================================
describe('#7974 vector-point-corners', () => {
  test('allows autoCorners rectangles (clearing autoCorners on write) and uniform cornerRadius polygons/stars', () => {
    const concentricRect = node('rectangle', 0, 0, 120, 80)
    concentricRect.autoCorners = true
    const rectNet = toNetwork(concentricRect)
    const rectCorner = editablePointCorner(concentricRect, rectNet, rectNet.vertices[0].id)
    expect(rectCorner).toEqual({ kind: 'rectangle', index: 0, radius: 0, scale: 1 })
    setEditablePointCorners(concentricRect, [rectCorner!], 14)
    expect(concentricRect.autoCorners).toBeUndefined()
    expect(concentricRect.radii[0]).toBe(14)

    for (const kind of ['polygon', 'star'] as const) {
      const shape = node(kind, 0, 0, 120, 120)
      shape.cornerRadius = 10
      const shapeNet = toNetwork(shape)
      const corner = editablePointCorner(shape, shapeNet, shapeNet.vertices[0].id)
      expect(corner).toBeDefined()
      expect(corner?.kind).toBe('contour')
      expect(corner?.radius).toBe(10)
      setEditablePointCorners(shape, [corner!], 22)
      expect(shape.kind).toBe('vector')
      expect(shape.cornerRadius).toBeUndefined()
      expect(shape.vectorGeometry?.cornerSource?.radii[0]).toBe(22)
      expect(shape.vectorGeometry?.cornerSource?.radii.slice(1).every(r => r === 10)).toBe(true)
    }
  })

  test('setEditablePointSmoothings clears conflicting rectangle cornerStyle/cornerStyles and folds uniform contour smoothings', () => {
    const chamferRect = node('rectangle', 0, 0, 100, 100)
    const rectNet = toNetwork(chamferRect)
    chamferRect.radii = [16, 16, 16, 16]
    chamferRect.cornerStyle = 'angled'
    chamferRect.cornerStyles = ['angled', 'angled', 'angled', 'angled']
    const corner0 = editablePointCorner(chamferRect, rectNet, rectNet.vertices[0].id)
    expect(corner0).toEqual({ kind: 'rectangle', index: 0, radius: 16, scale: 1 })
    setEditablePointSmoothings(chamferRect, [corner0!], 0.6)
    expect(chamferRect.smoothing).toBe(0.6)
    expect(chamferRect.cornerStyle).toBeUndefined()
    expect(chamferRect.cornerStyles).toBeUndefined()

    const vec = node('vector', 0, 0, 100, 100)
    vec.network = {
      fillRule: 'evenodd',
      vertices: [
        { id: 'v0', x: 0, y: 0 },
        { id: 'v1', x: 100, y: 0 },
        { id: 'v2', x: 100, y: 100 },
        { id: 'v3', x: 0, y: 100 },
      ],
      edges: [
        { id: 'e0', from: 'v0', to: 'v1' },
        { id: 'e1', from: 'v1', to: 'v2' },
        { id: 'e2', from: 'v2', to: 'v3' },
        { id: 'e3', from: 'v3', to: 'v0' },
      ],
    }
    const allCorners = editablePointCorners(vec, vec.network, ['v0', 'v1', 'v2', 'v3'])!
    setEditablePointCorners(vec, allCorners, 12)
    const updatedNet = vec.vectorGeometry!.cornerSource!.network
    const allUpdated = editablePointCorners(vec, updatedNet, ['v0', 'v1', 'v2', 'v3'])!
    setEditablePointSmoothings(vec, allUpdated, 0.6)
    expect(vec.vectorGeometry?.cornerSource?.smoothing).toBe(0.6)
    expect(vec.vectorGeometry?.cornerSource?.smoothings).toBeUndefined()
  })

  test('localizes all validation errors in English locale', () => {
    interfacePreference.set({ locale: 'en' })
    const rect = node('rectangle', 0, 0, 80, 80)
    const rectNet = toNetwork(rect)
    const rectCorner = editablePointCorner(rect, rectNet, rectNet.vertices[0].id)!

    const poly = node('vector', 0, 0, 80, 80)
    poly.network = {
      fillRule: 'evenodd',
      vertices: [
        { id: 'p0', x: 0, y: 0 },
        { id: 'p1', x: 80, y: 0 },
        { id: 'p2', x: 80, y: 80 },
      ],
      edges: [
        { id: 'pe0', from: 'p0', to: 'p1' },
        { id: 'pe1', from: 'p1', to: 'p2' },
        { id: 'pe2', from: 'p2', to: 'p0' },
      ],
    }
    const polyCorner = editablePointCorner(poly, poly.network, 'p0')!
    setEditablePointCorners(poly, [polyCorner], 8)

    expect(() => setEditablePointCorners(rect, [rectCorner], -1)).toThrow('Invalid vector corner radius.')
    expect(() => setEditablePointSmoothings(rect, [rectCorner], 2)).toThrow('Invalid vector corner smoothing.')
    expect(() => editVectorCornerSmoothings(poly.vectorGeometry!, [2, 0, 0])).toThrow('Invalid vector corner smoothing.')
    expect(() => setEditablePointCorners(rect, [rectCorner, polyCorner], 4)).toThrow(
      'Selected vertices do not belong to the same corner object.',
    )
    expect(() => setEditablePointSmoothings(rect, [rectCorner, polyCorner], 0.5)).toThrow(
      'Selected vertices do not belong to the same corner object.',
    )
    expect(() => toggleEditablePointMaxCorners(rect, [rectCorner, polyCorner])).toThrow(
      'Selected vertices do not belong to the same corner object.',
    )
  })
})

// ============================================================================
// Issue #7975 — variant-names.ts
// ============================================================================
describe('#7975 variant-names', () => {
  function twoVariantSetDoc() {
    const doc = blank('Variants')
    doc.schemaVersion = 39
    const set = node('section', 0, 0, 320, 120)
    set.name = 'Button'
    set.componentSet = true
    const v1 = node('frame', 10, 10, 100, 44)
    v1.name = 'State=Primary, Size=Large'
    v1.component = { variants: { State: 'Primary', Size: 'Large' }, properties: {} }
    const v2 = node('frame', 130, 10, 100, 44)
    v2.name = 'State=Secondary, Size=Large'
    v2.component = { variants: { State: 'Secondary', Size: 'Large' }, properties: {} }
    set.children = [v1.id, v2.id]
    doc.nodes = { [set.id]: set, [v1.id]: v1, [v2.id]: v2 }
    doc.pages[0].children = [set.id]
    return { doc, set, v1, v2 }
  }

  test('validateVariantRenameBatch fails closed on invalid/forbidden/duplicate-axis planned names and localizes errors', () => {
    const { doc, v1, v2 } = twoVariantSetDoc()
    interfacePreference.set({ locale: 'en' })
    for (const bad of ['JustARandomName', '__proto__=Bad', 'State=Primary, State=Secondary']) {
      expect(() => validateVariantRenameBatch(doc, new Map([[v1.id, bad]]))).toThrow(
        'Variant names in a component set must use valid "Property=Value" pairs.',
      )
    }
    expect(() =>
      validateVariantRenameBatch(doc, new Map([[v1.id, 'Tone=Primary, Size=Large']])),
    ).toThrow('All variants in a component set must use the same property axes.')
    expect(() =>
      validateVariantRenameBatch(doc, new Map([[v1.id, 'State=Secondary, Size=Large']])),
    ).toThrow('Duplicate variant property combinations exist in this component set.')
    // Valid distinct rename passes.
    expect(() =>
      validateVariantRenameBatch(
        doc,
        new Map([
          [v1.id, 'Tone=Primary, Size=Large'],
          [v2.id, 'Tone=Secondary, Size=Large'],
        ]),
      ),
    ).not.toThrow()
  })

  test('validVariantAxisName rejects padded prototype-chain keys and leading/trailing whitespace', () => {
    expect(validVariantAxisName(' __proto__ ')).toBe(false)
    expect(validVariantAxisName(' constructor ')).toBe(false)
    expect(validVariantAxisName(' prototype ')).toBe(false)
    expect(validVariantAxisName(' State ')).toBe(false)
    expect(validVariantAxisName('State')).toBe(true)
    expect(formatVariantName({ ' __proto__ ': 'A' })).toBe('')
  })

  test('syncVariantNameFromProperties honors figmaVariantAxisOrder', () => {
    const { doc, set, v1 } = twoVariantSetDoc()
    setVariantAxisOrder(doc, set, ['Size', 'State'])
    expect(syncVariantNameFromProperties(doc, v1.id)).toBe(true)
    expect(doc.nodes[v1.id].name).toBe('Size=Large, State=Primary')
  })

  test('syncVariantPropertiesFromName keeps component-set axis consistency on single-variant renames', () => {
    const { doc, set, v1, v2 } = twoVariantSetDoc()
    setVariantAxisOrder(doc, set, ['State', 'Size'])

    // Pure axis rename on v1 migrates sibling v2 and metadata atomically so document remains valid.
    doc.nodes[v1.id].name = 'Tone=Primary, Size=Large'
    expect(syncVariantPropertiesFromName(doc, v1.id)).toBe(true)
    expect(doc.nodes[v1.id].component?.variants).toEqual({ Tone: 'Primary', Size: 'Large' })
    expect(doc.nodes[v2.id].component?.variants).toEqual({ Tone: 'Secondary', Size: 'Large' })
    expect(doc.nodes[v2.id].name).toBe('Tone=Secondary, Size=Large')
    expect(JSON.parse(readSketchNodeBinding(doc, set, FIGMA_VARIANT_AXIS_ORDER) ?? '[]')).toEqual(['Tone', 'Size'])
    expect(() => validateDocument(doc)).not.toThrow()

    // Adding an extra axis to only one variant fails closed without corrupting variants.
    doc.nodes[v1.id].name = 'Tone=Primary, Size=Large, Theme=Dark'
    expect(syncVariantPropertiesFromName(doc, v1.id)).toBe(false)
    expect(doc.nodes[v1.id].component?.variants).toEqual({ Tone: 'Primary', Size: 'Large' })
    expect(() => validateDocument(doc)).not.toThrow()

    // Dropping the distinguishing axis on only one variant fails closed without colliding combinations.
    doc.nodes[v1.id].name = 'Size=Large'
    expect(syncVariantPropertiesFromName(doc, v1.id)).toBe(false)
    expect(doc.nodes[v1.id].component?.variants).toEqual({ Tone: 'Primary', Size: 'Large' })
    expect(() => validateDocument(doc)).not.toThrow()
  })
})

// ============================================================================
// Issue #7976 — selection-region.ts
// ============================================================================
describe('#7976 selection-region entryOutline', () => {
  function sceneEntryFor(doc: DesignDocument, target: DesignNode): SceneEntry {
    const parents = allParents(doc)
    const matrix = worldMatrix(doc, target.id, parents)
    return {
      id: target.id,
      parent: doc.pages[0].id,
      matrix,
      bounds: { x: matrix[4], y: matrix[5], width: target.width, height: target.height },
      depth: 0,
      ancestors: [],
      locked: false,
    }
  }

  test('rotated hollow rounded frame respects filled:false and rounded contour radii', () => {
    const doc = blank('Rotated Hollow Rounded Frame')
    const frame = node('frame', 100, 100, 200, 200)
    const c = Math.SQRT1_2
    // Rotate 45° around frame center (200, 200)
    frame.transform = [c, c, -c, c, 200, 200 - 200 * c]
    frame.fills = []
    frame.strokes = [stroke('#2563eb', 2)]
    frame.radii = [90, 90, 90, 90]
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]

    const outline = entryOutline(doc, sceneEntryFor(doc, frame))
    expect(outline).not.toBeNull()
    expect(outline?.filled).toBe(false)
    // Center empty interior does NOT hit.
    expect(outlineIntersectsConstraints(outline!, [areaConstraint({ x: 185, y: 185, width: 30, height: 30 })])).toBe(
      false,
    )
    // Cut-away top corner air outside the rounded arc does NOT hit.
    const topCorner = { x: frame.transform[4] - 2, y: frame.transform[5] + 4, width: 4, height: 4 }
    expect(outlineIntersectsConstraints(outline!, [areaConstraint(topCorner)])).toBe(false)
    // Crossing the actual rounded border DOES hit.
    expect(outlineIntersectsConstraints(outline!, [areaConstraint({ x: 95, y: 190, width: 30, height: 20 })])).toBe(true)
  })

  test('hollow stroke-only boolean shape is not filled and ignores interior empty marquee', () => {
    const doc = blank('Hollow Boolean')
    const boolNode = node('vector', 500, 100, 200, 200)
    boolNode.booleanOperation = 'union'
    boolNode.fills = []
    boolNode.strokes = [stroke('#16a34a', 2)]
    boolNode.network = toNetwork(node('rectangle', 0, 0, 200, 200))
    doc.nodes[boolNode.id] = boolNode
    doc.pages[0].children = [boolNode.id]

    const outline = entryOutline(doc, sceneEntryFor(doc, boolNode))
    expect(outline).not.toBeNull()
    expect(outline?.filled).toBe(false)
    expect(outlineIntersectsConstraints(outline!, [areaConstraint({ x: 580, y: 180, width: 40, height: 40 })])).toBe(
      false,
    )
    expect(outlineIntersectsConstraints(outline!, [areaConstraint({ x: 495, y: 180, width: 10, height: 20 })])).toBe(
      true,
    )
  })

  test('open stroke-only vectorGeometry path keeps open subpath instead of falling back to filled AABB', () => {
    const doc = blank('Open VectorGeometry')
    const openVec = node('vector', 0, 400, 200, 200)
    openVec.fills = []
    openVec.strokes = [stroke('#9333ea', 2)]
    openVec.vectorGeometry = {
      fillRule: 'evenodd',
      fill: [],
      stroke: [{ move: [0, 0] }, { line: [0, 200] }, { line: [200, 200] }, { line: [200, 0] }],
    }
    doc.nodes[openVec.id] = openVec
    doc.pages[0].children = [openVec.id]

    const outline = entryOutline(doc, sceneEntryFor(doc, openVec))
    expect(outline).not.toBeNull()
    expect(outline?.filled).toBe(false)
    expect(outline?.loops[0]?.closed).toBe(false)
    // Open U-shape center interior does NOT hit.
    expect(outlineIntersectsConstraints(outline!, [areaConstraint({ x: 80, y: 480, width: 40, height: 40 })])).toBe(
      false,
    )
    // Crossing the bottom edge DOES hit.
    expect(outlineIntersectsConstraints(outline!, [areaConstraint({ x: 80, y: 595, width: 40, height: 10 })])).toBe(
      true,
    )
  })
})

// ============================================================================
// Issue #7977 — sketch-variant-draft.ts
// ============================================================================
describe('#7977 sketch-variant-draft', () => {
  test('Figma mode removeVariantAxisInDoc and reorderVariantAxisInDoc update variant key order, names, and localize errors', () => {
    const doc = blank('Figma Variant Axes')
    doc.schemaVersion = 39
    const set = node('section', 0, 0, 320, 120)
    set.name = 'FigBtnSet'
    set.componentSet = true
    const v1 = node('frame', 10, 10, 100, 40)
    v1.name = 'State=Primary, Size=Large'
    v1.component = { variants: { State: 'Primary', Size: 'Large' }, properties: {} }
    const v2 = node('frame', 130, 10, 100, 40)
    v2.name = 'State=Secondary, Size=Small'
    v2.component = { variants: { State: 'Secondary', Size: 'Small' }, properties: {} }
    set.children = [v1.id, v2.id]
    doc.nodes = { [set.id]: set, [v1.id]: v1, [v2.id]: v2 }
    doc.pages[0].children = [set.id]

    reorderVariantAxisInDoc(doc, set.id, 'Size', -1, false)
    expect(Object.keys(doc.nodes[v1.id].component!.variants)).toEqual(['Size', 'State'])
    expect(doc.nodes[v1.id].name).toBe('Size=Large, State=Primary')
    expect(doc.nodes[v2.id].name).toBe('Size=Small, State=Secondary')

    removeVariantAxisInDoc(doc, set.id, 'Size', false)
    expect(doc.nodes[v1.id].component!.variants).toEqual({ State: 'Primary' })
    expect(doc.nodes[v1.id].name).toBe('State=Primary')
    expect(doc.nodes[v2.id].name).toBe('State=Secondary')
    expect(() => validateDocument(doc)).not.toThrow()

    interfacePreference.set({ locale: 'en' })
    expect(() => removeVariantAxisInDoc(doc, set.id, 'State', false)).toThrow(
      'A component set must keep at least one variant property.',
    )
    expect(() => removeVariantAxisInDoc(doc, v1.id, 'State', false)).toThrow('Select a component set.')
    expect(() => reorderVariantAxisInDoc(doc, v1.id, 'State', -1, false)).toThrow('Select a component set.')
  })

  test('editVariantProperty supports incomplete Sketch drafts with unassigned empty rows', () => {
    const doc = blank('Incomplete Sketch Draft')
    doc.schemaVersion = 39
    const set = node('section', 0, 0, 320, 120)
    set.name = 'IncompleteSketchSet'
    set.componentSet = false
    const v1 = node('frame', 10, 10, 80, 40)
    v1.name = 'Primary'
    v1.component = { variants: {}, properties: {} }
    const v2 = node('frame', 110, 10, 80, 40)
    v2.name = 'Unassigned'
    v2.component = { variants: {}, properties: {} }
    set.children = [v1.id, v2.id]
    doc.nodes = { [set.id]: set, [v1.id]: v1, [v2.id]: v2 }
    doc.pages[0].children = [set.id]

    const propId = uid().toUpperCase()
    const valPrimary = newValue('Primary')
    setSketchNodeBinding(
      doc,
      set,
      SKETCH_VARIANT_PROPERTIES,
      JSON.stringify([{ _class: 'variantProperty', do_objectID: propId, name: 'State', values: [valPrimary] }]),
    )
    setSketchNodeBinding(
      doc,
      set,
      SKETCH_INACTIVE_SPECS,
      JSON.stringify({ [v1.id]: { [propId]: valPrimary.do_objectID }, [v2.id]: null }),
    )

    const draft = readVariantDraft(doc, set)!
    expect(draft.rows).toEqual([
      { id: v1.id, values: ['Primary'] },
      { id: v2.id, values: [''] },
    ])

    const editedProp = {
      ...draft.properties[0],
      name: 'Tone',
      values: [...draft.properties[0].values, newValue('Secondary')],
    }
    const nextDraft = editVariantProperty(draft, editedProp)
    expect(nextDraft).toBeDefined()
    expect(nextDraft?.properties[0].name).toBe('Tone')
    expect(nextDraft?.properties[0].values.map(v => v.name)).toEqual(['Primary', 'Secondary'])
    expect(nextDraft?.rows).toEqual([
      { id: v1.id, values: ['Primary'] },
      { id: v2.id, values: [''] },
    ])
  })

  test('canEditVariantSet rejects hidden sets and commitVariantDraft flushes pending edits, localizes undo label, and respects uiMode', () => {
    const doc = blank('Variant Draft Commit')
    doc.schemaVersion = 39
    const hiddenSet = node('section', 0, 0, 200, 100)
    hiddenSet.componentSet = true
    hiddenSet.visible = false
    const hv = node('frame', 10, 10, 80, 40)
    hv.name = 'State=Default'
    hv.component = { variants: { State: 'Default' }, properties: {} }
    hiddenSet.children = [hv.id]

    const figSet = node('section', 0, 150, 300, 120)
    figSet.name = 'FigSet'
    figSet.componentSet = true
    const fv1 = node('frame', 10, 10, 80, 40)
    fv1.name = 'State=Primary, Size=Small'
    fv1.component = { variants: { State: 'Primary', Size: 'Small' }, properties: {} }
    figSet.children = [fv1.id]

    doc.nodes = { [hiddenSet.id]: hiddenSet, [hv.id]: hv, [figSet.id]: figSet, [fv1.id]: fv1 }
    doc.pages[0].children = [hiddenSet.id, figSet.id]

    const editor = trackEditor(doc)
    expect(canEditVariantSet(editor, hiddenSet.id)).toBe(false)
    expect(canEditVariantSet(editor, figSet.id)).toBe(true)

    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    let flushed = false
    const unregister = registerPendingEdit(editor, {
      dirty: () => !flushed,
      commit: () => {
        flushed = true
        return true
      },
    })
    try {
      const base = editor.authoredDocument
      const draft = readVariantDraft(base, base.nodes[figSet.id])!
      draft.rows[0].values = ['Default', 'Large']
      expect(commitVariantDraft(editor, figSet.id, base, draft)).toBe(true)
      expect(flushed).toBe(true)
      expect(editor.undoLabel).toBe('Edit Variant Properties')
      expect(editor.authoredDocument.nodes[fv1.id].name).toBe('State=Default, Size=Large')
      expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
    } finally {
      unregister()
    }
  })
})

// ============================================================================
// Issue #7982 — SketchFindColor, SketchDetachDialog, PageNameDialog, AnimationPanel
// ============================================================================
describe('#7982 UI dialogs and timeline menu', () => {
  test('SketchFindColor guards busy/interactionActive, survives deleted selected variable, and trims opacity space before %', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Find Color UI')
    doc.schemaVersion = 12
    const sys = emptySystem()
    sys.collections.colors = { name: 'Colors', modes: ['Light'], defaultMode: 'Light' }
    sys.activeModes.colors = 'Light'
    sys.variables.accent = { name: 'Accent', collection: 'colors', kind: 'color', values: { Light: '#ff0000' } }
    doc.designSystem = sys

    const rect = node('rectangle', 0, 0, 80, 40)
    rect.fills = [{ ...paint('#ff0000'), opacity: 0.5 }]
    rect.bindings = { 'fills.0.color': 'accent' }
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    const editor = trackEditor(doc)
    editor.select([rect.id])
    const r = mountHost()
    const close = vi.fn()
    act(() => r.render(<SketchFindColor editor={editor} doc={editor.state.doc} close={close} />))

    // Trims whitespace before % in opacity input (inside Find color popover).
    act(() => document.querySelector<HTMLButtonElement>('[data-testid="sketch-find-color-trigger"]')!.click())
    const findOpacity = document.querySelector<HTMLInputElement>('input[aria-label="Find opacity"]')!
    setInputValue(findOpacity, '50 %')
    expect(findOpacity.value).toBe('50')
    expect(document.querySelector('.sketch-find-percent-error')).toBeNull()

    // Deleting the selected color variable and re-rendering does not throw.
    const nextDoc = structuredClone(editor.state.doc)
    delete nextDoc.designSystem!.variables.accent
    expect(() => {
      act(() => r.render(<SketchFindColor editor={editor} doc={nextDoc} close={close} />))
    }).not.toThrow()

    // Prepare a replaceable change and verify busy & interactionActive guards.
    const plainDoc = blank('Plain Color')
    const box = node('rectangle', 0, 0, 40, 40)
    box.fills = [paint('#112233')]
    plainDoc.nodes[box.id] = box
    plainDoc.pages[0].children = [box.id]
    const ed2 = trackEditor(plainDoc)
    ed2.select([box.id])
    act(() => r.render(<SketchFindColor key="ed2" editor={ed2} doc={ed2.state.doc} close={close} />))
    act(() => document.querySelector<HTMLButtonElement>('[data-testid="sketch-replace-color-trigger"]')!.click())
    setInputValue(document.querySelector<HTMLInputElement>('input[aria-label="Replace with color"]')!, '#445566')
    const replaceBtn = document.querySelector<HTMLButtonElement>('.sketch-find-color button.primary')!
    expect(replaceBtn.disabled).toBe(false)

    act(() => ed2.set({ busy: true }))
    expect(replaceBtn.disabled).toBe(true)
    act(() => ed2.set({ busy: false }))
    expect(replaceBtn.disabled).toBe(false)

    // Active drag transaction disables button on render and blocks apply().
    ed2.begin('drag')
    act(() => r.render(<SketchFindColor key="ed2" editor={ed2} doc={ed2.state.doc} close={close} />))
    expect(document.querySelector<HTMLButtonElement>('.sketch-find-color button.primary')!.disabled).toBe(true)
    act(() => ed2.cancel())
  })

  test('SketchDetachDialog ignores right-click backdrop, adds type=button, supports Escape after blur, and guards readOnly', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Detach Dialog')
    const master = node('frame', 0, 0, 80, 40)
    master.component = { variants: {}, properties: {} }
    doc.nodes[master.id] = master
    doc.pages[0].children = [master.id]
    const editor = trackEditor(doc)
    editor.select([master.id])

    const r = mountHost()
    act(() => r.render(<SketchDetachDialog editor={editor} />))
    act(() => {
      detachSketchSymbols(editor, 'instance', [master.id])
    })

    const backdrop = document.querySelector<HTMLElement>('.frame-preset-backdrop')!
    expect(backdrop).not.toBeNull()
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('.sketch-dialog-actions button')]
    expect(buttons).toHaveLength(2)
    expect(buttons.every(btn => btn.getAttribute('type') === 'button')).toBe(true)

    // Right-click backdrop must NOT close dialog.
    act(() => {
      backdrop.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 2 }))
    })
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()

    // Read-only disables primary confirm button.
    act(() => editor.setMutationRestriction('Read only'))
    expect(buttons[1].disabled).toBe(true)
    act(() => editor.setMutationRestriction())
    expect(buttons[1].disabled).toBe(false)

    // Escape closes even when focus moved outside the dialog container.
    document.body.focus()
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(document.querySelector('[role="dialog"]')).toBeNull()

    // Re-open, verify busy disables primary confirm button, and left-click backdrop closes cleanly.
    act(() => {
      detachSketchSymbols(editor, 'instance', [master.id])
    })
    const confirmBtn = document.querySelectorAll<HTMLButtonElement>('.sketch-dialog-actions button')[1]
    expect(confirmBtn.disabled).toBe(false)
    act(() => editor.set({ busy: true }))
    expect(confirmBtn.disabled).toBe(true)
    act(() => editor.set({ busy: false }))
    expect(confirmBtn.disabled).toBe(false)
    const reopenedBackdrop = document.querySelector<HTMLElement>('.frame-preset-backdrop')!
    act(() => {
      reopenedBackdrop.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }))
    })
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })

  test('usePageNameDialog resets draft and uncontrolled input value across overlapping ask() calls', async () => {
    interfacePreference.set({ locale: 'en' })
    let askFn!: (value: string) => Promise<string | null>
    function Harness() {
      const [ask, dialog] = usePageNameDialog()
      askFn = ask
      return <>{dialog}</>
    }
    const r = mountHost()
    act(() => r.render(<Harness />))

    let p1!: Promise<string | null>
    act(() => {
      p1 = askFn('Page Alpha')
    })
    const input1 = document.querySelector<HTMLInputElement>('input')!
    expect(input1.value).toBe('Page Alpha')
    setInputValue(input1, 'Edited Alpha')
    expect(input1.value).toBe('Edited Alpha')

    let p2!: Promise<string | null>
    act(() => {
      p2 = askFn('Page Beta')
    })
    await expect(p1).resolves.toBeNull()

    const input2 = document.querySelector<HTMLInputElement>('input')!
    expect(input2.value).toBe('Page Beta')
    const form = document.querySelector<HTMLFormElement>('form')!
    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await expect(p2).resolves.toBe('Page Beta')
  })

  test('AnimationPanel clamps non-finite menu coordinates, ignores modified/IME Escape, and closes menu on window blur', async () => {
    const posNaN = clampTimelineContextMenuPosition(NaN, 100, 200, 320, 1280, 800)
    expect(Number.isFinite(posNaN.left)).toBe(true)
    expect(Number.isFinite(posNaN.top)).toBe(true)
    const posInf = clampTimelineContextMenuPosition(Infinity, -Infinity, NaN, NaN, 1280, 800)
    expect(Number.isFinite(posInf.left)).toBe(true)
    expect(Number.isFinite(posInf.top)).toBe(true)

    const doc = blank('Timeline Menu')
    const rect = node('rectangle', 0, 0, 80, 80)
    rect.name = 'AnimRect'
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const clip = createClip(doc, doc.pages[0].id, [rect.id])
    doc.animations = [clip]
    const ed = trackEditor(doc)
    ed.select([rect.id])

    const r = mountHost()
    await act(async () => {
      r.render(
        <Timeline
          clip={clip}
          editor={ed}
          easing={{ kind: 'linear' }}
          time={0}
          onTime={vi.fn()}
          playheadMs={null}
        />,
      )
    })

    const kfBtn = document.querySelector<HTMLButtonElement>('button[aria-label="AnimRect 0ms"]')!
    await act(async () => {
      kfBtn.dispatchEvent(new MouseEvent('contextmenu', { clientX: 200, clientY: 200, bubbles: true, cancelable: true }))
    })
    expect(document.querySelector('[role="menu"]')).not.toBeNull()

    // Cmd+Escape and IME Escape must NOT close the context menu.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', metaKey: true, bubbles: true, cancelable: true }))
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true }))
    })
    expect(document.querySelector('[role="menu"]')).not.toBeNull()

    // Window blur closes the context menu.
    await act(async () => {
      window.dispatchEvent(new Event('blur'))
    })
    expect(document.querySelector('[role="menu"]')).toBeNull()
  })
})

// ============================================================================
// Issue #7984 — arrangement-plan, structure-plan, layout-command
// ============================================================================
describe('#7984 arrangement-plan, structure-plan, and layout-command', () => {
  test('planArrangement honors explicit reference without parent and rejects non-finite bounds', () => {
    const aligned = planArrangement(
      CORE_SELECTION_PROFILE,
      [{ x: 10, y: 10, width: 20, height: 20 }],
      'x',
      'center',
      undefined,
      { x: 0, y: 0, width: 200, height: 200 },
    )
    expect(aligned).not.toBeNull()
    expect(aligned?.offsets).toEqual([{ x: 80, y: 0 }])

    expect(
      planArrangement(
        CORE_SELECTION_PROFILE,
        [
          { x: 0, y: 0, width: NaN, height: 10 },
          { x: 20, y: 0, width: 10, height: 10 },
          { x: 40, y: 0, width: 10, height: 10 },
        ],
        'x',
        'distribute',
      ),
    ).toBeNull()

    expect(
      planArrangement(
        CORE_SELECTION_PROFILE,
        [{ x: 10, y: 10, width: 20, height: 20 }],
        'x',
        'center',
        undefined,
        { x: 0, y: 0, width: Infinity, height: 200 },
      ),
    ).toBeNull()
  })

  test('translateNodeWithRepeat keeps transform and repeat.pivot in sync on non-finite deltas, and planContainerPlacement rejects NaN bounds', () => {
    const item = {
      transform: [1, 0, 0, 1, 10, 20] as [number, number, number, number, number, number],
      repeat: {
        kind: 'radial' as const,
        count: 4,
        translation: { x: 0, y: 0 },
        rotation: 90,
        scale: { x: 1, y: 1 },
        pivot: { x: 10, y: 20 },
      },
    }
    translateNodeWithRepeat(item, NaN, 5)
    expect(item.transform).toEqual([1, 0, 0, 1, 10, 20])
    expect(item.repeat.pivot).toEqual({ x: 10, y: 20 })

    translateNodeWithRepeat(item, 5, Infinity)
    expect(item.transform).toEqual([1, 0, 0, 1, 10, 20])
    expect(item.repeat.pivot).toEqual({ x: 10, y: 20 })

    translateNodeWithRepeat(item, 15, -5)
    expect(item.transform).toEqual([1, 0, 0, 1, 25, 15])
    expect(item.repeat.pivot).toEqual({ x: 25, y: 15 })

    expect(() =>
      planContainerPlacement(CORE_SELECTION_PROFILE, { x: 0, y: 0, width: NaN, height: 20 }, [1, 0, 0, 1, 0, 0]),
    ).toThrow()
    expect(() =>
      planContainerPlacement(CORE_SELECTION_PROFILE, { x: Infinity, y: 0, width: 20, height: 20 }, [1, 0, 0, 1, 0, 0]),
    ).toThrow()
  })

  test('prepareLayoutAdd rejects control chars / boundary spaces in id, lone surrogates in name, and localizes default wrapper name', () => {
    const doc = blank('Layout Wrapper')
    const r1 = node('rectangle', 0, 0, 40, 20)
    const r2 = node('rectangle', 60, 0, 40, 20)
    doc.nodes = { [r1.id]: r1, [r2.id]: r2 }
    doc.pages[0].children = [r1.id, r2.id]

    for (const badId of ['bad\u0000id', ' padded ', 'bad\uD800id']) {
      expect(() =>
        prepareLayoutAdd(doc, [r1.id, r2.id], { mode: 'horizontal', id: badId }, { fresh: true }),
      ).toThrow(SelectionCommandError)
    }

    expect(() =>
      prepareLayoutAdd(doc, [r1.id, r2.id], { mode: 'horizontal', name: 'bad\uD800name' }, { fresh: true }),
    ).toThrow(SelectionCommandError)

    interfacePreference.set({ locale: 'en' })
    const enFigma = prepareLayoutAdd(doc, [r1.id, r2.id], { mode: 'horizontal' }, { fresh: true }, false)
    expect(enFigma.wrapper?.name).toBe('Auto layout')
    const enSketch = prepareLayoutAdd(doc, [r1.id, r2.id], { mode: 'horizontal' }, { fresh: true }, true)
    expect(enSketch.wrapper?.name).toBe('Stack')

    interfacePreference.set({ locale: 'zh-CN' })
    const zhFigma = prepareLayoutAdd(doc, [r1.id, r2.id], { mode: 'horizontal' }, { fresh: true }, false)
    expect(zhFigma.wrapper?.name).toBe('自动布局')
    const zhSketch = prepareLayoutAdd(doc, [r1.id, r2.id], { mode: 'horizontal' }, { fresh: true }, true)
    expect(zhSketch.wrapper?.name).toBe('层叠')
  })
})
