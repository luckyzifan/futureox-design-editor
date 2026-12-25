import { afterEach, describe, expect, test } from 'vitest'
import { recordKeyframe, createClip, type AnimationClip } from './animation'
import { prepareBooleanCreate } from './commands/boolean-command'
import { flattenEditableNetworks } from './commands/flatten-command'
import { rebasePaintGeometry } from './commands/paint-bake'
import { insertInstance, stampKeys } from './components'
import { emptySystem } from './design-system'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { geometry_json, VectorEngine } from './generated/design-kernel/design_kernel'
import { allParents, worldMatrix } from './geometry'
import { interfacePreference } from './interface-preference'
import { decodeDocumentBinary, encodeDocumentBinary } from './kernel/binfmt'
import { kernelLayout } from './kernel/picking'
import {
  blank,
  defaultLayout,
  defaultSizing,
  defaultTextStyle,
  node,
  paint,
  stroke,
  validateDocument,
  type DesignDocument,
  type DesignNode,
} from './model'
import { encodePngDataUri } from './png-rgba'
import { resourceLimits } from './resource-budget'
import { applySketchLayerStyle, captureLayerStyle, resetSketchLayerStyle } from './sketch-layer-style'
import { swapSelectionPaints } from './sketch-paint-commands'
import { editSketchTypography } from './sketch-typography'
import { smartReorder, smartSelection, smartSelectionForLayer, smartSpacing } from './smart-selection'
import {
  bindingAccepts,
  bindingKindsForProperty,
  bindingScopeNames,
  collectionReferences,
  deleteVariable,
  forceDeleteVariable,
  forceDeleteVariableMode,
  modeReferences,
  renameVariableMode,
  variableReferences,
  variableVisibleForBinding,
} from './variable-editing'

const editors: Editor[] = []
const initialPreference = interfacePreference.getSnapshot()

afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.set(initialPreference)
})

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  Object.assign(editor, {
    runGeometry: async (payload: unknown) => JSON.parse(geometry_json(JSON.stringify(payload))),
  })
  return editor
}

function attach(doc: DesignDocument, nodes: DesignNode[], roots = nodes.map(item => item.id)) {
  doc.nodes = Object.fromEntries(nodes.map(item => [item.id, item]))
  doc.pages[0].children = roots
  return doc
}

describe('#6965 Flatten preserves layout sizing, absolute/grid spans, constraints, prototypes, connectors, and animations', () => {
  test('flattening an absolute-positioned badge in auto-layout keeps absolute sizing and constraints out of flow', async () => {
    const doc = blank('flatten-abs-badge')
    const row = node('frame', 0, 0, 300, 120)
    row.name = 'ALRow'
    row.layout = { ...defaultLayout(), mode: 'horizontal', gap: 16, padding: [12, 12, 12, 12] }
    const sideCard = node('rectangle', 0, 0, 200, 80)
    sideCard.name = 'SideCard'
    const absBadge = node('ellipse', 250, 10, 36, 36)
    absBadge.name = 'AbsBadge'
    absBadge.fills = [paint('#dc2626')]
    absBadge.sizing = { ...defaultSizing(), absolute: true }
    absBadge.constraints = { horizontal: 'end', vertical: 'start' }
    row.children = [sideCard.id, absBadge.id]
    attach(doc, [row, sideCard, absBadge], [row.id])

    const editor = makeEditor(doc)
    const beforeBytes = encodeDocumentBinary(editor.authoredDocument)
    const badgeWorldBefore = worldMatrix(editor.state.doc, absBadge.id)
    const sideCardBefore = editor.state.doc.nodes[sideCard.id].transform

    editor.select([absBadge.id])
    await editor.flattenSelection('front')

    const [flatId] = editor.state.selection
    expect(flatId).toBeTruthy()
    expect(editor.state.doc.nodes[absBadge.id]).toBeUndefined()
    const flat = editor.state.doc.nodes[flatId]
    expect(flat.kind).toBe('vector')
    expect(flat.sizing?.absolute).toBe(true)
    expect(flat.constraints).toMatchObject({ horizontal: 'end', vertical: 'start' })
    expect(worldMatrix(editor.state.doc, flatId)[4]).toBeCloseTo(badgeWorldBefore[4], 1)
    expect(worldMatrix(editor.state.doc, flatId)[5]).toBeCloseTo(badgeWorldBefore[5], 1)
    // SideCard was not pushed or displaced by AbsBadge entering flex flow.
    expect(editor.state.doc.nodes[sideCard.id].transform).toEqual(sideCardBefore)
    expect(validateDocument(editor.authoredDocument)).toBe(editor.authoredDocument)
    expect(decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument))).toEqual(editor.authoredDocument)

    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)
  })

  test('flattening a fill-container child migrates sizing, prototype interactions, animation tracks, and connector endpoints', async () => {
    const doc = blank('flatten-fill-proto-anim-conn')
    doc.schemaVersion = 38
    const row = node('frame', 0, 0, 320, 100)
    row.name = 'ALRow'
    row.layout = { ...defaultLayout(), mode: 'horizontal', gap: 12, padding: [10, 10, 10, 10] }
    const fillBar = node('rectangle', 0, 0, 120, 40)
    fillBar.name = 'FillBar'
    fillBar.fills = [paint('#2563eb')]
    fillBar.sizing = { ...defaultSizing(), width: 'fill', height: 'fixed' }
    row.children = [fillBar.id]

    const destScreen = node('frame', 400, 0, 320, 200)
    destScreen.name = 'DestScreen'
    const callerBtn = node('rectangle', 420, 20, 80, 30)
    callerBtn.name = 'CallerBtn'
    destScreen.children = [callerBtn.id]

    const link = node('vector', 0, 0, 100, 10)
    link.name = 'LinkToBar'
    link.fills = []
    link.strokes = [stroke('#111827', 2)]
    link.connector = {
      from: { point: { x: 310, y: 30 }, nodeId: fillBar.id, anchor: { x: 1, y: 0.5 } },
      to: { point: { x: 400, y: 30 }, nodeId: destScreen.id, anchor: { x: 0, y: 0.5 } },
      style: 'straight',
    }
    attach(doc, [row, fillBar, destScreen, callerBtn, link], [row.id, destScreen.id, link.id])

    doc.prototype = {
      startNode: row.id,
      interactions: {
        [fillBar.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: destScreen.id }] }],
        [callerBtn.id]: [{ trigger: 'click', actions: [{ kind: 'scroll-to', target: fillBar.id }] }],
      },
    }
    const clip: AnimationClip = createClip(doc, doc.pages[0].id, [fillBar.id])
    clip.name = 'BarPulse'
    doc.animations = [clip]
    fillBar.opacity = 0.3
    recordKeyframe(doc, clip, [fillBar.id], 1000, { kind: 'linear' })
    fillBar.opacity = 1

    const editor = makeEditor(doc)
    const beforeBytes = encodeDocumentBinary(editor.authoredDocument)
    editor.select([fillBar.id])
    await editor.flattenSelection('front')

    const [flatId] = editor.state.selection
    const out = editor.state.doc
    const flat = out.nodes[flatId]
    expect(flat.kind).toBe('vector')
    expect(flat.sizing?.width).toBe('fill')
    expect(flat.width).toBeCloseTo(300, 1)
    expect(out.prototype?.interactions[flatId]).toEqual([
      { trigger: 'click', actions: [{ kind: 'navigate', target: destScreen.id }] },
    ])
    expect(out.prototype?.interactions[fillBar.id]).toBeUndefined()
    expect(out.prototype?.interactions[callerBtn.id]?.[0].actions[0].target).toBe(flatId)
    expect(out.nodes[link.id].connector?.from.nodeId).toBe(flatId)
    expect(out.nodes[link.id].connector?.from.anchor).toEqual({ x: 1, y: 0.5 })
    expect(out.animations).toHaveLength(1)
    expect(out.animations?.[0].tracks).toHaveLength(1)
    expect(out.animations?.[0].tracks[0].nodeId).toBe(flatId)
    expect(out.animations?.[0].tracks[0].keyframes.every(k => k.value.kind === 'vector')).toBe(true)
    expect(validateDocument(editor.authoredDocument)).toBe(editor.authoredDocument)

    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)
    editor.redo()
    expect(editor.state.doc.nodes[link.id].connector?.from.nodeId).toBe(flatId)
    expect(editor.state.doc.animations?.[0].tracks[0].nodeId).toBe(flatId)
  })

  test('flattening a CSS Grid spanning cell keeps columnSpan/rowSpan and fill sizing', async () => {
    const doc = blank('flatten-grid-span')
    doc.schemaVersion = 38
    const board = node('frame', 0, 0, 320, 220)
    board.name = 'GridBoard'
    board.layout = {
      ...defaultLayout(),
      mode: 'grid',
      gap: 10,
      lineGap: 10,
      padding: [10, 10, 10, 10],
      columns: 3,
      gridColumns: [{ mode: 'flex', value: 1 }, { mode: 'flex', value: 1 }, { mode: 'flex', value: 1 }],
      gridRows: [{ mode: 'flex', value: 1 }, { mode: 'flex', value: 1 }],
    }
    const spanCell = node('rectangle', 0, 0, 100, 100)
    spanCell.name = 'SpanCell'
    spanCell.fills = [paint('#16a34a')]
    spanCell.sizing = { ...defaultSizing(), width: 'fill', height: 'fill', columnSpan: 2, rowSpan: 2, columnStart: 1, rowStart: 1 }
    const smallCell = node('rectangle', 0, 0, 80, 80)
    smallCell.name = 'SmallCell'
    smallCell.fills = [paint('#9ca3af')]
    smallCell.sizing = { ...defaultSizing(), width: 'fill', height: 'fill' }
    board.children = [spanCell.id, smallCell.id]
    attach(doc, [board, spanCell, smallCell], [board.id])

    const editor = makeEditor(doc)
    const widthBefore = editor.state.doc.nodes[spanCell.id].width
    const heightBefore = editor.state.doc.nodes[spanCell.id].height

    editor.select([spanCell.id])
    await editor.flattenSelection('front')

    const [flatId] = editor.state.selection
    const flat = editor.state.doc.nodes[flatId]
    expect(flat.kind).toBe('vector')
    expect(flat.sizing).toMatchObject({
      width: 'fill',
      height: 'fill',
      columnSpan: 2,
      rowSpan: 2,
      columnStart: 1,
      rowStart: 1,
    })
    expect(flat.width).toBeCloseTo(widthBefore, 1)
    expect(flat.height).toBeCloseTo(heightBefore, 1)
    expect(kernelLayout(editor.state.doc).nodes[flatId].width).toBeCloseTo(widthBefore, 1)
    expect(validateDocument(editor.authoredDocument)).toBe(editor.authoredDocument)
  })

  test('flattening hug-sized text downgrades hug to fixed and flattening a single boolean preserves sizing and prototype', async () => {
    const doc = blank('flatten-hug-text-and-boolean')
    doc.schemaVersion = 38
    const row = node('frame', 0, 0, 300, 100)
    row.layout = { ...defaultLayout(), mode: 'horizontal', gap: 8 }
    const text = node('text', 0, 0, 80, 24)
    text.text = 'Badge'
    text.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
    const a = node('rectangle', 0, 0, 40, 40)
    const b = node('rectangle', 20, 0, 40, 40)
    a.fills = [paint('#ef4444')]
    b.fills = [paint('#3b82f6')]
    row.children = [text.id, a.id, b.id]
    const dest = node('frame', 400, 0, 200, 200)
    attach(doc, [row, text, a, b, dest], [row.id, dest.id])

    const editor = makeEditor(doc)
    editor.select([text.id])
    await editor.flattenSelection('front')
    const flatText = editor.state.doc.nodes[editor.state.selection[0]]
    expect(flatText.kind).toBe('vector')
    expect(flatText.sizing?.width).toBe('fixed')
    expect(flatText.sizing?.height).toBe('fixed')

    editor.select([a.id, b.id])
    editor.group(false, 'union')
    const boolId = editor.state.selection[0]
    editor.change('add-bool-meta', draft => {
      draft.nodes[boolId].sizing = { ...defaultSizing(), width: 'fill', height: 'fixed' }
      draft.prototype = {
        interactions: {
          [boolId]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: dest.id }] }],
        },
      }
    })
    editor.select([boolId])
    await editor.flattenSelection('front')
    const flatBoolId = editor.state.selection[0]
    expect(editor.state.doc.nodes[flatBoolId].sizing?.width).toBe('fill')
    expect(editor.state.doc.prototype?.interactions[flatBoolId]).toEqual([
      { trigger: 'click', actions: [{ kind: 'navigate', target: dest.id }] },
    ])
    expect(validateDocument(editor.authoredDocument)).toBe(editor.authoredDocument)
  })
})

describe('#6962 editSketchTypography clears mutually exclusive OpenType features', () => {
  test('toggling tnum/pnum, lnum/onum, and sups/subs clears opposite tags in same exclusiveGroup', () => {
    const doc = blank('opentype-exclusive')
    const txt = node('text', 0, 0, 200, 40)
    txt.text = 'H2O 0123456789'
    txt.textStyle = { ...defaultTextStyle(), features: ['pnum', 'subs', 'onum', 'ss01'] }
    attach(doc, [txt])

    editSketchTypography(txt, doc, 'text-feature-tnum', 'all')
    expect(txt.textStyle.features).toEqual(['subs', 'onum', 'ss01', 'tnum'])

    editSketchTypography(txt, doc, 'text-feature-sups', 'all')
    expect(txt.textStyle.features).toEqual(['onum', 'ss01', 'tnum', 'sups'])

    editSketchTypography(txt, doc, 'text-feature-lnum', 'all')
    expect(txt.textStyle.features).toEqual(['ss01', 'tnum', 'sups', 'lnum'])

    // Switching back clears the newly active tags cleanly.
    editSketchTypography(txt, doc, 'text-feature-pnum', 'all')
    expect(txt.textStyle.features).toEqual(['ss01', 'sups', 'lnum', 'pnum'])
    editSketchTypography(txt, doc, 'text-feature-subs', 'all')
    expect(txt.textStyle.features).toEqual(['ss01', 'lnum', 'pnum', 'subs'])
    editSketchTypography(txt, doc, 'text-feature-onum', 'all')
    expect(txt.textStyle.features).toEqual(['ss01', 'pnum', 'subs', 'onum'])

    // Turning off an already enabled tag removes it without injecting the opposite.
    editSketchTypography(txt, doc, 'text-feature-pnum', 'all')
    expect(txt.textStyle.features).toEqual(['ss01', 'subs', 'onum'])

    // Ranged edit clears the conflicting tag in the selected run.
    editSketchTypography(txt, doc, 'text-feature-sups', [0, 3])
    const run = txt.textRuns?.find(r => r.start === 0 && r.end === 3)
    expect(run?.features).toContain('sups')
    expect(run?.features).not.toContain('subs')

    // Replacing an exclusive peer at the 16-feature cap does not overflow.
    txt.textRuns = undefined
    txt.textStyle.features = [
      'ss01', 'ss02', 'ss03', 'ss04', 'ss05', 'ss06', 'ss07', 'ss08',
      'ss09', 'ss10', 'ss11', 'ss12', 'ss13', 'ss14', 'ss15', 'pnum',
    ]
    editSketchTypography(txt, doc, 'text-feature-tnum', 'all')
    expect(txt.textStyle.features).toHaveLength(16)
    expect(txt.textStyle.features).toContain('tnum')
    expect(txt.textStyle.features).not.toContain('pnum')
    expect(validateDocument(doc)).toBe(doc)
  })
})

describe('#6961 smartSelectionForLayer on N×N grids and 2D grid multi-select smartReorder', () => {
  function makeGrid(cols: number, rows: number, gapX = 20, gapY = 20) {
    const doc = blank('grid')
    const cells: DesignNode[] = []
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        cells.push(node('rectangle', c * (40 + gapX), r * (40 + gapY), 40, 40))
      }
    }
    attach(doc, cells)
    return { doc, pageId: doc.pages[0].id, ids: cells.map(c => c.id) }
  }

  test('smartSelectionForLayer returns full 2D grid model on 3×3 and 4×4 square grids', () => {
    const g3 = makeGrid(3, 3, 20, 20)
    for (const index of [0, 1, 4, 8]) {
      const model = smartSelectionForLayer(g3.doc, g3.pageId, g3.ids[index])
      expect(model).not.toBeNull()
      expect(model?.ids).toHaveLength(9)
      expect(model?.x).toHaveLength(3)
      expect(model?.y).toHaveLength(3)
      expect(model?.gapX).toBe(20)
      expect(model?.gapY).toBe(20)
    }
    const centerModel = smartSelectionForLayer(g3.doc, g3.pageId, g3.ids[4])!
    const patches = smartSpacing(g3.doc, centerModel, 'x', 30)
    expect(patches[g3.ids[1]].transform[4]).toBe(70)
    expect(patches[g3.ids[2]].transform[4]).toBe(140)

    const g4 = makeGrid(4, 4, 15, 25)
    const model4 = smartSelectionForLayer(g4.doc, g4.pageId, g4.ids[5])
    expect(model4).not.toBeNull()
    expect(model4?.ids).toHaveLength(16)
    expect(model4?.x).toHaveLength(4)
    expect(model4?.y).toHaveLength(4)
    expect(model4?.gapX).toBe(15)
    expect(model4?.gapY).toBe(25)
  })

  test('smartSelectionForLayer still rejects same-axis ambiguous middle cell and returns 3×2 row', () => {
    const g32 = makeGrid(3, 2, 20, 20)
    const rowModel = smartSelectionForLayer(g32.doc, g32.pageId, g32.ids[1])
    expect(rowModel?.ids).toHaveLength(3)
    expect(rowModel?.y).toHaveLength(1)

    // 5-cell row with left gap 10 and right gap 20: middle cell is ambiguous on x-axis.
    const doc = blank('ambiguous-x')
    const xs = [0, 30, 60, 100, 140]
    const cells = xs.map(x => node('rectangle', x, 0, 20, 20))
    attach(doc, cells)
    expect(smartSelectionForLayer(doc, doc.pages[0].id, cells[2].id)).toBeNull()
  })

  test('2D grid smartReorder moves all marked items in multi-selection instead of only marked[0]', () => {
    const g = makeGrid(3, 3, 20, 20)
    const gridModel = smartSelection(g.doc, g.pageId, g.ids)!
    expect(gridModel.x).toHaveLength(3)
    expect(gridModel.y).toHaveLength(3)

    // Forward multi-select reorder: move [0, 1] after target 5 -> [2, 3, 4, 5, 0, 1, 6, 7, 8]
    const forward = smartReorder(g.doc, gridModel, [g.ids[0], g.ids[1]], g.ids[5], false)
    const expectedForward = [g.ids[2], g.ids[3], g.ids[4], g.ids[5], g.ids[0], g.ids[1], g.ids[6], g.ids[7], g.ids[8]]
    expectedForward.forEach((id, slot) => {
      const col = slot % 3
      const row = Math.floor(slot / 3)
      expect(forward[id].transform[4]).toBeCloseTo(col * 60, 5)
      expect(forward[id].transform[5]).toBeCloseTo(row * 60, 5)
    })

    // Backward multi-select reorder: move [5, 6] before target 1 -> [0, 5, 6, 1, 2, 3, 4, 7, 8]
    const backward = smartReorder(g.doc, gridModel, [g.ids[5], g.ids[6]], g.ids[1], false)
    const expectedBackward = [g.ids[0], g.ids[5], g.ids[6], g.ids[1], g.ids[2], g.ids[3], g.ids[4], g.ids[7], g.ids[8]]
    expectedBackward.forEach((id, slot) => {
      const col = slot % 3
      const row = Math.floor(slot / 3)
      expect(backward[id].transform[4]).toBeCloseTo(col * 60, 5)
      expect(backward[id].transform[5]).toBeCloseTo(row * 60, 5)
    })
  })
})

describe('#6960 Sketch Shift+X preserves shared layer style link, cleans strokeWeights & gradient opacity bindings, and keeps non-color textRuns bindings', () => {
  test('Sketch Shift+X keeps styleRefs.fills, sets sketchLayerStyleOverridden, and allows restore', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('sketch-swap-style')
    doc.schemaVersion = 38
    doc.designSystem = emptySystem()
    const rect = node('rectangle', 0, 0, 100, 80)
    rect.name = 'StyledCard'
    rect.fills = [paint('#2563eb')]
    rect.strokes = [stroke('#dc2626', 3)]
    const style = captureLayerStyle(rect, 'Card / Primary')
    doc.designSystem.styles.cardPrimary = style
    applySketchLayerStyle(rect, 'cardPrimary', style, doc)
    attach(doc, [rect])

    const editor = makeEditor(doc)
    editor.select([rect.id])
    swapSelectionPaints(editor, 'rejected')

    const after = editor.state.doc.nodes[rect.id]
    expect(after.fills[0].color).toBe('#dc2626')
    expect(after.strokes[0].paint.color).toBe('#2563eb')
    expect(after.styleRefs?.fills).toBe('cardPrimary')
    expect(after.sketchLayerStyleOverridden).toBe(true)
    expect(validateDocument(editor.authoredDocument)).toBe(editor.authoredDocument)

    expect(resetSketchLayerStyle(editor)).toBe(true)
    const restored = editor.state.doc.nodes[rect.id]
    expect(restored.fills[0].color).toBe('#2563eb')
    expect(restored.strokes[0].paint.color).toBe('#dc2626')
    expect(restored.styleRefs?.fills).toBe('cardPrimary')
    expect(restored.sketchLayerStyleOverridden).toBeUndefined()
  })

  test('Figma Shift+X detaches paint styleRefs without leaving orphan sketchLayerStyleOverridden', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('figma-swap-style')
    doc.schemaVersion = 26
    doc.designSystem = emptySystem()
    doc.designSystem.styles.fillOnly = { name: 'Blue', kind: 'paint', value: [paint('#2563eb')] }
    const rect = node('rectangle', 0, 0, 80, 60)
    rect.fills = [paint('#2563eb')]
    rect.strokes = [stroke('#dc2626', 2)]
    rect.styleRefs = { fills: 'fillOnly' }
    attach(doc, [rect])

    const editor = makeEditor(doc)
    editor.select([rect.id])
    swapSelectionPaints(editor, 'rejected')
    const after = editor.state.doc.nodes[rect.id]
    expect(after.styleRefs).toBeUndefined()
    expect(after.sketchLayerStyleOverridden).toBeUndefined()
  })

  test('pure stroked layer clears strokeWeights & strokeWeights.* bindings; translucent gradient unbinds opacity; text keeps non-color textRuns bindings', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('swap-bindings')
    doc.schemaVersion = 38
    doc.designSystem = emptySystem()
    doc.designSystem.collections.c = { name: 'C', modes: ['M'], defaultMode: 'M' }
    doc.designSystem.activeModes.c = 'M'
    doc.designSystem.variables.vStrokeW = { name: 'SW', kind: 'number', collection: 'c', values: { M: 4 } }
    doc.designSystem.variables.vOp = { name: 'Op', kind: 'number', collection: 'c', values: { M: 0.5 } }
    doc.designSystem.variables.vStop = { name: 'Stop', kind: 'color', collection: 'c', values: { M: '#ff0000' } }
    doc.designSystem.variables.vRunColor = { name: 'RunColor', kind: 'color', collection: 'c', values: { M: '#111827' } }

    const strokeOnly = node('rectangle', 0, 0, 80, 60)
    strokeOnly.fills = []
    strokeOnly.strokes = [stroke('#111827', 4)]
    strokeOnly.strokeWeights = [4, 0, 0, 0]
    strokeOnly.bindings = { 'strokeWeights.0': 'vStrokeW' }

    const gradRect = node('rectangle', 100, 0, 80, 60)
    gradRect.fills = [{
      ...paint('#ff0000', 'linear'),
      opacity: 0.5,
      stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
    }]
    gradRect.strokes = []
    gradRect.bindings = { 'fills.0.opacity': 'vOp', 'fills.0.stops.0.color': 'vStop' }

    const txt = node('text', 200, 0, 100, 30)
    txt.text = 'Hello'
    txt.fills = [paint('#111827')]
    txt.strokes = [stroke('#dc2626', 1)]
    txt.textRuns = [{ start: 0, end: 5, color: '#111827' }]
    txt.bindings = { 'textRuns.0.color': 'vRunColor', fontSize: 'vStrokeW' }

    attach(doc, [strokeOnly, gradRect, txt])
    const editor = makeEditor(doc)
    editor.select([strokeOnly.id, gradRect.id, txt.id])
    swapSelectionPaints(editor, 'rejected')

    const sAfter = editor.state.doc.nodes[strokeOnly.id]
    expect(sAfter.strokes).toHaveLength(0)
    expect(sAfter.strokeWeights).toBeUndefined()
    expect(sAfter.bindings).toBeUndefined()

    const gAfter = editor.state.doc.nodes[gradRect.id]
    expect(gAfter.strokes).toHaveLength(1)
    expect(gAfter.strokes[0].paint.opacity).toBe(1)
    expect(gAfter.bindings?.['strokes.0.paint.opacity']).toBeUndefined()
    expect(gAfter.bindings?.['strokes.0.paint.stops.0.color']).toBe('vStop')

    const tAfter = editor.state.doc.nodes[txt.id]
    expect(tAfter.bindings?.['textRuns.0.color']).toBeUndefined()
    expect(tAfter.bindings?.fontSize).toBe('vStrokeW')
    expect(validateDocument(editor.authoredDocument)).toBe(editor.authoredDocument)
  })
})

describe('#6958 Figma stroke-only boolean stays hollow and flattenEditableNetworks skips hidden fills', () => {
  test('Figma boolean keeps hollow stroked shapes while Sketch promotes border-only closed shapes', () => {
    for (const mode of ['figma', 'sketch'] as const) {
      interfacePreference.set({ uiMode: mode, locale: 'zh-CN' })
      const doc = blank(`stroke-bool-${mode}`)
      const a = node('ellipse', 0, 0, 100, 100)
      const b = node('ellipse', 50, 0, 100, 100)
      a.fills = []
      b.fills = []
      a.strokes = [stroke('#111827', 6)]
      b.strokes = [stroke('#111827', 6)]
      attach(doc, [a, b])

      const plan = prepareBooleanCreate(doc, [a.id, b.id], { operation: 'union' }, { fresh: true }, 'existing-fill')
      if (mode === 'figma') {
        expect(plan.wrapper.fills).toEqual([])
        expect(plan.wrapper.strokes).toHaveLength(1)
        expect(plan.wrapper.strokes[0]).toMatchObject({ width: 6, paint: { color: '#111827' } })
      } else {
        expect(plan.wrapper.fills).toHaveLength(1)
        expect(plan.wrapper.fills[0].color).toBe('#111827')
        expect(plan.wrapper.strokes).toEqual([])
      }
    }
  })

  test('flattenEditableNetworks selects visible fill/stroke donors instead of hidden top fills', () => {
    const doc = blank('flatten-hidden-fill')
    const rBottom = node('rectangle', 0, 0, 80, 60)
    rBottom.fills = [paint('#2563eb')]
    rBottom.strokes = [stroke('#16a34a', 3)]
    const rTop = node('rectangle', 20, 10, 80, 60)
    rTop.fills = [{ ...paint('#dc2626'), visible: false }]
    rTop.strokes = [{ ...stroke('#f59e0b', 2), visible: false }]
    attach(doc, [rBottom, rTop])

    const parents = allParents(doc)
    const result = flattenEditableNetworks(doc, [rBottom.id, rTop.id], doc.pages[0].id, parents, rTop, rTop)
    expect('vector' in result).toBe(true)
    if ('vector' in result) {
      expect(result.vector.fills).toHaveLength(1)
      expect(result.vector.fills[0].visible).toBe(true)
      expect(result.vector.fills[0].color).toBe('#2563eb')
      expect(result.vector.strokes).toHaveLength(1)
      expect(result.vector.strokes[0].visible).toBe(true)
      expect(result.vector.strokes[0].paint.color).toBe('#16a34a')
    }
  })
})

describe('#6957 outline-command rebases gradient/image fills, preserves prototype/connectors, outlines stroked text, and rebases divide/image', () => {
  test('outlining a 20px outer gradient stroke rebases gradient transform so outer stroke edges stay clamped red/blue', async () => {
    const doc = blank('grad-stroke-outline')
    const rect = node('rectangle', 270, 60, 100, 100)
    rect.name = 'GradStrokeRect'
    rect.fills = []
    rect.strokes = [{
      ...stroke('#ff0000', 20),
      align: 'outside',
      paint: {
        ...paint('#ff0000', 'linear'),
        angle: 0,
        stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
      },
    }]
    attach(doc, [rect])

    const editor = makeEditor(doc)
    const before = editor.state.doc
    editor.select([rect.id])
    await editor.geometry('outline')

    const [outId] = editor.state.selection
    const out = editor.state.doc.nodes[outId]
    expect(out.kind).toBe('vector')
    expect(out.width).toBeCloseTo(140, 1)
    expect(out.height).toBeCloseTo(140, 1)
    expect(out.fills[0].transform).toBeDefined()
    expect(out.fills[0].transform![0]).toBeCloseTo(100 / 140, 2)
    expect(out.fills[0].transform![4]).toBeCloseTo(20 / 140, 2)
    expect(validateDocument(editor.authoredDocument)).toBe(editor.authoredDocument)

    // Verify rendered pixels at left outer stroke (x=255, y=110) and right outer stroke (x=385, y=110) match before & after.
    const engine = new VectorEngine()
    const render = (d: DesignDocument) => {
      engine.load_document(JSON.stringify(d))
      return engine.render_rgba(JSON.stringify({
        pageId: d.pages[0].id, width: 160, height: 160,
        view: { x: -240, y: -30, zoom: 1 }, transparent: true, rasterProfile: 'analytic',
      }))
    }
    try {
      const pxBefore = render(before)
      const pxAfter = render(editor.state.doc)
      const at = (buf: Uint8Array, x: number, y: number) => [...buf.slice((y * 160 + x) * 4, (y * 160 + x) * 4 + 4)]
      // Left outer edge (x=15 in viewport -> 255 world): pure red
      expect(at(pxAfter, 15, 80)).toEqual(at(pxBefore, 15, 80))
      expect(at(pxAfter, 15, 80)[0]).toBeGreaterThan(240)
      expect(at(pxAfter, 15, 80)[2]).toBeLessThan(15)
      // Right outer edge (x=145 in viewport -> 385 world): pure blue
      expect(at(pxAfter, 145, 80)).toEqual(at(pxBefore, 145, 80))
      expect(at(pxAfter, 145, 80)[2]).toBeGreaterThan(240)
      expect(at(pxAfter, 145, 80)[0]).toBeLessThan(15)
    } finally {
      engine.free()
    }
  })

  test('outlining a stroked node preserves prototype interactions and attached connector endpoints', async () => {
    const doc = blank('outline-proto-conn')
    doc.schemaVersion = 38
    const btn = node('rectangle', 40, 200, 140, 60)
    btn.name = 'ProtoStrokedBtn'
    btn.fills = [paint('#ffffff')]
    btn.strokes = [stroke('#111827', 4)]
    const dest = node('frame', 320, 100, 200, 200)
    dest.name = 'DestScreen'
    const conn = node('vector', 0, 0, 100, 10)
    conn.name = 'ConnLine'
    conn.fills = []
    conn.strokes = [stroke('#2563eb', 2)]
    conn.connector = {
      from: { point: { x: 180, y: 230 }, nodeId: btn.id, anchor: { x: 1, y: 0.5 } },
      to: { point: { x: 320, y: 200 }, nodeId: dest.id, anchor: { x: 0, y: 0.5 } },
      style: 'straight',
    }
    attach(doc, [btn, dest, conn])
    doc.prototype = {
      startNode: dest.id,
      interactions: {
        [btn.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: dest.id }] }],
        [dest.id]: [{ trigger: 'click', actions: [{ kind: 'scroll-to', target: btn.id }] }],
      },
    }

    const editor = makeEditor(doc)
    editor.select([btn.id])
    await editor.geometry('outline')

    const [rootId] = editor.state.selection
    expect(rootId).toBeTruthy()
    expect(rootId).not.toBe(btn.id)
    expect(editor.state.doc.prototype?.interactions[rootId]).toEqual([
      { trigger: 'click', actions: [{ kind: 'navigate', target: dest.id }] },
    ])
    expect(editor.state.doc.prototype?.interactions[btn.id]).toBeUndefined()
    expect(editor.state.doc.prototype?.interactions[dest.id]?.[0].actions[0].target).toBe(rootId)
    expect(editor.state.doc.nodes[conn.id].connector?.from.nodeId).toBe(rootId)
    expect(editor.state.doc.nodes[conn.id].connector?.from.anchor).toEqual({ x: 1, y: 0.5 })
    expect(validateDocument(editor.authoredDocument)).toBe(editor.authoredDocument)
  })

  test('outlining a stroked text layer converts both glyphs and strokes with zero strokes remaining', async () => {
    const doc = blank('outline-stroked-text')
    doc.schemaVersion = 38
    const heading = node('text', 20, 20, 180, 60)
    heading.name = 'StrokedHeading'
    heading.text = 'HI'
    heading.fontSize = 40
    heading.textStyle = defaultTextStyle()
    heading.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
    heading.fills = [paint('#111827')]
    heading.strokes = [stroke('#dc2626', 4)]
    const dest = node('frame', 300, 0, 200, 200)
    attach(doc, [heading, dest])
    doc.prototype = {
      interactions: {
        [heading.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: dest.id }] }],
      },
    }

    const editor = makeEditor(doc)
    const beforeBytes = encodeDocumentBinary(editor.authoredDocument)
    editor.select([heading.id])
    await dispatchEditorCommand(editor, 'outline-stroke')

    const [rootId] = editor.state.selection
    const root = editor.state.doc.nodes[rootId]
    expect(root.kind).toBe('group')
    expect(root.strokes).toEqual([])
    expect(root.sizing?.width).toBe('fixed')
    expect(root.sizing?.height).toBe('fixed')
    expect(root.children).toHaveLength(2)
    const children = root.children.map(id => editor.state.doc.nodes[id])
    expect(children.every(c => c.kind === 'vector' && c.strokes.length === 0)).toBe(true)
    expect(children[0].fills[0].color).toBe('#111827')
    expect(children[1].fills[0].color).toBe('#dc2626')
    expect(editor.state.doc.prototype?.interactions[rootId]).toEqual([
      { trigger: 'click', actions: [{ kind: 'navigate', target: dest.id }] },
    ])
    expect(validateDocument(editor.authoredDocument)).toBe(editor.authoredDocument)

    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)

    // Also test stroke-only text and multicolor stroked rich text via editor.geometry('outline').
    const strokeOnlyDoc = blank('outline-stroke-only-text')
    strokeOnlyDoc.schemaVersion = 38
    const hollowText = node('text', 10, 10, 120, 50)
    hollowText.text = 'AB'
    hollowText.fontSize = 36
    hollowText.textStyle = defaultTextStyle()
    hollowText.fills = []
    hollowText.strokes = [stroke('#2563eb', 3)]
    const richText = node('text', 10, 80, 180, 50)
    richText.text = 'Hi Ok'
    richText.fontSize = 36
    richText.textStyle = defaultTextStyle()
    richText.fills = [paint('#111827')]
    richText.textRuns = [{ start: 3, end: 5, color: '#16a34a' }]
    richText.strokes = [stroke('#dc2626', 2)]
    attach(strokeOnlyDoc, [hollowText, richText])
    const ed2 = makeEditor(strokeOnlyDoc)
    ed2.select([hollowText.id, richText.id])
    await ed2.geometry('outline')
    expect(ed2.state.selection).toHaveLength(2)
    const [hollowId, richId] = ed2.state.selection
    expect(ed2.state.doc.nodes[hollowId].kind).toBe('vector')
    expect(ed2.state.doc.nodes[hollowId].strokes).toEqual([])
    expect(ed2.state.doc.nodes[hollowId].fills[0].color).toBe('#2563eb')
    const richGroup = ed2.state.doc.nodes[richId]
    expect(richGroup.kind).toBe('group')
    expect(richGroup.strokes).toEqual([])
    const richChildren = richGroup.children.map(id => ed2.state.doc.nodes[id])
    expect(richChildren.every(c => c.kind === 'vector' && c.strokes.length === 0)).toBe(true)
    expect(richChildren.some(c => c.fills[0].color === '#dc2626')).toBe(true)
    expect(richChildren.some(c => c.fills[0].color === '#16a34a')).toBe(true)
    expect(validateDocument(ed2.authoredDocument)).toBe(ed2.authoredDocument)
  })

  test('rebasePaintGeometry rebases image fills and divide rebases gradient fills on divided regions', async () => {
    const png = encodePngDataUri(2, 2, new Uint8Array([
      255, 0, 0, 255, 0, 255, 0, 255,
      0, 0, 255, 255, 255, 255, 0, 255,
    ]))
    const imgWithTransform = {
      ...paint('#ffffff', 'image'),
      image: png,
      transform: [1, 0, 0, 1, 0.25, 0.25] as [number, number, number, number, number, number],
    }
    const rebased = rebasePaintGeometry(
      imgWithTransform,
      { width: 100, height: 100 },
      { width: 200, height: 200 },
      [1, 0, 0, 1, 0, 0],
    )
    expect(rebased.transform).toEqual([0.5, 0, 0, 0.5, 0.125, 0.125])

    const imgCover = { ...paint('#ffffff', 'image'), image: png, fit: 'cover' as const }
    const rebasedCover = rebasePaintGeometry(
      imgCover,
      { width: 100, height: 100 },
      { width: 50, height: 100 },
      [1, 0, 0, 1, 50, 0],
    )
    expect(rebasedCover.transform).toBeDefined()
    expect(rebasedCover.transform![0]).toBeCloseTo(2, 5)
    expect(rebasedCover.transform![4]).toBeCloseTo(-1, 5)

    // divide rebases gradient fill on cut subregions.
    const doc = blank('divide-rebase')
    const a = node('rectangle', 0, 0, 100, 100)
    a.fills = [{
      ...paint('#ff0000', 'linear'),
      angle: 0,
      stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
    }]
    const b = node('rectangle', 50, 0, 100, 100)
    b.fills = [paint('#00ff00')]
    attach(doc, [a, b])
    const editor = makeEditor(doc)
    editor.select([a.id, b.id])
    await editor.geometry('divide')
    expect(editor.state.selection.length).toBeGreaterThanOrEqual(2)
    const divided = editor.state.selection.map(id => editor.state.doc.nodes[id])
    expect(divided.some(n => n.fills[0]?.transform !== undefined)).toBe(true)
    expect(validateDocument(editor.authoredDocument)).toBe(editor.authoredDocument)
  })
})

describe('#6956 variable-editing extended collection rename, prototype endActions & instance overrides, and dynamic index bounds', () => {
  test('renameVariableMode remaps extended collection overrides cleanly through WASM Editor', () => {
    const doc = blank('ext-col-rename')
    doc.schemaVersion = 38
    doc.designSystem = emptySystem()
    doc.designSystem.collections.base = { name: 'Base', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    doc.designSystem.collections.ext = {
      name: 'Brand',
      modes: ['Light', 'Dark'],
      defaultMode: 'Light',
      extendsCollectionId: 'base',
      overrides: { vColor: { Dark: '#111827' } },
    }
    doc.designSystem.activeModes = { base: 'Light', ext: 'Dark' }
    doc.designSystem.variables.vColor = {
      name: 'Surface',
      collection: 'base',
      kind: 'color',
      values: { Light: '#ffffff', Dark: '#1f2937' },
    }
    const rect = node('rectangle', 0, 0, 100, 100)
    rect.fills = [paint('#ffffff')]
    rect.bindings = { 'fills.0.color': 'vColor' }
    attach(doc, [rect])

    const editor = makeEditor(doc)
    const before = editor.state.doc
    const res = editor.change('rename-ext-mode', draft => renameVariableMode(draft, 'ext', 'Dark', 'Night'))
    expect(res.status).toBe('committed')
    expect(editor.state.doc.designSystem!.collections.ext.modes).toEqual(['Light', 'Night'])
    expect(editor.state.doc.designSystem!.collections.ext.overrides?.vColor).toEqual({ Night: '#111827' })
    expect(editor.state.doc.designSystem!.activeModes.ext).toBe('Night')
    expect(editor.state.doc.nodes[rect.id].fills[0].color).toBe('#111827')
    expect(validateDocument(editor.authoredDocument)).toBe(editor.authoredDocument)

    editor.undo()
    expect(editor.state.doc).toEqual(before)
  })

  test('prototype endActions participate in variable/mode reference checks, rename, and force delete without WASM rejection', () => {
    const doc = blank('proto-end-actions')
    doc.schemaVersion = 38
    doc.designSystem = emptySystem()
    doc.designSystem.collections.base = { name: 'Base', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    doc.designSystem.activeModes.base = 'Light'
    doc.designSystem.variables.vEndVar = { name: 'EndVar', collection: 'base', kind: 'number', values: { Light: 1, Dark: 2 } }
    doc.designSystem.variables.vDur = { name: 'Dur', collection: 'base', kind: 'number', values: { Light: 200, Dark: 400 } }
    const btn = node('rectangle', 0, 0, 80, 40)
    const screen = node('frame', 200, 0, 200, 200)
    attach(doc, [btn, screen])
    doc.prototype = {
      interactions: {
        [btn.id]: [{
          trigger: 'while-pressing',
          actions: [{ kind: 'navigate', target: screen.id }],
          endActions: [{
            kind: 'set-variable',
            targetVariable: 'vEndVar',
            targetVariableModeId: 'Dark',
            value: 5,
            transitionDurationVar: 'vDur',
          }],
        }],
      },
    }

    expect(variableReferences(doc, 'vEndVar').length).toBeGreaterThan(0)
    expect(variableReferences(doc, 'vDur').length).toBeGreaterThan(0)
    expect(modeReferences(doc, 'base', 'Dark').length).toBeGreaterThan(0)
    expect(() => deleteVariable(doc, 'vEndVar')).toThrow(/引用/)

    const editor = makeEditor(doc)
    expect(editor.change('rename-mode', d => renameVariableMode(d, 'base', 'Dark', 'Midnight')).status).toBe('committed')
    expect(editor.state.doc.prototype!.interactions[btn.id][0].endActions?.[0].targetVariableModeId).toBe('Midnight')

    expect(editor.change('force-del-dur', d => forceDeleteVariable(d, 'vDur')).status).toBe('committed')
    expect(editor.state.doc.prototype!.interactions[btn.id][0].endActions?.[0].transitionDurationVar).toBeUndefined()

    expect(editor.change('force-del-mode', d => forceDeleteVariableMode(d, 'base', 'Midnight')).status).toBe('committed')
    expect(editor.state.doc.prototype!.interactions[btn.id][0].endActions?.[0].targetVariableModeId).toBe('Light')

    expect(editor.change('force-del-var', d => forceDeleteVariable(d, 'vEndVar')).status).toBe('committed')
    expect(editor.state.doc.prototype!.interactions[btn.id][0].endActions).toBeUndefined()
    expect(editor.state.doc.prototype!.interactions[btn.id][0].actions).toHaveLength(1)
    expect(validateDocument(editor.authoredDocument)).toBe(editor.authoredDocument)
  })

  test('component instance overrides[*].prototypeInteractions participate in reference checks, mode rename, and force delete', () => {
    const doc = blank('instance-proto-overrides')
    doc.schemaVersion = 38
    doc.designSystem = emptySystem()
    doc.designSystem.collections.base = { name: 'Base', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    doc.designSystem.activeModes.base = 'Light'
    doc.designSystem.variables.vInstVar = { name: 'InstVar', collection: 'base', kind: 'number', values: { Light: 1, Dark: 2 } }
    doc.designSystem.variables.vCondVar = { name: 'CondVar', collection: 'base', kind: 'boolean', values: { Light: true, Dark: false } }
    doc.designSystem.variables.vDur = { name: 'Dur', collection: 'base', kind: 'number', values: { Light: 150, Dark: 300 } }

    const master = node('frame', 0, 0, 100, 40)
    master.component = { properties: {}, variants: {} }
    attach(doc, [master])
    stampKeys(doc, master.id)
    const instId = insertInstance(doc, master.id, doc.pages[0].id, { x: 160, y: 0 })
    // Intentionally omit doc.prototype to ensure override cleanup works even without doc.prototype!
    doc.nodes[instId].instance!.overrides.$root = {
      prototypeInteractions: [
        {
          trigger: 'click',
          actions: [{
            kind: 'set-variable',
            targetVariable: 'vInstVar',
            targetVariableModeId: 'Dark',
            targetVariableSetId: 'base',
            value: 9,
            transitionDurationVar: 'vDur',
          }],
        },
        {
          trigger: 'click',
          condition: { variable: 'vCondVar', equals: true },
          actions: [{ kind: 'back' }],
        },
      ],
    }

    expect(variableReferences(doc, 'vInstVar').length).toBeGreaterThan(0)
    expect(variableReferences(doc, 'vCondVar').length).toBeGreaterThan(0)
    expect(variableReferences(doc, 'vDur').length).toBeGreaterThan(0)
    expect(modeReferences(doc, 'base', 'Dark').length).toBeGreaterThan(0)
    expect(collectionReferences(doc, 'base').some(line => line.includes('覆盖'))).toBe(true)
    expect(() => deleteVariable(doc, 'vInstVar')).toThrow(/引用/)

    const editor = makeEditor(doc)
    expect(editor.change('rename-mode', d => renameVariableMode(d, 'base', 'Dark', 'Night')).status).toBe('committed')
    const afterRename = editor.state.doc.nodes[instId].instance!.overrides.$root.prototypeInteractions as {
      actions: { targetVariableModeId?: string; transitionDurationVar?: string }[]
    }[]
    expect(afterRename[0].actions[0].targetVariableModeId).toBe('Night')

    expect(editor.change('force-del-dur', d => forceDeleteVariable(d, 'vDur')).status).toBe('committed')
    const afterDur = editor.state.doc.nodes[instId].instance!.overrides.$root.prototypeInteractions as {
      actions: { transitionDurationVar?: string }[]
    }[]
    expect(afterDur[0].actions[0].transitionDurationVar).toBeUndefined()

    expect(editor.change('force-del-mode', d => forceDeleteVariableMode(d, 'base', 'Night')).status).toBe('committed')
    const afterMode = editor.state.doc.nodes[instId].instance!.overrides.$root.prototypeInteractions as {
      actions: { targetVariableModeId?: string }[]
    }[]
    expect(afterMode[0].actions[0].targetVariableModeId).toBe('Light')

    expect(editor.change('force-del-cond', d => forceDeleteVariable(d, 'vCondVar')).status).toBe('committed')
    expect(editor.state.doc.nodes[instId].instance!.overrides.$root.prototypeInteractions).toHaveLength(1)

    expect(editor.change('force-del-inst-var', d => forceDeleteVariable(d, 'vInstVar')).status).toBe('committed')
    expect(editor.state.doc.nodes[instId].instance!.overrides.$root.prototypeInteractions).toEqual([])
    expect(validateDocument(editor.authoredDocument)).toBe(editor.authoredDocument)
  })

  test('variable binding path validators follow dynamic resourceLimits beyond index 15 and fail closed on invalid indices', () => {
    const limits = resourceLimits()
    if (limits.maxFillsPerLayer > 16) {
      expect(bindingKindsForProperty('fills.16.color')).toEqual(['color'])
      expect(bindingKindsForProperty('fills.16.opacity')).toEqual(['number'])
      expect(bindingKindsForProperty('fills.16.stops.0.color')).toEqual(['color'])
      expect(bindingAccepts('fills.16.color', 'color')).toBe(true)
      expect(bindingScopeNames('fills.16.color', 'rectangle')).toEqual(['ALL_FILLS', 'SHAPE_FILL'])
      expect(variableVisibleForBinding({ kind: 'color', scopes: ['SHAPE_FILL'] }, 'fills.16.color', 'rectangle')).toBe(true)
    }
    if (limits.maxStrokesPerLayer > 16) {
      expect(bindingKindsForProperty('strokes.16.paint.color')).toEqual(['color'])
      expect(bindingKindsForProperty('strokes.16.paint.opacity')).toEqual(['number'])
      expect(bindingKindsForProperty('strokes.16.width')).toEqual(['number'])
    }
    if (limits.maxEffectsPerLayer > 16) {
      expect(bindingKindsForProperty('effects.16.color')).toEqual(['color'])
      expect(bindingKindsForProperty('effects.16.radius')).toEqual(['number'])
      expect(bindingKindsForProperty('effects.16.glass.tintColor')).toEqual(['color'])
    }
    expect(() => bindingKindsForProperty(`fills.${limits.maxFillsPerLayer}.color`)).toThrow(/Unsupported variable binding path/)
    expect(() => bindingKindsForProperty('fills.01.color')).toThrow(/Unsupported variable binding path/)
    expect(() => bindingKindsForProperty('fills.-1.color')).toThrow(/Unsupported variable binding path/)
  })
})
