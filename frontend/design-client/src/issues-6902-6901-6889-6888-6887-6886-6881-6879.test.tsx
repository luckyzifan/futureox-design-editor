// Comprehensive regression tests for P1 issues:
// #6902, #6901, #6889, #6888, #6887, #6886, #6881, #6879
import { readFile } from 'node:fs/promises'
import { act, useSyncExternalStore } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, test } from 'vitest'
import { pose, sampleTrackPose, type AnimationClip, type AnimationTrack } from './animation'
import { MAX_SKETCH_RADIUS } from './canvas-material-handles'
import { insertInstance } from './components'
import { emptySystem } from './design-system'
import { editablePointNetwork } from './editable-network'
import { Editor } from './engine'
import {
  applyFigmaVectorOperation,
  figmaVectorOperationTarget,
  splitVectorSelection,
} from './figma-vector-menu'
import { allParents, contoursToNetwork, multiply, worldMatrix } from './geometry'
import { interfacePreference } from './interface-preference'
import { initializePicking } from './kernel/picking'
import {
  blank,
  node as createNode,
  paint,
  stroke,
  uid,
  validateDocument,
  type DesignDocument,
  type DesignNode,
} from './model'
import { editMultiEditText } from './multi-edit'
import { operationStatusText } from './operation-status-messages'
import { PendingEditContext } from './pending-edit-context'
import { RepeatPanel } from './RepeatPanel'
import { bakeRepeatsInDocument, defaultRepeat } from './repeat-transforms'
import { changeSketchContainerType, convertPageGroupsToFrames } from './sketch-container-commands'
import { populateSketchDataOverride } from './sketch-data'
import { sketchConvertToOutlines } from './sketch-flatten-bitmap'
import { setSketchNodeBinding } from './sketch-node-bindings'
import { removeSketchScissorsSegment } from './sketch-path-commands'
import { installDom, installTestGlobals } from './test-dom'
import { applyEraserEdits, planVectorEraser } from './vector-eraser'
import {
  applySketchAnchorMode,
  deleteSelectedVectorVertices,
  nudgeSelectedVectorVertices,
} from './vector-multi-edit'
import {
  editablePointCorner,
  setEditablePointCorners,
  toggleEditablePointMaxCorners,
} from './vector-point-corners'

const editors: Editor[] = []
function trackEditor(doc: DesignDocument): Editor {
  const editor = new Editor(validateDocument(doc))
  editors.push(editor)
  return editor
}

beforeAll(async () => {
  await initializePicking({
    wasm: new Uint8Array(
      await readFile(new URL('../public/kernel/design_kernel_bg.wasm', import.meta.url)),
    ),
    font: new Uint8Array(
      await readFile(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)),
    ),
  })
})

afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})

function attachTokenSystem(
  doc: DesignDocument,
  numbers: Record<string, number>,
  colors: Record<string, string> = {},
) {
  const sys = (doc.designSystem = emptySystem())
  sys.collections.c = { name: 'Tokens', modes: ['m'], defaultMode: 'm' }
  sys.activeModes.c = 'm'
  for (const [id, value] of Object.entries(numbers)) {
    sys.variables[id] = { name: id, kind: 'number', collection: 'c', values: { m: value } }
  }
  for (const [id, value] of Object.entries(colors)) {
    sys.variables[id] = { name: id, kind: 'color', collection: 'c', values: { m: value } }
  }
}

describe('#6902: Vector eraser compactNetworkBounds unbinds changed width/height variables', () => {
  test('erasing one side of a variable-bound vector unbinds width and keeps carved bounds after variable resolution', () => {
    const doc = blank('EraserBound')
    doc.schemaVersion = 42
    attachTokenSystem(doc, { vw: 100, vh: 60 }, { fill: '#2563eb' })
    const vec = createNode('vector', 0, 0, 100, 60)
    vec.fills = [paint('#2563eb')]
    vec.network = contoursToNetwork([[
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 60 },
      { x: 0, y: 60 },
    ]])
    vec.bindings = { width: 'vw', height: 'vh', 'fills.0.color': 'fill' }
    doc.nodes[vec.id] = vec
    doc.pages[0].children = [vec.id]

    const editor = trackEditor(doc)
    // Sweep vertically along x = 15 with radius 20 to carve off the left 35px.
    const plan = planVectorEraser(
      editor.state.doc,
      editor.state.page,
      [{ x: 15, y: -10 }, { x: 15, y: 70 }],
      20,
    )
    expect(plan.edits).toHaveLength(1)
    expect(plan.edits[0].kind).toBe('update')

    const res = editor.change('矢量橡皮擦', draft => applyEraserEdits(draft, plan.edits))
    expect(res.status).toBe('committed')

    const after = editor.state.doc.nodes[vec.id]
    expect(after.width).toBeCloseTo(65, 0)
    expect(after.transform[4]).toBeCloseTo(35, 0)
    expect(after.bindings?.width).toBeUndefined()
    expect(after.bindings?.['fills.0.color']).toBe('fill')

    editor.undo()
    expect(editor.state.doc.nodes[vec.id].width).toBe(100)
    expect(editor.state.doc.nodes[vec.id].bindings?.width).toBe('vw')
  })

  test('erasing a corner that changes both width and height deletes empty bindings object cleanly', () => {
    const doc = blank('EraserBothAxes')
    doc.schemaVersion = 42
    attachTokenSystem(doc, { vw: 100, vh: 60 })
    const vec = createNode('vector', 0, 0, 100, 60)
    vec.fills = [paint('#10b981')]
    vec.network = contoursToNetwork([[
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 60 },
      { x: 0, y: 60 },
    ]])
    vec.bindings = { width: 'vw', height: 'vh' }
    doc.nodes[vec.id] = vec
    doc.pages[0].children = [vec.id]

    const editor = trackEditor(doc)
    // Sweep along left edge AND top edge so both width and height shrink.
    const plan = planVectorEraser(
      editor.state.doc,
      editor.state.page,
      [{ x: 10, y: 70 }, { x: 10, y: 10 }, { x: 110, y: 10 }],
      15,
    )
    expect(plan.edits).toHaveLength(1)
    const res = editor.change('矢量橡皮擦', draft => applyEraserEdits(draft, plan.edits))
    expect(res.status).toBe('committed')

    const after = editor.state.doc.nodes[vec.id]
    expect(after.width).toBeLessThan(90)
    expect(after.height).toBeLessThan(50)
    expect(after.bindings).toBeUndefined()
  })
})

describe('#6901: pointNetworkPatch cleans primitive fields/bindings and per-point corners unbind radii.*', () => {
  test('nudge, delete anchor, and Sketch anchor mode succeed on rectangle with strokeWeights & strokeSide', () => {
    const makeStrokeWeightsRect = () => {
      const doc = blank('StrokeWeightsEdit')
      doc.schemaVersion = 38
      attachTokenSystem(doc, { sw: 2 }, { fill: '#3b82f6' })
      const rect = createNode('rectangle', 20, 20, 100, 80)
      rect.fills = [paint('#3b82f6')]
      rect.strokes = [{ ...stroke('#111827', 2), strokeSide: 'top' }]
      rect.strokeWeights = [2, 0, 0, 0]
      rect.cornerStyle = 'angled'
      rect.radii = [8, 8, 8, 8]
      rect.bindings = { 'strokeWeights.0': 'sw', 'fills.0.color': 'fill' }
      doc.nodes[rect.id] = rect
      doc.pages[0].children = [rect.id]
      return { doc, rectId: rect.id }
    }

    // 1. Nudge vertex
    {
      interfacePreference.set({ uiMode: 'figma' })
      const { doc, rectId } = makeStrokeWeightsRect()
      const editor = trackEditor(doc)
      const v0 = editablePointNetwork(editor.state.doc.nodes[rectId], false).vertices[0].id
      editor.select([rectId])
      editor.set({ tool: 'vector', editingVertex: v0, editingVertices: [v0] })
      nudgeSelectedVectorVertices(editor, 10, 0, false)
      const out = editor.state.doc.nodes[rectId]
      expect(out.kind).toBe('vector')
      expect(out.strokeWeights).toBeUndefined()
      expect(out.strokes[0].strokeSide).toBeUndefined()
      expect(out.cornerStyle).toBeUndefined()
      expect(out.radii).toEqual([0, 0, 0, 0])
      expect(out.bindings).toEqual({ 'fills.0.color': 'fill' })
    }

    // 2. Delete anchor
    {
      interfacePreference.set({ uiMode: 'figma' })
      const { doc, rectId } = makeStrokeWeightsRect()
      const editor = trackEditor(doc)
      const v0 = editablePointNetwork(editor.state.doc.nodes[rectId], false).vertices[0].id
      editor.select([rectId])
      editor.set({ tool: 'vector', editingVertex: v0, editingVertices: [v0] })
      deleteSelectedVectorVertices(editor, 'figma', () => {})
      const out = editor.state.doc.nodes[rectId]
      expect(out.kind).toBe('vector')
      expect(out.strokeWeights).toBeUndefined()
      expect(out.bindings).toEqual({ 'fills.0.color': 'fill' })
    }

    // 3. Sketch anchor mode
    {
      interfacePreference.set({ uiMode: 'sketch' })
      const { doc, rectId } = makeStrokeWeightsRect()
      const editor = trackEditor(doc)
      const v0 = editablePointNetwork(editor.state.doc.nodes[rectId], true).vertices[0].id
      editor.select([rectId])
      editor.set({ tool: 'vector', editingVertex: v0, editingVertices: [v0] })
      applySketchAnchorMode(editor, [v0], 'mirrored', rectId, false)
      const out = editor.state.doc.nodes[rectId]
      expect(out.kind).toBe('vector')
      expect(out.strokeWeights).toBeUndefined()
      expect(out.bindings).toEqual({ 'fills.0.color': 'fill' })
    }
  })

  test('polygon with cornerRadius variable binding commits cleanly on anchor nudge and Sketch anchor mode', () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('BoundPoly')
    doc.schemaVersion = 42
    attachTokenSystem(doc, { rad: 10 }, { fill: '#f59e0b' })
    const poly = createNode('polygon', 40, 40, 100, 100)
    poly.points = 6
    poly.cornerRadius = 10
    poly.fills = [paint('#f59e0b')]
    poly.bindings = { cornerRadius: 'rad', 'fills.0.color': 'fill' }
    doc.nodes[poly.id] = poly
    doc.pages[0].children = [poly.id]

    const editor = trackEditor(doc)
    const v0 = editablePointNetwork(editor.state.doc.nodes[poly.id], true).vertices[0].id
    editor.select([poly.id])
    editor.set({ tool: 'vector', editingVertex: v0, editingVertices: [v0] })

    nudgeSelectedVectorVertices(editor, 8, 4, true)
    const afterNudge = editor.state.doc.nodes[poly.id]
    expect(afterNudge.kind).toBe('vector')
    expect(afterNudge.cornerRadius).toBeUndefined()
    expect(afterNudge.bindings).toEqual({ 'fills.0.color': 'fill' })

    editor.undo()
    const v0Again = editablePointNetwork(editor.state.doc.nodes[poly.id], true).vertices[0].id
    editor.set({ tool: 'vector', editingVertex: v0Again, editingVertices: [v0Again] })
    applySketchAnchorMode(editor, [v0Again], 'mirrored', poly.id, false)
    const afterMode = editor.state.doc.nodes[poly.id]
    expect(afterMode.kind).toBe('vector')
    expect(afterMode.cornerRadius).toBeUndefined()
    expect(afterMode.bindings).toEqual({ 'fills.0.color': 'fill' })
  })

  test('setEditablePointCorners and toggleEditablePointMaxCorners unbind radii.* on edited rectangle corners', () => {
    const doc = blank('BoundRectPointCorners')
    doc.schemaVersion = 42
    attachTokenSystem(doc, { rad0: 12, rad1: 12 })
    const rect = createNode('rectangle', 0, 0, 100, 80)
    rect.radii = [12, 12, 12, 12]
    rect.bindings = { 'radii.0': 'rad0', 'radii.1': 'rad1' }
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    const editor = trackEditor(doc)
    // Sharp anchor coordinates for corner 0 and corner 1.
    const anchorNet = {
      vertices: [
        { id: 'c0', x: 0, y: 0 },
        { id: 'c1', x: 100, y: 0 },
        { id: 'c2', x: 100, y: 80 },
        { id: 'c3', x: 0, y: 80 },
      ],
      edges: [
        { id: 'e0', from: 'c0', to: 'c1' },
        { id: 'e1', from: 'c1', to: 'c2' },
        { id: 'e2', from: 'c2', to: 'c3' },
        { id: 'e3', from: 'c3', to: 'c0' },
      ],
      fillRule: 'evenodd' as const,
    }
    const corner0 = editablePointCorner(editor.state.doc.nodes[rect.id], anchorNet, 'c0')!
    expect(corner0).toBeDefined()
    editor.update([rect.id], target => setEditablePointCorners(target, [corner0], 24), '修改矢量圆角')
    expect(editor.state.doc.nodes[rect.id].radii).toEqual([24, 12, 12, 12])
    expect(editor.state.doc.nodes[rect.id].bindings).toEqual({ 'radii.1': 'rad1' })

    const corner1 = editablePointCorner(editor.state.doc.nodes[rect.id], anchorNet, 'c1')!
    editor.update([rect.id], target => toggleEditablePointMaxCorners(target, [corner1]), '最大圆角')
    expect(editor.state.doc.nodes[rect.id].radii[1]).toBe(MAX_SKETCH_RADIUS)
    expect(editor.state.doc.nodes[rect.id].bindings).toBeUndefined()
  })
})

describe('#6889: RepeatPanel disables instanceOrigin controls and bakeSelectionRepeats guards instance internals with localized notice', () => {
  function setupRepeatInstance() {
    const doc = blank('RepeatInstance')
    doc.schemaVersion = 15
    const dot = createNode('rectangle', 10, 10, 20, 20)
    dot.name = 'RepeatDot'
    dot.repeat = { ...defaultRepeat(dot), count: 3, translation: { x: 28, y: 0 } }
    const master = createNode('frame', 0, 0, 120, 60)
    master.name = 'CardMaster'
    master.component = { variants: {}, properties: {} }
    master.children = [dot.id]
    doc.nodes[dot.id] = dot
    doc.nodes[master.id] = master
    doc.pages[0].children = [master.id]
    const instId = insertInstance(doc, master.id, doc.pages[0].id, { x: 200, y: 0 })
    const editor = trackEditor(doc)
    const genChild = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === instId && n.repeat !== undefined,
    )!
    return { editor, masterId: master.id, instId, genChild }
  }

  test('RepeatPanel disables all controls and shows English guidance on instanceOrigin child', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const dom = installDom([
      'window',
      'document',
      'navigator',
      'HTMLElement',
      'HTMLInputElement',
      'Node',
      'Event',
      'KeyboardEvent',
    ])
    installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
    const { createRoot } = await import('react-dom/client')
    const mount = document.createElement('div')
    document.body.append(mount)
    const root: Root = createRoot(mount)

    try {
      const { editor, genChild } = setupRepeatInstance()
      function Host() {
        useSyncExternalStore(editor.subscribe, editor.snapshot)
        return (
          <PendingEditContext.Provider value={editor}>
            <RepeatPanel editor={editor} node={editor.state.doc.nodes[genChild.id]} />
          </PendingEditContext.Provider>
        )
      }
      await act(async () => root.render(<Host />))

      const bakeButton = mount.querySelector<HTMLButtonElement>('[data-testid="bake-repeat-button"]')!
      expect(bakeButton).not.toBeNull()
      expect(bakeButton.disabled).toBe(true)
      const allButtons = [...mount.querySelectorAll('button')]
      expect(allButtons.every(btn => btn.disabled)).toBe(true)
      const allInputs = [...mount.querySelectorAll('input')]
      expect(allInputs.length).toBeGreaterThan(0)
      expect(allInputs.every(inp => inp.disabled)).toBe(true)
      const hint = mount.querySelector('[data-testid="repeat-instance-hint"]')
      expect(hint?.textContent).toMatch(/Detach the instance/i)
      expect(hint?.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    } finally {
      await act(async () => root.unmount())
      dom.window.close()
    }
  })

  test('bakeRepeatsInDocument and bakeSelectionRepeats reject instanceOrigin child and instance root without throwing or showing Chinese in EN UI', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const { editor, instId, genChild } = setupRepeatInstance()
    const before = editor.authoredDocument

    expect(bakeRepeatsInDocument(structuredClone(before), [genChild.id])).toEqual([])
    expect(bakeRepeatsInDocument(structuredClone(before), [instId])).toEqual([])

    expect(() => editor.bakeSelectionRepeats([genChild.id])).not.toThrow()
    expect(editor.authoredDocument).toBe(before)
    const enMsgChild = operationStatusText(editor.state.message, editor.state.messagePresentation, 'en')
    expect(enMsgChild).toMatch(/Detach the instance/i)
    expect(enMsgChild).not.toMatch(/[\u4e00-\u9fff]/)

    expect(() => editor.bakeSelectionRepeats([instId])).not.toThrow()
    expect(editor.authoredDocument).toBe(before)
    const enMsgInst = operationStatusText(editor.state.message, editor.state.messagePresentation, 'en')
    expect(enMsgInst).toMatch(/Detach the instance/i)
    expect(enMsgInst).not.toMatch(/[\u4e00-\u9fff]/)
  })
})

describe('#6888: Sketch Group -> Frame/Graphic and convertPageGroupsToFrames unbind width/height variables', () => {
  function setupBoundGroup(childHeight = 80) {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('BoundGroup')
    doc.schemaVersion = 42
    attachTokenSystem(doc, { grpW: 60, grpH: 80, op: 0.9 })
    const child = createNode('rectangle', 0, 0, 200, childHeight)
    child.name = 'WideChild'
    child.fills = [paint('#f97316')]
    const grp = createNode('group', 40, 30, 60, 80)
    grp.name = 'BoundGroup'
    grp.fills = []
    grp.bindings = { width: 'grpW', height: 'grpH', opacity: 'op' }
    grp.children = [child.id]
    doc.nodes[child.id] = child
    doc.nodes[grp.id] = grp
    doc.pages[0].children = [grp.id]
    return { editor: trackEditor(doc), grpId: grp.id, childId: child.id }
  }

  test('changeSketchContainerType to frame and graphic keeps materialized 200px bounds without snapping back to 60px', () => {
    const { editor, grpId, childId } = setupBoundGroup(80)
    editor.select([grpId])
    changeSketchContainerType(editor, 'frame')

    const asFrame = editor.state.doc.nodes[grpId]
    expect(asFrame.kind).toBe('frame')
    expect(asFrame.clip).toBe(true)
    expect(asFrame.width).toBe(200)
    expect(asFrame.height).toBe(80)
    expect(asFrame.bindings?.width).toBeUndefined()
    expect(asFrame.bindings?.height).toBe('grpH')
    expect(asFrame.bindings?.opacity).toBe('op')
    expect(editor.state.doc.nodes[childId].width).toBe(200)

    editor.undo()
    expect(editor.state.doc.nodes[grpId].kind).toBe('group')
    expect(editor.state.doc.nodes[grpId].width).toBe(60)
    expect(editor.state.doc.nodes[grpId].bindings?.width).toBe('grpW')

    editor.select([grpId])
    changeSketchContainerType(editor, 'graphic')
    const asGraphic = editor.state.doc.nodes[grpId]
    expect(asGraphic.kind).toBe('frame')
    expect(asGraphic.graphic).toBe(true)
    expect(asGraphic.width).toBe(200)
    expect(asGraphic.height).toBe(80)
    expect(asGraphic.bindings?.width).toBeUndefined()
  })

  test('convertPageGroupsToFrames unbinds both width and height when both expand', () => {
    const { editor, grpId } = setupBoundGroup(140)
    expect(convertPageGroupsToFrames(editor)).toBe(true)
    const after = editor.state.doc.nodes[grpId]
    expect(after.kind).toBe('frame')
    expect(after.width).toBe(200)
    expect(after.height).toBe(140)
    expect(after.bindings).toEqual({ opacity: 'op' })
  })
})

describe('#6887: editMultiEditText clears textRuns.* bindings and instance binding overrides', () => {
  test('edits component set variants when one variant has textRuns.0.color variable binding', () => {
    const doc = blank('MultiEditVariantsRuns')
    doc.schemaVersion = 42
    attachTokenSystem(doc, {}, { vRed: '#ef4444', vFill: '#111827' })

    const label1 = createNode('text', 10, 10, 80, 24)
    label1.name = 'BtnLabel'
    label1.text = 'Submit'
    label1.textRuns = [{ start: 0, end: 6, color: '#ef4444' }]
    label1.bindings = { 'textRuns.0.color': 'vRed', 'fills.0.color': 'vFill' }

    const label2 = createNode('text', 10, 10, 80, 24)
    label2.name = 'BtnLabel'
    label2.text = 'Submit'

    const v1 = createNode('frame', 0, 0, 100, 44)
    v1.component = { variants: { State: 'Default' }, properties: {} }
    v1.children = [label1.id]

    const v2 = createNode('frame', 120, 0, 100, 44)
    v2.component = { variants: { State: 'Hover' }, properties: {} }
    v2.children = [label2.id]

    const set = createNode('section', 0, 0, 240, 60)
    set.componentSet = true
    set.children = [v1.id, v2.id]

    for (const n of [label1, label2, v1, v2, set]) doc.nodes[n.id] = n
    doc.pages[0].children = [set.id]

    const editor = trackEditor(doc)
    const outcome = editMultiEditText(editor, [label1.id, label2.id], 'Updated')
    expect(outcome.applied).toBe(true)
    expect(editor.state.doc.nodes[label1.id].text).toBe('Updated')
    expect(editor.state.doc.nodes[label2.id].text).toBe('Updated')
    expect(editor.state.doc.nodes[label1.id].textRuns).toBeUndefined()
    expect(editor.state.doc.nodes[label1.id].bindings).toEqual({ 'fills.0.color': 'vFill' })

    editor.undo()
    expect(editor.state.doc.nodes[label1.id].text).toBe('Submit')
    expect(editor.state.doc.nodes[label1.id].bindings?.['textRuns.0.color']).toBe('vRed')
  })

  test('edits materialized instance children with inherited/overridden textRuns.0.color bindings', () => {
    const doc = blank('MultiEditInstanceRuns')
    doc.schemaVersion = 42
    attachTokenSystem(doc, {}, { vRed: '#ef4444', vBlue: '#2563eb' })

    const masterLabel = createNode('text', 10, 10, 80, 24)
    masterLabel.name = 'Title'
    masterLabel.text = 'Submit'
    masterLabel.textRuns = [{ start: 0, end: 6, color: '#ef4444' }]
    masterLabel.bindings = { 'textRuns.0.color': 'vRed' }

    const master = createNode('frame', 0, 0, 100, 44)
    master.component = { variants: {}, properties: {} }
    master.children = [masterLabel.id]
    doc.nodes[masterLabel.id] = masterLabel
    doc.nodes[master.id] = master
    doc.pages[0].children = [master.id]

    const inst1 = insertInstance(doc, master.id, doc.pages[0].id, { x: 150, y: 0 })
    const inst2 = insertInstance(doc, master.id, doc.pages[0].id, { x: 300, y: 0 })
    const editor = trackEditor(doc)
    const child1 = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === inst1 && n.kind === 'text',
    )!
    const child2 = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === inst2 && n.kind === 'text',
    )!

    const outcome = editMultiEditText(editor, [child1.id, child2.id], 'Updated')
    expect(outcome.applied).toBe(true)
    expect(editor.state.doc.nodes[child1.id].text).toBe('Updated')
    expect(editor.state.doc.nodes[child2.id].text).toBe('Updated')
    expect(editor.state.doc.nodes[child1.id].textRuns).toBeUndefined()
    expect(editor.state.doc.nodes[child1.id].bindings?.['textRuns.0.color']).toBeUndefined()
  })
})

describe('#6879: populateSketchDataOverride and editMultiEditText respect sketchSourceDisabledFields', () => {
  function setupSymbolWithDisabledOverrides() {
    const doc = blank('DisabledOverrides')
    const title = createNode('text', 10, 10, 100, 24)
    title.name = 'Title'
    title.text = 'Original'

    const avatar = createNode('rectangle', 10, 40, 40, 40)
    avatar.name = 'Avatar'
    avatar.fills = [{ ...paint('#ffffff', 'image'), image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', fit: 'cover', visible: true }]

    const master = createNode('frame', 0, 0, 140, 100)
    master.component = { variants: {}, properties: {} }
    master.children = [title.id, avatar.id]
    doc.nodes[title.id] = title
    doc.nodes[avatar.id] = avatar
    doc.nodes[master.id] = master
    doc.pages[0].children = [master.id]

    setSketchNodeBinding(doc, master, 'sketchOverrideProperties', JSON.stringify([
      { _class: 'overrideProperty', overrideName: `${title.id}_stringValue`, canOverride: false },
      { _class: 'overrideProperty', overrideName: `${avatar.id}_image`, canOverride: false },
    ]))

    const instId = insertInstance(doc, master.id, doc.pages[0].id, { x: 200, y: 0 })
    const plain = createNode('text', 400, 10, 100, 24)
    plain.text = 'Editable'
    doc.nodes[plain.id] = plain
    doc.pages[0].children.push(plain.id)

    const editor = trackEditor(doc)
    const instTitle = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === instId && n.kind === 'text',
    )!
    const instAvatar = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === instId && n.kind === 'rectangle',
    )!
    return { editor, instId, instTitle, instAvatar, plain }
  }

  for (const mode of ['figma', 'sketch'] as const) {
    test(`populateSketchDataOverride blocks disabled text & image overrides in ${mode} mode`, () => {
      interfacePreference.set({ uiMode: mode, locale: 'en' })
      const { editor, instId, instTitle, instAvatar } = setupSymbolWithDisabledOverrides()
      const avatarBefore = editor.state.doc.nodes[instAvatar.id].fills

      expect(() => populateSketchDataOverride(editor, instTitle.id, {
        datasetId: 'builtin-names',
        order: 'sequential',
        locale: 'en',
      })).toThrow(/disabled/i)
      expect(editor.state.doc.nodes[instTitle.id].text).toBe('Original')
      expect(editor.state.doc.nodes[instId].instance?.overrides).toEqual({})

      expect(() => populateSketchDataOverride(editor, instAvatar.id, {
        datasetId: 'builtin-avatars',
        order: 'sequential',
        locale: 'en',
      })).toThrow(/disabled/i)
      expect(editor.state.doc.nodes[instAvatar.id].fills).toEqual(avatarBefore)
    })
  }

  test('editMultiEditText skips disabled stringValue instance child while still editing unlocked peers', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const { editor, instId, instTitle, plain } = setupSymbolWithDisabledOverrides()

    const single = editMultiEditText(editor, [instTitle.id], 'InjectedByMultiEdit')
    expect(single.applied).toBe(false)
    expect(editor.state.doc.nodes[instTitle.id].text).toBe('Original')
    expect(editor.state.doc.nodes[instId].instance?.overrides).toEqual({})

    const mixed = editMultiEditText(editor, [instTitle.id, plain.id], 'PeerUpdated')
    expect(mixed.applied).toBe(true)
    expect(editor.state.doc.nodes[instTitle.id].text).toBe('Original')
    expect(editor.state.doc.nodes[instId].instance?.overrides).toEqual({})
    expect(editor.state.doc.nodes[plain.id].text).toBe('PeerUpdated')
  })
})

describe('#6886: Animation tracks rebase local coordinates across all 5 restructuring commands and reparent', () => {
  function sampledWorldXY(doc: DesignDocument, nodeId: string, timeMs: number): [number, number] {
    const track = doc.animations![0].tracks.find(t => t.nodeId === nodeId)!
    const pose = sampleTrackPose(track, timeMs)
    const parents = allParents(doc)
    const parentId = parents.get(nodeId)
    const parentWorld = parentId && doc.nodes[parentId] ? worldMatrix(doc, parentId, parents) : ([1, 0, 0, 1, 0, 0] as const)
    const world = multiply([...parentWorld], pose.transform)
    return [world[4], world[5]]
  }

  function buildAnimatedDoc(x = 200, y = 150, endX = 360, endY = 250, withMotionPath = true) {
    const doc = blank('AnimRebase')
    const box = createNode('rectangle', x, y, 80, 60)
    box.name = 'AnimBox'
    box.fills = [paint('#3b82f6')]
    doc.nodes[box.id] = box
    doc.pages[0].children = [box.id]

    const pose0 = pose(box)
    const pose1 = pose({ ...box, transform: [1, 0, 0, 1, endX, endY] })
    const track: AnimationTrack = {
      nodeId: box.id,
      rotationTurns: 0,
      keyframes: [
        { timeMs: 0, value: pose0, easing: { kind: 'linear' } },
        { timeMs: 1000, value: pose1, easing: { kind: 'linear' } },
      ],
      authoredKeyframes: [
        { timeMs: 0, value: pose(box), easing: { kind: 'linear' } },
        { timeMs: 1000, value: pose({ ...box, transform: [1, 0, 0, 1, endX, endY] }), easing: { kind: 'linear' } },
      ],
      properties: {
        position: [
          { timeMs: 0, value: { x, y }, easing: { kind: 'linear' } },
          { timeMs: 1000, value: { x: endX, y: endY }, easing: { kind: 'linear' } },
        ],
      },
      ...(withMotionPath ? {
        motionPath: {
          points: [
            { x, y, outX: x + 40, outY: y },
            { x: endX, y: endY, inX: endX - 40, inY: endY },
          ],
        },
      } : {}),
    }
    const clip: AnimationClip = {
      id: 'clip-1',
      name: 'Move',
      pageId: doc.pages[0].id,
      durationMs: 1000,
      delayMs: 0,
      repeat: 'once',
      tracks: [track],
    }
    doc.animations = [clip]
    return { doc, boxId: box.id }
  }

  test('group, frame-selection, auto-layout, and reparent preserve exact world animation trajectory', () => {
    // 1. Group (⌘G)
    {
      const { doc, boxId } = buildAnimatedDoc(200, 150, 360, 250, true)
      const editor = trackEditor(doc)
      const midBefore = sampledWorldXY(editor.state.doc, boxId, 500)
      editor.select([boxId])
      editor.group()
      expect(sampledWorldXY(editor.state.doc, boxId, 0)).toEqual([200, 150])
      expect(sampledWorldXY(editor.state.doc, boxId, 1000)).toEqual([360, 250])
      const midAfter = sampledWorldXY(editor.state.doc, boxId, 500)
      expect(midAfter[0]).toBeCloseTo(midBefore[0], 4)
      expect(midAfter[1]).toBeCloseTo(midBefore[1], 4)
      const track = editor.state.doc.animations![0].tracks[0]
      expect(track.keyframes[0].value.transform.slice(4)).toEqual([0, 0])
      expect(track.keyframes[1].value.transform.slice(4)).toEqual([160, 100])
      editor.undo()
      expect(sampledWorldXY(editor.state.doc, boxId, 0)).toEqual([200, 150])
      expect(editor.state.doc.animations![0].tracks[0].keyframes[0].value.transform.slice(4)).toEqual([200, 150])
    }

    // 2. Frame selection (⌥⌘G)
    {
      const { doc, boxId } = buildAnimatedDoc(200, 150, 360, 250, false)
      const editor = trackEditor(doc)
      editor.select([boxId])
      editor.group(false, undefined, 'frame')
      expect(sampledWorldXY(editor.state.doc, boxId, 0)).toEqual([200, 150])
      expect(sampledWorldXY(editor.state.doc, boxId, 1000)).toEqual([360, 250])
    }

    // 3. Auto layout (⇧A - inferred wrapper AND explicit horizontal wrapper)
    for (const mode of [undefined, 'horizontal'] as const) {
      const { doc, boxId } = buildAnimatedDoc(200, 150, 360, 250, false)
      const editor = trackEditor(doc)
      editor.select([boxId])
      editor.autoLayout(mode)
      expect(sampledWorldXY(editor.state.doc, boxId, 0)).toEqual([200, 150])
      expect(sampledWorldXY(editor.state.doc, boxId, 1000)).toEqual([360, 250])
    }

    // 4. Reparent into a moved container
    {
      const { doc, boxId } = buildAnimatedDoc(200, 150, 360, 250, false)
      const frame = createNode('frame', 120, 80, 400, 400)
      doc.nodes[frame.id] = frame
      doc.pages[0].children.push(frame.id)
      const editor = trackEditor(doc)
      editor.reparentMany([boxId], frame.id)
      expect(sampledWorldXY(editor.state.doc, boxId, 0)).toEqual([200, 150])
      expect(sampledWorldXY(editor.state.doc, boxId, 1000)).toEqual([360, 250])
    }
  })

  test('ungroup rebases child animation tracks back to parent coordinates without jumping to origin', () => {
    const doc = blank('AnimUngroup')
    const box = createNode('rectangle', 10, 20, 80, 60)
    const grp = createNode('group', 200, 150, 100, 100)
    grp.fills = []
    grp.children = [box.id]
    doc.nodes[box.id] = box
    doc.nodes[grp.id] = grp
    doc.pages[0].children = [grp.id]

    const pose0 = pose(box)
    const pose1 = pose({ ...box, transform: [1, 0, 0, 1, 50, 20] })
    doc.animations = [{
      id: 'clip-u',
      name: 'Slide',
      pageId: doc.pages[0].id,
      durationMs: 1000,
      delayMs: 0,
      repeat: 'once',
      tracks: [{
        nodeId: box.id,
        rotationTurns: 0,
        keyframes: [
          { timeMs: 0, value: pose0, easing: { kind: 'linear' } },
          { timeMs: 1000, value: pose1, easing: { kind: 'linear' } },
        ],
      }],
    }]

    const editor = trackEditor(doc)
    expect(sampledWorldXY(editor.state.doc, box.id, 0)).toEqual([210, 170])
    expect(sampledWorldXY(editor.state.doc, box.id, 1000)).toEqual([250, 170])

    editor.select([grp.id])
    editor.ungroup()
    expect(sampledWorldXY(editor.state.doc, box.id, 0)).toEqual([210, 170])
    expect(sampledWorldXY(editor.state.doc, box.id, 1000)).toEqual([250, 170])
  })

  test('bakeSelectionRepeats rebases animated source track into the baked group without double-offset', () => {
    const { doc, boxId } = buildAnimatedDoc(200, 300, 320, 380, false)
    doc.schemaVersion = 15
    const box = doc.nodes[boxId]
    box.repeat = { ...defaultRepeat(box), count: 3, translation: { x: 100, y: 0 } }
    const editor = trackEditor(doc)
    editor.select([boxId])
    editor.bakeSelectionRepeats([boxId])

    expect(sampledWorldXY(editor.state.doc, boxId, 0)).toEqual([200, 300])
    expect(sampledWorldXY(editor.state.doc, boxId, 1000)).toEqual([320, 380])
    expect(editor.state.doc.animations![0].tracks[0].keyframes[0].value.transform.slice(4)).toEqual([0, 0])
  })
})

describe('#6881: Primitive->vector cleanup, Split Vector mask group, and Sketch container conversion cleanup', () => {
  function makeIndividualStrokeRect(mode: 'figma' | 'sketch') {
    interfacePreference.set({ uiMode: mode, locale: 'en' })
    const doc = blank('StrokeWeightsPrimitive')
    doc.schemaVersion = 42
    attachTokenSystem(doc, { sw: 2, rad: 8 }, { fill: '#2563eb' })
    const rect = createNode('rectangle', 20, 20, 100, 60)
    rect.fills = [paint('#2563eb')]
    rect.strokes = [{ ...stroke('#111827', 0), strokeSide: 'top', visible: false }]
    rect.strokeWeights = [2, 0, 0, 0]
    rect.radii = [8, 8, 8, 8]
    rect.cornerStyle = 'angled'
    rect.bindings = { 'strokeWeights.0': 'sw', 'radii.0': 'rad', 'fills.0.color': 'fill' }
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = trackEditor(doc)
    editor.select([rect.id])
    return { editor, rectId: rect.id }
  }

  test('⌥⌘O Outline, Sketch Scissors, Sketch Offset Path, and Figma Offset/Simplify clean strokeWeights, cornerStyle, and bindings', async () => {
    // 1. Sketch Convert to Outlines (⌥⌘O)
    {
      const { editor, rectId } = makeIndividualStrokeRect('sketch')
      await sketchConvertToOutlines(editor)
      const out = editor.state.doc.nodes[rectId]
      expect(out.kind).toBe('vector')
      expect(out.strokeWeights).toBeUndefined()
      expect(out.strokes[0].strokeSide).toBeUndefined()
      expect(out.cornerStyle).toBeUndefined()
      expect(out.radii).toEqual([0, 0, 0, 0])
      expect(out.bindings).toEqual({ 'fills.0.color': 'fill' })
    }

    // 2. Sketch Scissors
    {
      const { editor, rectId } = makeIndividualStrokeRect('sketch')
      const cur = editor.state.doc.nodes[rectId]
      const edge = editablePointNetwork(cur, true).edges[0]
      expect(removeSketchScissorsSegment(editor, cur, edge.id, 'Path')).toBe(true)
      const out = editor.state.doc.nodes[rectId]
      expect(out.kind).toBe('vector')
      expect(out.strokeWeights).toBeUndefined()
      expect(out.strokes[0].strokeSide).toBeUndefined()
      expect(out.cornerStyle).toBeUndefined()
      expect(out.bindings).toEqual({ 'fills.0.color': 'fill' })
    }

    // 3. Sketch bakePathOffset
    {
      const { editor, rectId } = makeIndividualStrokeRect('sketch')
      expect(editor.bakePathOffset(rectId, 10, false)).toBe(true)
      const out = editor.state.doc.nodes[rectId]
      expect(out.kind).toBe('vector')
      expect(out.strokeWeights).toBeUndefined()
      expect(out.strokes[0].strokeSide).toBeUndefined()
      expect(out.cornerStyle).toBeUndefined()
      expect(out.bindings).toEqual({ 'fills.0.color': 'fill' })
    }

    // 4. Figma Offset Path
    {
      const { editor, rectId } = makeIndividualStrokeRect('figma')
      const target = figmaVectorOperationTarget(editor, 'offset')!
      expect(target).not.toBeNull()
      expect(target.offsetJoins).toBe(true)
      expect(applyFigmaVectorOperation(editor, target, 10, 'miter')?.status).toBe('committed')
      const out = editor.state.doc.nodes[rectId]
      expect(out.kind).toBe('vector')
      expect(out.strokeWeights).toBeUndefined()
      expect(out.strokes[0].strokeSide).toBeUndefined()
      expect(out.cornerStyle).toBeUndefined()
      expect(out.bindings).toEqual({ 'fills.0.color': 'fill' })
    }
  })

  test('Split Vector wraps a masked multi-subpath vector in one mask group without cloning duplicate mask:true', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('SplitMaskVector')
    doc.schemaVersion = 42
    const maskVec = createNode('vector', 40, 40, 140, 40)
    maskVec.mask = true
    maskVec.maskType = 'alpha'
    maskVec.fills = [paint('#000000')]
    maskVec.network = contoursToNetwork([
      [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 40 }, { x: 0, y: 40 }],
      [{ x: 100, y: 0 }, { x: 140, y: 0 }, { x: 140, y: 40 }, { x: 100, y: 40 }],
    ])
    const photo = createNode('rectangle', 30, 30, 160, 60)
    photo.fills = [paint('#3b82f6')]
    const container = createNode('frame', 0, 0, 240, 140)
    container.children = [maskVec.id, photo.id]
    for (const n of [maskVec, photo, container]) doc.nodes[n.id] = n
    doc.pages[0].children = [container.id]

    const editor = trackEditor(doc)
    editor.select([maskVec.id])
    expect(splitVectorSelection(editor)).toBe(true)
    expect(editor.state.selection).toHaveLength(2)

    const splitNodes = editor.state.selection.map(id => editor.state.doc.nodes[id])
    expect(splitNodes.every(n => n.mask === false && n.maskType === undefined)).toBe(true)

    const allMasked = Object.values(editor.state.doc.nodes).filter(n => n.mask)
    expect(allMasked).toHaveLength(1)
    expect(allMasked[0].kind).toBe('group')
    expect(allMasked[0].maskType).toBe('alpha')
    expect(allMasked[0].children).toEqual(editor.state.selection)
    expect(editor.state.doc.nodes[container.id].children).toEqual([allMasked[0].id, photo.id])

    editor.undo()
    expect(editor.state.doc.nodes[maskVec.id].mask).toBe(true)
    expect(editor.state.doc.nodes[container.id].children).toEqual([maskVec.id, photo.id])
  })

  test('Sketch changeSketchContainerType strips codeLayer, radii/cornerStyle (Group), and strokeWeights/devStatus/guides (Section)', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })

    // 1. Frame with Schema 44 codeLayer -> Group and Section both commit cleanly with codeLayer stripped.
    {
      const doc = blank('CodeLayerConvert')
      doc.schemaVersion = 44
      const child = createNode('rectangle', 10, 10, 40, 40)
      const frame = createNode('frame', 0, 0, 120, 100)
      frame.codeLayer = { language: 'javascript', source: 'export function render() {}', entry: 'render' }
      frame.children = [child.id]
      doc.nodes[child.id] = child
      doc.nodes[frame.id] = frame
      doc.pages[0].children = [frame.id]

      const editor = trackEditor(doc)
      editor.select([frame.id])
      changeSketchContainerType(editor, 'group')
      expect(editor.state.doc.nodes[frame.id].kind).toBe('group')
      expect(editor.state.doc.nodes[frame.id].codeLayer).toBeUndefined()

      editor.undo()
      expect(editor.state.doc.nodes[frame.id].codeLayer).toBeDefined()
      editor.select([frame.id])
      changeSketchContainerType(editor, 'section')
      expect(editor.state.doc.nodes[frame.id].kind).toBe('section')
      expect(editor.state.doc.nodes[frame.id].codeLayer).toBeUndefined()
    }

    // 2. Frame with radii/cornerStyle/bindings['radii.0'] -> Group cleans all frame corner fields.
    {
      const doc = blank('FrameCornersToGroup')
      doc.schemaVersion = 38
      attachTokenSystem(doc, { rad: 8, op: 0.8 })
      const child = createNode('rectangle', 10, 10, 40, 40)
      const frame = createNode('frame', 0, 0, 120, 100)
      frame.radii = [8, 8, 8, 8]
      frame.cornerStyle = 'angled'
      frame.autoCorners = true
      frame.bindings = { 'radii.0': 'rad', opacity: 'op' }
      frame.children = [child.id]
      doc.nodes[child.id] = child
      doc.nodes[frame.id] = frame
      doc.pages[0].children = [frame.id]

      const editor = trackEditor(doc)
      editor.select([frame.id])
      changeSketchContainerType(editor, 'group')
      const out = editor.state.doc.nodes[frame.id]
      expect(out.kind).toBe('group')
      expect(out.radii).toEqual([0, 0, 0, 0])
      expect(out.cornerStyle).toBeUndefined()
      expect(out.autoCorners).toBeUndefined()
      expect(out.bindings).toEqual({ opacity: 'op' })
    }

    // 3. Frame with strokeWeights/devStatus/guides -> Section cleans all unsupported fields.
    {
      const doc = blank('FrameToSection')
      doc.schemaVersion = 38
      attachTokenSystem(doc, { sw: 2, op: 0.85 })
      const child = createNode('rectangle', 10, 10, 40, 40)
      const frame = createNode('frame', 0, 0, 120, 100)
      frame.strokes = [{ ...stroke('#0f172a', 2), strokeSide: 'top' }]
      frame.strokeWeights = [2, 0, 0, 0]
      frame.devStatus = 'ready'
      frame.guides = [{ id: uid(), axis: 'x', position: 20 }]
      frame.bindings = { 'strokeWeights.0': 'sw', opacity: 'op' }
      frame.children = [child.id]
      doc.nodes[child.id] = child
      doc.nodes[frame.id] = frame
      doc.pages[0].children = [frame.id]

      const editor = trackEditor(doc)
      editor.select([frame.id])
      changeSketchContainerType(editor, 'section')
      const out = editor.state.doc.nodes[frame.id]
      expect(out.kind).toBe('section')
      expect(out.strokeWeights).toBeUndefined()
      expect(out.strokes[0].strokeSide).toBeUndefined()
      expect(out.devStatus).toBeUndefined()
      expect(out.guides).toBeUndefined()
      expect(out.bindings).toEqual({ opacity: 'op' })
    }
  })
})
