// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, test } from 'vitest'
import { insertInstance, stampKeys } from './components'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { allParents, apply, worldMatrix } from './geometry'
import { applyInferredFrame, applyInferredHierarchyToFrame, type InferredHierarchyNode } from './inferred-frame-layout'
import { interfacePreference } from './interface-preference'
import { decodeDocumentBinary, encodeDocumentBinary } from './kernel/binfmt'
import { applyLayoutMode, applyNodeSizing, relativeBase } from './layout-sizing'
import {
  blank, defaultLayout, defaultSizing, defaultTextStyle, effect, node, paint, stroke, validateDocument,
  type DesignDocument, type DesignNode, type Matrix,
} from './model'
import { MultiSelectionLayoutControls } from './MultiSelectionLayoutControls'
import { PendingEditContext } from './pending-edit-context'
import { frameCropPatches } from './selection-properties'
import { editAssetStyles, type Typography } from './sketch-shared-style'
import { isSketchTextStyleOverridden, updateSketchTextStyle } from './sketch-text-style'

let root: Root | undefined
const editors: Editor[] = []

function makeEditor(doc: DesignDocument, mode: 'figma' | 'sketch' = 'figma', locale: 'en' | 'zh-CN' = 'zh-CN') {
  interfacePreference.set({ uiMode: mode, locale })
  const instance = new Editor(validateDocument(doc))
  editors.push(instance)
  return instance
}

async function renderUi(element: ReactNode) {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => { root?.render(element) })
}

afterEach(() => {
  if (root) act(() => root?.unmount())
  root = undefined
  editors.splice(0).forEach(e => e.dispose())
  interfacePreference.reset()
  document.body.replaceChildren()
})

describe('#6967 K-scale component instance with swapped nested instance', () => {
  function buildSwappedInstanceDoc() {
    const doc = blank('Swapped nested instance scale #6967')
    doc.schemaVersion = 42

    // IconMaster: 24x24, black 2px stroke, square corners, no shadow
    const iconMaster = node('frame', 0, 0, 24, 24)
    iconMaster.name = 'IconMaster'
    iconMaster.fills = [paint('#111111')]
    iconMaster.strokes = [{ ...stroke('#000000', 2) }]
    iconMaster.radii = [0, 0, 0, 0]
    iconMaster.component = { variants: {}, properties: {} }

    // BadgeMaster: 60x30, blue fill, capsule radii [15,15,15,15], green 5px stroke, drop shadow radius 10, nested 12px text
    const badgeMaster = node('frame', 120, 0, 60, 30)
    badgeMaster.name = 'BadgeMaster'
    badgeMaster.fills = [paint('#007aff')]
    badgeMaster.radii = [15, 15, 15, 15]
    badgeMaster.strokes = [{ ...stroke('#00aa44', 5) }]
    badgeMaster.effects = [{ ...effect('shadow'), radius: 10, x: 0, y: 4 }]
    badgeMaster.component = { variants: {}, properties: {} }

    const badgeText = node('text', 8, 6, 44, 18)
    badgeText.name = 'BadgeLabel'
    badgeText.text = 'NEW'
    badgeText.fontSize = 12
    badgeText.textStyle = { ...defaultTextStyle(), weight: 700 }
    badgeText.componentKey = 'badge-label'
    badgeMaster.children = [badgeText.id]

    // OuterMaster: 200x120 containing nested IconMaster instance at (20, 20)
    const outerMaster = node('frame', 300, 0, 200, 120)
    outerMaster.name = 'OuterMaster'
    outerMaster.fills = [paint('#ffffff')]
    outerMaster.component = { variants: {}, properties: {} }

    doc.nodes[iconMaster.id] = iconMaster
    doc.nodes[badgeMaster.id] = badgeMaster
    doc.nodes[badgeText.id] = badgeText
    doc.nodes[outerMaster.id] = outerMaster
    doc.pages[0].children = [iconMaster.id, badgeMaster.id, outerMaster.id]
    stampKeys(doc, iconMaster.id)
    stampKeys(doc, badgeMaster.id)

    const pageId = doc.pages[0].id
    const slotInstId = insertInstance(doc, iconMaster.id, pageId, { x: 320, y: 20 }, outerMaster.id)
    doc.nodes[slotInstId].componentKey = 'slot'
    stampKeys(doc, outerMaster.id)

    const outerInstId = insertInstance(doc, outerMaster.id, pageId, { x: 600, y: 100 })
    const outerInst = doc.nodes[outerInstId]
    outerInst.instance!.overrides.slot = { swapComponent: badgeMaster.id }
    return { doc, iconMaster, badgeMaster, badgeText, outerMaster, outerInst }
  }

  test('scaling 2x resolves swapped nested master dimensions, radii, stroke, shadow, fill, and text child, and compounds on repeat scale', () => {
    const { doc, badgeMaster, outerInst } = buildSwappedInstanceDoc()
    const editor = makeEditor(doc)
    const findChild = (key: string): DesignNode | undefined =>
      Object.values(editor.state.doc.nodes).find(
        n => n.instanceOrigin?.owner === outerInst.id && n.instanceOrigin.key === key,
      )

    const beforeSlot = findChild('slot')
    expect(beforeSlot).toBeDefined()
    expect(beforeSlot?.width).toBe(60)
    expect(beforeSlot?.height).toBe(30)
    expect(beforeSlot?.fills[0]?.color).toBe('#007aff')
    expect(beforeSlot?.radii).toEqual([15, 15, 15, 15])
    expect(beforeSlot?.strokes[0]?.width).toBe(5)
    expect(beforeSlot?.strokes[0]?.paint.color).toBe('#00aa44')
    expect(beforeSlot?.effects[0]?.radius).toBe(10)

    const beforeBinary = encodeDocumentBinary(editor.authoredDocument)
    editor.select([outerInst.id])
    expect(editor.scaleSelection(2)).toBe(true)

    const scaledOuter = editor.state.doc.nodes[outerInst.id]
    expect(scaledOuter.width).toBe(400)
    expect(scaledOuter.height).toBe(240)

    const scaledSlot = findChild('slot')
    expect(scaledSlot?.width).toBe(120)
    expect(scaledSlot?.height).toBe(60)
    expect(scaledSlot?.transform[4]).toBeCloseTo(40, 6)
    expect(scaledSlot?.transform[5]).toBeCloseTo(40, 6)
    expect(scaledSlot?.fills[0]?.color).toBe('#007aff')
    expect(scaledSlot?.radii).toEqual([30, 30, 30, 30])
    expect(scaledSlot?.strokes[0]?.width).toBe(10)
    expect(scaledSlot?.strokes[0]?.paint.color).toBe('#00aa44')
    expect(scaledSlot?.effects[0]?.radius).toBe(20)
    expect(scaledSlot?.effects[0]?.y).toBe(8)

    const scaledLabel = findChild('slot/badge-label')
    expect(scaledLabel?.fontSize).toBe(24)
    expect(scaledLabel?.width).toBe(88)
    expect(scaledLabel?.height).toBe(36)

    // Master must stay untouched
    expect(editor.state.doc.nodes[badgeMaster.id].width).toBe(60)
    expect(editor.state.doc.nodes[badgeMaster.id].radii).toEqual([15, 15, 15, 15])

    // Second 2x scale compounds on the scaled overrides without reverting to 1x master
    expect(editor.scaleSelection(2)).toBe(true)
    const doubleSlot = findChild('slot')
    expect(doubleSlot?.width).toBe(240)
    expect(doubleSlot?.height).toBe(120)
    expect(doubleSlot?.radii).toEqual([60, 60, 60, 60])
    expect(doubleSlot?.strokes[0]?.width).toBe(20)
    expect(doubleSlot?.effects[0]?.radius).toBe(40)
    expect(findChild('slot/badge-label')?.fontSize).toBe(48)

    // Undo twice restores exact binary snapshot
    editor.undo()
    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBinary)
    editor.redo()
    expect(findChild('slot')?.width).toBe(120)
    expect(findChild('slot')?.strokes[0]?.paint.color).toBe('#00aa44')
  })

  test('scaling resolves instance-swap component property bindings on outer instances', () => {
    const { doc, iconMaster, badgeMaster, outerMaster, outerInst } = buildSwappedInstanceDoc()
    outerMaster.component!.properties = {
      slotSwap: {
        kind: 'instance-swap',
        name: 'Slot',
        defaultValue: iconMaster.id,
        targetKey: 'slot',
      },
    }
    // Use propertyValues instead of direct overrides.slot.swapComponent
    delete outerInst.instance!.overrides.slot
    outerInst.instance!.propertyValues = { slotSwap: badgeMaster.id }

    const editor = makeEditor(doc)
    editor.select([outerInst.id])
    expect(editor.scaleSelection(2)).toBe(true)

    const scaledSlot = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === outerInst.id && n.instanceOrigin.key === 'slot',
    )
    expect(scaledSlot?.width).toBe(120)
    expect(scaledSlot?.height).toBe(60)
    expect(scaledSlot?.fills[0]?.color).toBe('#007aff')
    expect(scaledSlot?.radii).toEqual([30, 30, 30, 30])
    expect(scaledSlot?.strokes[0]?.width).toBe(10)
    expect(scaledSlot?.strokes[0]?.paint.color).toBe('#00aa44')
  })

  test('scaling resolves deeply nested swap-inside-swap instances without reverting inner swapped master', () => {
    const doc = blank('Nested swap-inside-swap #6967')
    doc.schemaVersion = 42
    const pageId = doc.pages[0].id

    const defaultLeaf = node('frame', 0, 0, 20, 20)
    defaultLeaf.fills = [paint('#222222')]
    defaultLeaf.strokes = [{ ...stroke('#000000', 1) }]
    defaultLeaf.component = { variants: {}, properties: {} }

    const swappedLeaf = node('frame', 60, 0, 50, 25)
    swappedLeaf.fills = [paint('#007aff')]
    swappedLeaf.radii = [12, 12, 12, 12]
    swappedLeaf.strokes = [{ ...stroke('#00aa44', 4) }]
    swappedLeaf.component = { variants: {}, properties: {} }

    const midDefault = node('frame', 160, 0, 40, 40)
    midDefault.component = { variants: {}, properties: {} }

    const midSwapped = node('frame', 240, 0, 100, 60)
    midSwapped.component = { variants: {}, properties: {} }

    const outer = node('frame', 400, 0, 180, 100)
    outer.component = { variants: {}, properties: {} }

    for (const n of [defaultLeaf, swappedLeaf, midDefault, midSwapped, outer]) doc.nodes[n.id] = n
    doc.pages[0].children = [defaultLeaf.id, swappedLeaf.id, midDefault.id, midSwapped.id, outer.id]
    stampKeys(doc, defaultLeaf.id)
    stampKeys(doc, swappedLeaf.id)
    stampKeys(doc, midDefault.id)

    const innerSlotId = insertInstance(doc, defaultLeaf.id, pageId, { x: 250, y: 15 }, midSwapped.id)
    doc.nodes[innerSlotId].componentKey = 'inner'
    stampKeys(doc, midSwapped.id)

    const midSlotId = insertInstance(doc, midDefault.id, pageId, { x: 420, y: 20 }, outer.id)
    doc.nodes[midSlotId].componentKey = 'mid'
    stampKeys(doc, outer.id)

    const outerInstId = insertInstance(doc, outer.id, pageId, { x: 640, y: 40 })
    doc.nodes[outerInstId].instance!.overrides = {
      mid: { swapComponent: midSwapped.id },
      'mid/inner': { swapComponent: swappedLeaf.id },
    }

    const editor = makeEditor(doc)
    editor.select([outerInstId])
    expect(editor.scaleSelection(2)).toBe(true)

    const scaledInner = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === outerInstId && n.instanceOrigin.key === 'mid/inner',
    )
    expect(scaledInner?.width).toBe(100)
    expect(scaledInner?.height).toBe(50)
    expect(scaledInner?.radii).toEqual([24, 24, 24, 24])
    expect(scaledInner?.strokes[0]?.width).toBe(8)
    expect(scaledInner?.fills[0]?.color).toBe('#007aff')
  })
})

describe('#6964 K-scale connector free endpoints', () => {
  function connectorNode(
    from: NonNullable<DesignNode['connector']>['from'],
    to: NonNullable<DesignNode['connector']>['to'],
    style: NonNullable<DesignNode['connector']>['style'] = 'straight',
  ): DesignNode {
    const c = node('vector', 0, 0, 100, 100)
    c.name = 'Connector'
    c.fills = []
    c.strokes = [{ ...stroke('#111111', 2) }]
    c.connector = { from, to, style }
    return c
  }

  test('standalone free connector scales both endpoints proportionally around center and corner anchors', () => {
    const doc = blank('Standalone connector #6964')
    doc.schemaVersion = 42
    const conn = connectorNode(
      { point: { x: 100, y: 100 } },
      { point: { x: 300, y: 100 } },
    )
    doc.nodes[conn.id] = conn
    doc.pages[0].children = [conn.id]

    const editor = makeEditor(doc)
    const before = encodeDocumentBinary(editor.authoredDocument)
    editor.select([conn.id])
    expect(editor.scaleSelection(2, 4)).toBe(true) // center anchor (200, 100)
    const afterCenter = editor.state.doc.nodes[conn.id]
    expect(afterCenter.connector?.from.point.x).toBeCloseTo(0, 6)
    expect(afterCenter.connector?.from.point.y).toBeCloseTo(100, 6)
    expect(afterCenter.connector?.to.point.x).toBeCloseTo(400, 6)
    expect(afterCenter.connector?.to.point.y).toBeCloseTo(100, 6)
    expect(afterCenter.strokes[0]?.width).toBe(4)

    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)

    // Top-left anchor (0) keeps (100, 100) fixed and stretches to (500, 100)
    expect(editor.scaleSelection(2, 0)).toBe(true)
    const afterCorner = editor.state.doc.nodes[conn.id]
    expect(afterCorner.connector?.from.point.x).toBeCloseTo(100, 6)
    expect(afterCorner.connector?.from.point.y).toBeCloseTo(100, 6)
    expect(afterCorner.connector?.to.point.x).toBeCloseTo(500, 6)
    expect(afterCorner.connector?.to.point.y).toBeCloseTo(100, 6)
  })

  test('frame containing half-attached and free connectors scales free endpoints in sync with sibling nodes', () => {
    const doc = blank('DiagramFrame connector #6964')
    doc.schemaVersion = 42
    const frame = node('frame', 0, 0, 400, 200)
    frame.name = 'DiagramFrame'
    const nodeA = node('rectangle', 20, 40, 100, 60)
    nodeA.name = 'NodeA'
    const targetDot = node('ellipse', 280, 60, 20, 20)
    targetDot.name = 'TargetDot'
    // Half-attached: from NodeA right center (120, 70) to free point (280, 70) = TargetDot left center (length 160)
    const halfConn = connectorNode(
      { nodeId: nodeA.id, anchor: { x: 1, y: 0.5 }, point: { x: 120, y: 70 } },
      { point: { x: 280, y: 70 } },
      'elbow',
    )
    // Fully free connector inside frame from (40, 150) to (240, 150)
    const freeConn = connectorNode(
      { point: { x: 40, y: 150 } },
      { point: { x: 240, y: 150 } },
    )
    frame.children = [nodeA.id, targetDot.id, halfConn.id, freeConn.id]
    doc.nodes[frame.id] = frame
    doc.nodes[nodeA.id] = nodeA
    doc.nodes[targetDot.id] = targetDot
    doc.nodes[halfConn.id] = halfConn
    doc.nodes[freeConn.id] = freeConn
    doc.pages[0].children = [frame.id]

    const editor = makeEditor(doc)
    const before = encodeDocumentBinary(editor.authoredDocument)
    editor.select([frame.id])
    expect(editor.scaleSelection(2, 4)).toBe(true)

    const d = editor.state.doc
    const parents = allParents(d)
    const scaledNodeA = d.nodes[nodeA.id]
    const scaledDot = d.nodes[targetDot.id]
    const scaledHalf = d.nodes[halfConn.id]
    const scaledFree = d.nodes[freeConn.id]

    const nodeARight = apply(worldMatrix(d, nodeA.id, parents), { x: scaledNodeA.width, y: scaledNodeA.height / 2 })
    const dotLeft = apply(worldMatrix(d, targetDot.id, parents), { x: 0, y: scaledDot.height / 2 })

    // Half-attached connector's free endpoint must stay pinned to TargetDot's left center and double in length (160 -> 320)
    expect(scaledHalf.connector?.from.nodeId).toBe(nodeA.id)
    expect(scaledHalf.connector?.to.point.x).toBeCloseTo(dotLeft.x, 5)
    expect(scaledHalf.connector?.to.point.y).toBeCloseTo(dotLeft.y, 5)
    expect(scaledHalf.connector!.to.point.x - nodeARight.x).toBeCloseTo(320, 5)

    // Free connector inside frame doubles length (200 -> 400) around frame center (200, 100)
    expect(scaledFree.connector?.from.point.x).toBeCloseTo(-120, 5)
    expect(scaledFree.connector?.from.point.y).toBeCloseTo(200, 5)
    expect(scaledFree.connector?.to.point.x).toBeCloseTo(280, 5)
    expect(scaledFree.connector?.to.point.y).toBeCloseTo(200, 5)

    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
  })

  test('rotated parent frame containing a half-attached connector scales free endpoint onto rotated target', () => {
    const doc = blank('Rotated frame connector #6964')
    doc.schemaVersion = 42
    const rad = Math.PI / 6
    const c = Math.cos(rad)
    const s = Math.sin(rad)
    const frame = node('frame', 0, 0, 300, 160)
    frame.transform = [c, s, -s, c, 200, 100] as Matrix
    const box = node('rectangle', 20, 40, 80, 40)
    const target = node('ellipse', 200, 50, 20, 20)
    const targetLeftLocal = { x: 200, y: 60 }
    const targetLeftWorld = apply(frame.transform, targetLeftLocal)
    const conn = connectorNode(
      { nodeId: box.id, anchor: { x: 1, y: 0.5 }, point: apply(frame.transform, { x: 100, y: 60 }) },
      { point: targetLeftWorld },
    )
    frame.children = [box.id, target.id, conn.id]
    for (const n of [frame, box, target, conn]) doc.nodes[n.id] = n
    doc.pages[0].children = [frame.id]

    const editor = makeEditor(doc)
    editor.select([frame.id])
    expect(editor.scaleSelection(2, 4)).toBe(true)

    const d = editor.state.doc
    const parents = allParents(d)
    const scaledTarget = d.nodes[target.id]
    const scaledTargetLeft = apply(worldMatrix(d, target.id, parents), { x: 0, y: scaledTarget.height / 2 })
    const scaledConn = d.nodes[conn.id]
    expect(scaledConn.connector?.to.point.x).toBeCloseTo(scaledTargetLeft.x, 4)
    expect(scaledConn.connector?.to.point.y).toBeCloseTo(scaledTargetLeft.y, 4)
  })
})

describe('#6970 Auto-layout & Sketch Stack sizing, Grid conversion, inferred hierarchy, and crop', () => {
  test('Arm 1: setting both axes to Fill on a child switches BOTH Hug parent axes to Fixed', () => {
    const doc = blank('Dual-axis Fill #6970')
    const parent = node('frame', 0, 0, 200, 120)
    parent.layout = { ...defaultLayout(), mode: 'horizontal', padding: [10, 10, 10, 10] }
    parent.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
    const child = node('rectangle', 0, 0, 80, 40)
    child.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
    parent.children = [child.id]
    doc.nodes[parent.id] = parent
    doc.nodes[child.id] = child
    doc.pages[0].children = [parent.id]

    const editor = makeEditor(doc, 'figma')
    const notices: ReturnType<typeof applyNodeSizing>[] = []
    expect(editor.change('Dual fill', draft => {
      notices.push(applyNodeSizing(draft, draft.nodes[child.id], { width: 'fill', height: 'fill' }, {
        figma: true,
        parentId: parent.id,
      }))
    }).status).toBe('committed')

    const updatedParent = editor.state.doc.nodes[parent.id]
    const updatedChild = editor.state.doc.nodes[child.id]
    expect(updatedParent.sizing?.width).toBe('fixed')
    expect(updatedParent.sizing?.height).toBe('fixed')
    expect(updatedChild.sizing?.width).toBe('fill')
    expect(updatedChild.sizing?.height).toBe('fill')
    expect(notices[0]?.axis).toBe('width')
  })

  test('Arm 2: MultiSelectionLayoutControls switching multi-selected frames to Grid preserves flow column counts instead of default 3', async () => {
    const doc = blank('Multi-select Grid #6970')
    doc.schemaVersion = 43
    const vertical = node('frame', 0, 0, 200, 200)
    vertical.layout = { ...defaultLayout(), mode: 'vertical', columns: 3 }
    const v1 = node('rectangle', 0, 0, 50, 30)
    const v2 = node('rectangle', 0, 40, 50, 30)
    vertical.children = [v1.id, v2.id]

    const horizontal = node('frame', 300, 0, 400, 100)
    horizontal.layout = { ...defaultLayout(), mode: 'horizontal', columns: 3 }
    const hKids = Array.from({ length: 4 }, (_, i) => node('rectangle', i * 60, 0, 50, 30))
    horizontal.children = hKids.map(k => k.id)

    for (const item of [vertical, v1, v2, horizontal, ...hKids]) doc.nodes[item.id] = item
    doc.pages[0].children = [vertical.id, horizontal.id]

    const editor = makeEditor(doc, 'figma', 'en')
    editor.select([vertical.id, horizontal.id])
    await renderUi(
      <PendingEditContext.Provider value={editor}>
        <MultiSelectionLayoutControls
          editor={editor}
          nodes={[editor.state.doc.nodes[vertical.id], editor.state.doc.nodes[horizontal.id]]}
        />
      </PendingEditContext.Provider>,
    )

    const directionTrigger = document.querySelector<HTMLButtonElement>('button[aria-label="Direction"], button[aria-label="Layout direction"]')
      ?? document.querySelector<HTMLButtonElement>('.labeled-select button[aria-haspopup="listbox"]')
    expect(directionTrigger).not.toBeNull()
    await act(async () => { directionTrigger?.click() })
    const gridOption = document.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="grid"]')
    expect(gridOption).not.toBeNull()
    await act(async () => { gridOption?.click() })

    expect(editor.state.doc.nodes[vertical.id].layout?.mode).toBe('grid')
    expect(editor.state.doc.nodes[vertical.id].layout?.columns).toBe(1)
    expect(editor.state.doc.nodes[horizontal.id].layout?.mode).toBe('grid')
    expect(editor.state.doc.nodes[horizontal.id].layout?.columns).toBe(4)

    // Direct applyLayoutMode unit check as well
    const standalone = node('frame', 0, 0, 120, 120)
    standalone.layout = { ...defaultLayout(), mode: 'vertical', columns: 3 }
    const s1 = node('rectangle', 0, 0, 40, 40)
    const s2 = node('rectangle', 0, 50, 40, 40)
    standalone.children = [s1.id, s2.id]
    const unitDoc = blank('unit')
    unitDoc.nodes[standalone.id] = standalone
    unitDoc.nodes[s1.id] = s1
    unitDoc.nodes[s2.id] = s2
    applyLayoutMode(standalone, 'grid', false, unitDoc)
    expect(standalone.layout?.mode).toBe('grid')
    expect(standalone.layout?.columns).toBe(1)
  })

  test('Arm 3: inferred child stacks and frames in Sketch mode receive bindings.sketchStack = "true" and Sketch alignment', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Inferred Sketch hierarchy #6970')
    const rootFrame = node('frame', 0, 0, 300, 200)
    const a = node('rectangle', 0, 0, 60, 40)
    const b = node('rectangle', 80, 0, 60, 40)
    const c = node('rectangle', 0, 80, 140, 40)
    rootFrame.children = [a.id, b.id, c.id]
    for (const n of [rootFrame, a, b, c]) doc.nodes[n.id] = n
    doc.pages[0].children = [rootFrame.id]

    const tree: InferredHierarchyNode = {
      kind: 'stack',
      direction: 'vertical',
      gap: 40,
      padding: [0, 0, 0, 0],
      bounds: [0, 0, 140, 120],
      children: [
        {
          kind: 'stack',
          direction: 'horizontal',
          gap: 20,
          padding: [0, 0, 0, 0],
          bounds: [0, 0, 140, 40],
          children: [{ kind: 'leaf', id: a.id }, { kind: 'leaf', id: b.id }],
        },
        { kind: 'leaf', id: c.id },
      ],
    }

    expect(applyInferredHierarchyToFrame(doc, rootFrame.id, tree)).toBe(true)
    expect(doc.nodes[rootFrame.id].bindings?.sketchStack).toBe('true')
    const nestedStackId = doc.nodes[rootFrame.id].children.find(id => id !== c.id)
    expect(nestedStackId).toBeDefined()
    const nestedStack = doc.nodes[nestedStackId!]
    expect(nestedStack.bindings?.sketchStack).toBe('true')
    expect(nestedStack.layout?.mode).toBe('horizontal')
    expect(nestedStack.layout?.stackingOrder).toBe('first-on-top')

    // applyInferredFrame in Sketch mode also sets sketchStack
    const flatFrame = node('frame', 400, 0, 200, 60)
    const f1 = node('rectangle', 0, 0, 50, 40)
    const f2 = node('rectangle', 60, 0, 50, 40)
    flatFrame.children = [f1.id, f2.id]
    for (const n of [flatFrame, f1, f2]) doc.nodes[n.id] = n
    doc.pages[0].children.push(flatFrame.id)
    expect(applyInferredFrame(doc, flatFrame.id, {
      direction: 'horizontal',
      gap: 10,
      padding: [0, 0, 0, 0],
      bannerChildren: [],
      flowOrder: [f1.id, f2.id],
    })).toBe(true)
    expect(doc.nodes[flatFrame.id].bindings?.sketchStack).toBe('true')

    // Figma mode must NOT tag sketchStack
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const figmaRoot = node('frame', 0, 300, 300, 200)
    const fa = node('rectangle', 0, 0, 60, 40)
    const fb = node('rectangle', 80, 0, 60, 40)
    figmaRoot.children = [fa.id, fb.id]
    for (const n of [figmaRoot, fa, fb]) doc.nodes[n.id] = n
    doc.pages[0].children.push(figmaRoot.id)
    expect(applyInferredHierarchyToFrame(doc, figmaRoot.id, {
      kind: 'stack',
      direction: 'vertical',
      gap: 10,
      padding: [0, 0, 0, 0],
      bounds: [0, 0, 140, 40],
      children: [{
        kind: 'stack',
        direction: 'horizontal',
        gap: 20,
        padding: [0, 0, 0, 0],
        bounds: [0, 0, 140, 40],
        children: [{ kind: 'leaf', id: fa.id }, { kind: 'leaf', id: fb.id }],
      }],
    })).toBe(true)
    expect(doc.nodes[figmaRoot.id].bindings?.sketchStack).toBeUndefined()
    const figmaSub = doc.nodes[doc.nodes[figmaRoot.id].children[0]]
    expect(figmaSub.bindings?.sketchStack).toBeUndefined()
  })

  test('Arm 4: frameCropPatches on Sketch Stack preserves main-axis Relative child pixel width across WASM layout commit', () => {
    const doc = blank('Sketch Stack crop #6970')
    doc.schemaVersion = 42
    const stack = node('frame', 0, 0, 300, 120)
    stack.layout = { ...defaultLayout(), mode: 'horizontal', gap: 20, padding: [10, 10, 10, 10], stackingOrder: 'first-on-top' }
    stack.bindings = { sketchStack: 'true' }
    const fixedKid = node('rectangle', 0, 0, 100, 40)
    fixedKid.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
    const relKid = node('rectangle', 0, 0, 80, 40)
    relKid.sizing = { ...defaultSizing(), width: 'relative', widthRatio: 0.5, height: 'fixed' }
    const absRelKid = node('rectangle', 10, 10, 150, 30)
    absRelKid.sizing = { ...defaultSizing(), absolute: true, width: 'relative', widthRatio: 0.5, height: 'fixed' }
    stack.children = [absRelKid.id, relKid.id, fixedKid.id]
    for (const n of [stack, fixedKid, relKid, absRelKid]) doc.nodes[n.id] = n
    doc.pages[0].children = [stack.id]

    const editor = makeEditor(doc, 'sketch')
    // Remaining space at width=300: 300 - 20 (padding) - 20 (gap) - 100 (fixedKid) = 160 -> 0.5 * 160 = 80
    expect(editor.state.doc.nodes[relKid.id].width).toBeCloseTo(80, 5)
    expect(editor.state.doc.nodes[absRelKid.id].width).toBeCloseTo(150, 5)

    // Crop stack width 300 -> 400 (Cmd-resize)
    const before = editor.state.doc
    const patches = frameCropPatches(before, stack.id, { width: 400 })
    // New remaining space: 400 - 20 - 20 - 100 = 260 -> ratio = 80 / 260
    expect(patches[relKid.id]?.sizing?.widthRatio).toBeCloseTo(80 / 260, 6)
    // Absolute relative child uses full parent width: 150 / 400 = 0.375
    expect(relativeBase(before, { ...before.nodes[stack.id], width: 400 }, before.nodes[absRelKid.id], 'width')).toBe(400)
    expect(patches[absRelKid.id]?.sizing?.widthRatio).toBeCloseTo(150 / 400, 6)

    expect(editor.change('裁切画框', draft => {
      for (const [id, patch] of Object.entries(patches)) Object.assign(draft.nodes[id], patch)
    }).status).toBe('committed')

    expect(editor.state.doc.nodes[stack.id].width).toBeCloseTo(400, 5)
    expect(editor.state.doc.nodes[relKid.id].width).toBeCloseTo(80, 5)
    expect(editor.state.doc.nodes[absRelKid.id].width).toBeCloseTo(150, 5)
  })

  test('Arm 4b: frameCropPatches on vertical Sketch Stack preserves main-axis Relative child pixel height', () => {
    const doc = blank('Vertical Sketch Stack crop #6970')
    doc.schemaVersion = 42
    const stack = node('frame', 0, 0, 120, 300)
    stack.layout = { ...defaultLayout(), mode: 'vertical', gap: 20, padding: [10, 10, 10, 10], stackingOrder: 'first-on-top' }
    stack.bindings = { sketchStack: 'true' }
    const fixedKid = node('rectangle', 0, 0, 60, 100)
    fixedKid.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
    const relKid = node('rectangle', 0, 0, 60, 80)
    relKid.sizing = { ...defaultSizing(), width: 'fixed', height: 'relative', heightRatio: 0.5 }
    stack.children = [relKid.id, fixedKid.id]
    for (const n of [stack, fixedKid, relKid]) doc.nodes[n.id] = n
    doc.pages[0].children = [stack.id]

    const editor = makeEditor(doc, 'sketch')
    expect(editor.state.doc.nodes[relKid.id].height).toBeCloseTo(80, 5)

    const patches = frameCropPatches(editor.state.doc, stack.id, { height: 420 })
    // New remaining vertical space: 420 - 20 - 20 - 100 = 280 -> ratio = 80 / 280
    expect(patches[relKid.id]?.sizing?.heightRatio).toBeCloseTo(80 / 280, 6)
    expect(editor.change('裁切画框', draft => {
      for (const [id, patch] of Object.entries(patches)) Object.assign(draft.nodes[id], patch)
    }).status).toBe('committed')

    expect(editor.state.doc.nodes[stack.id].height).toBeCloseTo(420, 5)
    expect(editor.state.doc.nodes[relKid.id].height).toBeCloseTo(80, 5)
  })
})

describe('#6868 remaining Sketch shared text style update & editAssetStyles variable binding arms', () => {
  const red = '#ef4444'
  const dark = '#0f172a'
  const green = '#10b981'

  function textUpdateDoc(includeColor = true) {
    const doc = blank('Text Style Update Bindings #6868')
    doc.schemaVersion = 42
    const sys = doc.designSystem = emptySystem()
    sys.collections.c = { name: 'Tokens', modes: ['m'], defaultMode: 'm' }
    for (const [id, v] of Object.entries({ w: 200, size28: 28, wt700: 700, ls4: 4, lh2: 2 })) {
      sys.variables[id] = { name: id, kind: 'number', collection: 'c', values: { m: v } }
    }
    sys.variables.red = { name: 'Red', kind: 'color', collection: 'c', values: { m: red } }
    sys.styles.caption = {
      name: 'Caption',
      kind: 'text',
      value: {
        fontSize: 12,
        weight: 400,
        letterSpacing: 0,
        lineHeight: 1.35,
        color: dark,
        includeColor,
        includeAlignment: true,
        align: 'start',
      } satisfies Typography,
    }

    // Source text overridden to 20px, weight 600, letterSpacing 1.5, lineHeight 1.6, paragraphSpacing 8, paragraphIndent 6, green fill
    const source = node('text', 0, 0, 200, 40)
    source.text = 'Source'
    source.fontSize = 20
    source.textStyle = { ...defaultTextStyle(), weight: 600, letterSpacing: 1.5, lineHeight: 1.6, paragraphSpacing: 8, paragraphIndent: 6, align: 'center' }
    source.fills = [paint(green)]
    source.styleRefs = { textStyle: 'caption' }
    source.sketchTextStyleOverridden = true
    source.bindings = { width: 'w' }

    // Consumer 1: bound fontSize + fills.0.color + textStyle.weight + textStyle.letterSpacing + unrelated width
    const c1 = node('text', 0, 60, 200, 40)
    c1.text = 'Consumer1'
    c1.fontSize = 28
    c1.textStyle = { ...defaultTextStyle(), weight: 700, letterSpacing: 4, align: 'start' }
    c1.fills = [paint(red)]
    c1.styleRefs = { textStyle: 'caption' }
    c1.bindings = {
      width: 'w',
      fontSize: 'size28',
      'fills.0.color': 'red',
      'textStyle.weight': 'wt700',
      'textStyle.letterSpacing': 'ls4',
    }

    // Consumer 2: 2 fills with fills.1.color bound when includeColor=false, or 1 fill with fills.0.color when includeColor=true
    const c2 = node('text', 0, 120, 200, 40)
    c2.text = 'Consumer2'
    c2.fontSize = 12
    c2.textStyle = { ...defaultTextStyle(), weight: 400, letterSpacing: 0, align: 'start' }
    c2.fills = includeColor ? [paint(red)] : [paint(dark), paint(red)]
    c2.styleRefs = { textStyle: 'caption' }
    c2.bindings = includeColor ? { width: 'w', 'fills.0.color': 'red' } : { width: 'w', 'fills.1.color': 'red' }

    // Consumer 3: rich text runs bound on textRuns.0.color + textStyle.lineHeight + textStyle.paragraphSpacing + textStyle.paragraphIndent
    const c3 = node('text', 0, 180, 200, 40)
    c3.text = 'RichText'
    c3.fontSize = 12
    c3.textStyle = { ...defaultTextStyle(), weight: 400, letterSpacing: 0, lineHeight: 2, paragraphSpacing: 4, paragraphIndent: 4, align: 'start' }
    c3.fills = [paint(dark)]
    c3.textRuns = [{ start: 0, end: 8, color: red, fontSize: 12, weight: 400 }]
    c3.styleRefs = { textStyle: 'caption' }
    c3.bindings = {
      width: 'w',
      'textRuns.0.color': 'red',
      'textStyle.lineHeight': 'lh2',
      'textStyle.paragraphSpacing': 'ls4',
      'textStyle.paragraphIndent': 'ls4',
    }

    for (const n of [source, c1, c2, c3]) doc.nodes[n.id] = n
    doc.pages[0].children = [source.id, c1.id, c2.id, c3.id]
    return { doc, source, c1, c2, c3 }
  }

  test('updateSketchTextStyle propagates cleanly across bound fontSize, 2-fill fills.1.color, textStyle.*, and textRuns.* consumers', () => {
    const { doc, source, c1, c2, c3 } = textUpdateDoc()
    const editor = makeEditor(doc, 'sketch')
    const before = encodeDocumentBinary(editor.authoredDocument)

    editor.select([source.id])
    expect(updateSketchTextStyle(editor)).toBe(true)

    const d = editor.state.doc
    // Consumer 1 inherits all updated style values and keeps only unrelated width binding
    expect(d.nodes[c1.id].fontSize).toBe(20)
    expect(d.nodes[c1.id].fills.map(f => f.color)).toEqual([green])
    expect(d.nodes[c1.id].textStyle?.weight).toBe(600)
    expect(d.nodes[c1.id].textStyle?.letterSpacing).toBe(1.5)
    expect(d.nodes[c1.id].textStyle?.align).toBe('center')
    expect(d.nodes[c1.id].bindings).toEqual({ width: 'w' })
    expect(isSketchTextStyleOverridden(d, d.nodes[c1.id])).toBe(false)

    // Consumer 2 shrinks from 2 fills to 1 fill cleanly without Binding property does not exist
    expect(d.nodes[c2.id].fontSize).toBe(20)
    expect(d.nodes[c2.id].fills.map(f => f.color)).toEqual([green])
    expect(d.nodes[c2.id].bindings).toEqual({ width: 'w' })

    // Consumer 3 updates bound text runs and paragraph/line-height bindings cleanly
    expect(d.nodes[c3.id].fontSize).toBe(20)
    expect(d.nodes[c3.id].fills.map(f => f.color)).toEqual([green])
    expect(d.nodes[c3.id].textRuns?.[0]?.color).toBe(green)
    expect(d.nodes[c3.id].textRuns?.[0]?.fontSize).toBe(20)
    expect(d.nodes[c3.id].textRuns?.[0]?.weight).toBe(600)
    expect(d.nodes[c3.id].textStyle?.lineHeight).toBeCloseTo(1.6, 5)
    expect(d.nodes[c3.id].textStyle?.paragraphSpacing).toBe(8)
    expect(d.nodes[c3.id].textStyle?.paragraphIndent).toBe(6)
    expect(d.nodes[c3.id].bindings).toEqual({ width: 'w' })

    // Binary roundtrip + undo/redo exactness
    const after = encodeDocumentBinary(editor.authoredDocument)
    expect(encodeDocumentBinary(validateDocument(decodeDocumentBinary(after)))).toEqual(after)
    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    editor.redo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(after)
  })

  test('editAssetStyles(kind: text) toggling includeColor false -> true clears 2-fill and textRuns bindings atomically', () => {
    const { doc, c2, c3 } = textUpdateDoc(false)
    const editor = makeEditor(doc, 'sketch')

    const committed = editAssetStyles(editor, editor.authoredDocument, ['caption'], style => {
      const value = style.value as Typography
      value.includeColor = true
      value.color = green
      value.fontSize = 18
    })
    expect(committed).toBe(true)

    const d = editor.state.doc
    expect(d.nodes[c2.id].fontSize).toBe(18)
    expect(d.nodes[c2.id].fills.map(f => f.color)).toEqual([green])
    expect(d.nodes[c2.id].bindings).toEqual({ width: 'w' })

    expect(d.nodes[c3.id].fontSize).toBe(18)
    expect(d.nodes[c3.id].fills.map(f => f.color)).toEqual([green])
    expect(d.nodes[c3.id].textRuns?.[0]?.color).toBe(green)
    expect(d.nodes[c3.id].textRuns?.[0]?.fontSize).toBe(18)
    expect(d.nodes[c3.id].bindings).toEqual({ width: 'w', 'textStyle.lineHeight': 'lh2', 'textStyle.paragraphSpacing': 'ls4', 'textStyle.paragraphIndent': 'ls4' })
  })

  test('updateSketchTextStyle clears style-owned bindings (including 2nd fill) on source node itself while preserving unrelated width', () => {
    const { doc, source } = textUpdateDoc(true)
    source.fills = [paint(green), paint(red)]
    source.bindings = { width: 'w', fontSize: 'size28', 'fills.1.color': 'red' }
    const editor = makeEditor(doc, 'sketch')
    editor.select([source.id])
    expect(updateSketchTextStyle(editor)).toBe(true)

    const updatedSource = editor.state.doc.nodes[source.id]
    expect(updatedSource.fills.map(f => f.color)).toEqual([green])
    expect(updatedSource.bindings).toEqual({ width: 'w' })
    expect(isSketchTextStyleOverridden(editor.state.doc, updatedSource)).toBe(false)
  })
})
