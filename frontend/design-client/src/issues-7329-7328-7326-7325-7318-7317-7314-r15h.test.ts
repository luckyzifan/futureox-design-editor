import { afterEach, describe, expect, test } from 'vitest'
import { createClip, pose, sampleTrackPose } from './animation'
import { planAllAssets } from './all-assets-plan'
import { insertInstance, stampKeys } from './components'
import { emptySystem } from './design-system'
import { devHandoffCode } from './dev-handoff'
import { duplicateGraph } from './duplicate-graph'
import { Editor } from './engine'
import { applyFigmaTextShortcut } from './figma-text-shortcuts'
import { allParents } from './geometry'
import { interfacePreference } from './interface-preference'
import { exportDocumentTokens } from './library-token-export'
import {
  blank,
  defaultLayout,
  defaultSizing,
  defaultTextStyle,
  node,
  paint,
  stroke,
  uid,
  validateDocument,
  type DesignDocument,
  type Network,
} from './model'
import { sketchLayerPreference } from './sketch-layer-preference'
import { sendSelection, sendSketchLayers } from './sketch-send'
import { setSketchColorModes, SKETCH_COLORS_COLLECTION } from './sketch-swatch'
import { linkTextPathToSource, resolveLinkedTextPath } from './text-path-link'
import {
  applySketchAnchorMode,
  deleteSelectedVectorVertices,
  nudgeSelectedVectorVertices,
  vectorVertexKey,
} from './vector-multi-edit'
import { VectorEngine } from './generated/design-kernel/design_kernel'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
  sketchLayerPreference.reset()
})

function makeEditor(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

describe('#7329 sketch-swatch setSketchColorModes cascades to extending collections', () => {
  test('syncs child and grandchild extended collections, overrides, activeModes, node/page modes, and DTCG token export', () => {
    const doc = blank('7329 swatch extend cascade')
    doc.schemaVersion = 38
    const sys = emptySystem()
    const primaryId = '11111111-2222-4333-8444-555555555555'
    const childLocalId = '22222222-2222-4333-8444-555555555555'
    sys.collections[SKETCH_COLORS_COLLECTION] = {
      name: 'Colors',
      modes: ['Default'],
      defaultMode: 'Default',
    }
    sys.collections['ext-brand'] = {
      name: 'Brand',
      modes: ['Default'],
      defaultMode: 'Default',
      extendsCollectionId: SKETCH_COLORS_COLLECTION,
      overrides: {
        [primaryId]: { Default: '#cc0044' },
      },
    }
    sys.collections['ext-brand-sub'] = {
      name: 'Brand Sub',
      modes: ['Default'],
      defaultMode: 'Default',
      extendsCollectionId: 'ext-brand',
      overrides: {
        [primaryId]: { Default: '#0044cc' },
      },
    }
    sys.activeModes[SKETCH_COLORS_COLLECTION] = 'Default'
    sys.activeModes['ext-brand'] = 'Default'
    sys.activeModes['ext-brand-sub'] = 'Default'
    sys.variables[primaryId] = {
      name: 'Brand/Primary',
      collection: SKETCH_COLORS_COLLECTION,
      kind: 'color',
      values: { Default: '#112233' },
    }
    sys.variables[childLocalId] = {
      name: 'Brand/Accent',
      collection: 'ext-brand',
      kind: 'color',
      values: { Default: '#44aa88' },
    }
    doc.designSystem = sys
    doc.pages[0].variableModes = { 'ext-brand': 'Default' }
    const box = node('rectangle', 0, 0, 80, 40)
    box.variableModes = { 'ext-brand-sub': 'Default' }
    doc.nodes[box.id] = box
    doc.pages[0].children = [box.id]

    const editor = makeEditor(doc)
    const commit = editor.change('Enable Light/Dark', draft => {
      setSketchColorModes(draft, ['Light', 'Dark'], 'Light', SKETCH_COLORS_COLLECTION)
    })
    expect(commit.status).toBe('committed')

    const after = editor.state.doc
    expect(() => validateDocument(after)).not.toThrow()
    const afterSys = after.designSystem!
    expect(afterSys.collections[SKETCH_COLORS_COLLECTION].modes).toEqual(['Light', 'Dark'])
    expect(afterSys.collections['ext-brand'].modes).toEqual(['Light', 'Dark'])
    expect(afterSys.collections['ext-brand'].defaultMode).toBe('Light')
    expect(afterSys.activeModes['ext-brand']).toBe('Light')
    expect(afterSys.collections['ext-brand'].overrides?.[primaryId]).toEqual({
      Light: '#cc0044',
      Dark: '#cc0044',
    })
    expect(afterSys.collections['ext-brand-sub'].modes).toEqual(['Light', 'Dark'])
    expect(afterSys.collections['ext-brand-sub'].defaultMode).toBe('Light')
    expect(afterSys.activeModes['ext-brand-sub']).toBe('Light')
    expect(afterSys.collections['ext-brand-sub'].overrides?.[primaryId]).toEqual({
      Light: '#0044cc',
      Dark: '#0044cc',
    })
    expect(afterSys.variables[childLocalId].values).toEqual({ Light: '#44aa88', Dark: '#44aa88' })
    expect(after.pages[0].variableModes).toBeUndefined()
    expect(after.nodes[box.id].variableModes).toBeUndefined()

    const exported = exportDocumentTokens(after)
    const parsedExport = JSON.parse(exported.json) as { collections: Array<{ id: string; modes: string[] }> }
    expect(parsedExport.collections.find(c => c.id === 'ext-brand')?.modes).toEqual(['Light', 'Dark'])
    expect(parsedExport.collections.find(c => c.id === 'ext-brand-sub')?.modes).toEqual(['Light', 'Dark'])

    // Switching back from Light/Dark to single Default migrates Light override cleanly.
    const back = editor.change('Disable Light/Dark', draft => {
      draft.designSystem!.collections['ext-brand'].overrides![primaryId].Dark = '#990022'
      setSketchColorModes(draft, ['Default'], 'Default', SKETCH_COLORS_COLLECTION)
    })
    expect(back.status).toBe('committed')
    const afterBack = editor.state.doc
    expect(() => validateDocument(afterBack)).not.toThrow()
    expect(afterBack.designSystem!.collections['ext-brand'].modes).toEqual(['Default'])
    expect(afterBack.designSystem!.collections['ext-brand'].defaultMode).toBe('Default')
    expect(afterBack.designSystem!.activeModes['ext-brand']).toBe('Default')
    expect(afterBack.designSystem!.collections['ext-brand'].overrides?.[primaryId]).toEqual({
      Default: '#cc0044',
    })
    expect(afterBack.designSystem!.collections['ext-brand-sub'].modes).toEqual(['Default'])
  })
})

describe('#7328 mixed locked+unlocked selections fail closed atomically for text shortcuts and vector multi-edit', () => {
  test.each(['figma', 'sketch'] as const)('applyFigmaTextShortcut rejects mixed locked+unlocked and ancestor-locked text in %s mode', uiMode => {
    interfacePreference.set({ uiMode, locale: 'zh-CN' })
    const doc = blank('7328 text locks')
    const tLocked = node('text', 0, 0, 120, 40)
    tLocked.text = 'Locked'
    tLocked.fontSize = 16
    tLocked.textStyle = defaultTextStyle()
    tLocked.locked = true

    const tFree = node('text', 0, 60, 120, 40)
    tFree.text = 'Free'
    tFree.fontSize = 16
    tFree.textStyle = defaultTextStyle()

    const lockedGroup = node('group', 0, 120, 120, 40)
    lockedGroup.locked = true
    const tUnderLocked = node('text', 0, 0, 120, 40)
    tUnderLocked.text = 'Child'
    tUnderLocked.fontSize = 16
    tUnderLocked.textStyle = defaultTextStyle()
    lockedGroup.children = [tUnderLocked.id]

    doc.nodes = {
      [tLocked.id]: tLocked,
      [tFree.id]: tFree,
      [lockedGroup.id]: lockedGroup,
      [tUnderLocked.id]: tUnderLocked,
    }
    doc.pages[0].children = [tLocked.id, tFree.id, lockedGroup.id]

    const editor = makeEditor(doc)
    editor.select([tLocked.id, tFree.id])
    const v0 = editor.state.version
    for (const cmd of [
      'increase-font-size',
      'increase-font-weight',
      'increase-letter-spacing',
      'increase-line-height',
      'toggle-text-underline',
      'text-bullet-list',
    ] as const) {
      expect(applyFigmaTextShortcut(editor, cmd)).toBe(false)
    }
    expect(editor.state.version).toBe(v0)
    expect(editor.state.doc.nodes[tLocked.id].fontSize).toBe(16)
    expect(editor.state.doc.nodes[tFree.id].fontSize).toBe(16)
    expect(editor.state.doc.nodes[tFree.id].textStyle?.list).toBeUndefined()

    // Ancestor-locked text mixed with unlocked text must also reject atomically.
    editor.select([tUnderLocked.id, tFree.id])
    expect(applyFigmaTextShortcut(editor, 'increase-font-size')).toBe(false)
    expect(editor.state.version).toBe(v0)
    expect(editor.state.doc.nodes[tFree.id].fontSize).toBe(16)

    // Control: unlocked-only text selection commits cleanly.
    editor.select([tFree.id])
    expect(applyFigmaTextShortcut(editor, 'increase-font-size')).toBe(true)
    expect(editor.state.doc.nodes[tFree.id].fontSize).toBe(17)
  })

  function triangleVector(x: number, locked = false) {
    const v = node('vector', x, 0, 80, 80)
    v.fills = []
    v.strokes = [stroke('#111827', 2)]
    v.locked = locked
    v.network = {
      fillRule: 'nonzero',
      vertices: [
        { id: 'v0', x: 0, y: 0 },
        { id: 'v1', x: 80, y: 0 },
        { id: 'v2', x: 80, y: 80 },
      ],
      edges: [
        { id: 'e0', from: 'v0', to: 'v1' },
        { id: 'e1', from: 'v1', to: 'v2' },
        { id: 'e2', from: 'v2', to: 'v0' },
      ],
      curveModes: { v1: 'straight' },
    } satisfies Network
    return v
  }

  test('applySketchAnchorMode, deleteSelectedVectorVertices, and nudgeSelectedVectorVertices reject mixed locked+unlocked vectors atomically', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('7328 vector locks')
    doc.schemaVersion = 28
    const vLocked = triangleVector(0, true)
    const vFree = triangleVector(200, false)
    doc.nodes = { [vLocked.id]: vLocked, [vFree.id]: vFree }
    doc.pages[0].children = [vLocked.id, vFree.id]

    const editor = makeEditor(doc)
    const bothV1 = [vectorVertexKey(vLocked.id, 'v1'), vectorVertexKey(vFree.id, 'v1')]
    editor.set({
      selection: [vLocked.id, vFree.id],
      tool: 'vector',
      editingVertex: bothV1[0],
      editingVertices: bothV1,
    })

    const v0 = editor.state.version
    applySketchAnchorMode(editor, bothV1, 'mirrored', undefined, false)
    expect(editor.state.version).toBe(v0)
    expect(editor.state.doc.nodes[vLocked.id].network?.curveModes?.v1).toBe('straight')
    expect(editor.state.doc.nodes[vFree.id].network?.curveModes?.v1).toBe('straight')

    // Partial vertex delete in both Sketch and Figma modes must not delete from vFree.
    let dispatched = false
    deleteSelectedVectorVertices(editor, 'sketch', () => { dispatched = true })
    expect(dispatched).toBe(false)
    expect(editor.state.version).toBe(v0)
    expect(editor.state.doc.nodes[vLocked.id].network?.vertices).toHaveLength(3)
    expect(editor.state.doc.nodes[vFree.id].network?.vertices).toHaveLength(3)

    deleteSelectedVectorVertices(editor, 'figma', () => { dispatched = true })
    expect(dispatched).toBe(false)
    expect(editor.state.version).toBe(v0)
    expect(editor.state.doc.nodes[vFree.id].network?.vertices).toHaveLength(3)

    // Nudge must also reject atomically on mixed locked+unlocked selection.
    nudgeSelectedVectorVertices(editor, 5, 0, true)
    expect(editor.state.version).toBe(v0)
    expect(editor.state.doc.nodes[vFree.id].network?.vertices.find(v => v.id === 'v1')?.x).toBe(80)

    // Control: unlocked-only selection still edits cleanly.
    editor.set({
      selection: [vFree.id],
      tool: 'vector',
      editingVertex: 'v1',
      editingVertices: ['v1'],
    })
    applySketchAnchorMode(editor, ['v1'], 'mirrored', undefined, false)
    expect(editor.state.doc.nodes[vFree.id].network?.curveModes?.v1).toBe('mirrored')
  })
})

describe('#7326 Dev Mode handoff grid, linear gradient angle/stops/opacity, top stroke & sideWeights, and scaled CSS grid tracks', () => {
  test('SwiftUI and Compose emit Grid layouts, angled gradients with stop offsets & opacity, topmost stroke, and single-side borders', () => {
    const doc = blank('7326 dev handoff')
    doc.schemaVersion = 38
    const gridCard = node('frame', 0, 0, 200, 120)
    gridCard.name = 'GridCard'
    gridCard.layout = {
      ...defaultLayout(),
      mode: 'grid',
      columns: 2,
      gap: 12,
      lineGap: 20,
      padding: [0, 0, 0, 0],
      gridColumns: [{ mode: 'fixed', value: 40 }, { mode: 'flex', value: 1 }],
      gridRows: [{ mode: 'fixed', value: 30 }],
    }
    const gradFill = {
      ...paint('#ff0000'),
      kind: 'linear' as const,
      angle: 90,
      opacity: 1,
      stops: [
        { offset: 0.2, color: '#ff0000', opacity: 0.5 },
        { offset: 0.8, color: '#0000ff', opacity: 1 },
      ] as unknown as typeof gridCard.fills[number]['stops'],
    }
    gridCard.fills = [gradFill]
    gridCard.strokes = [stroke('#ff0000', 4), stroke('#0000ff', 2)]
    const cellA = node('rectangle', 0, 0, 40, 30)
    cellA.name = 'CellA'
    const cellB = node('rectangle', 52, 0, 100, 30)
    cellB.name = 'CellB'
    gridCard.children = [cellA.id, cellB.id]

    const divider = node('rectangle', 0, 160, 200, 40)
    divider.name = 'DividerRow'
    divider.strokes = [{ ...stroke('#222222', 1), sideWeights: [0, 0, 1, 0] }]

    const spanGrid = node('frame', 0, 220, 200, 100)
    spanGrid.name = 'SpanGrid'
    spanGrid.layout = { ...defaultLayout(), mode: 'grid', columns: 2, gap: 8, lineGap: 10, padding: [0, 0, 0, 0] }
    const wide = node('rectangle', 0, 0, 200, 40)
    wide.name = 'Wide'
    wide.sizing = { ...defaultSizing(), columnSpan: 2 }
    spanGrid.children = [wide.id]

    doc.nodes = {
      [gridCard.id]: gridCard,
      [cellA.id]: cellA,
      [cellB.id]: cellB,
      [divider.id]: divider,
      [spanGrid.id]: spanGrid,
      [wide.id]: wide,
    }
    doc.pages[0].children = [gridCard.id, divider.id, spanGrid.id]

    const swiftGrid = devHandoffCode(doc, doc.pages[0].id, [gridCard.id], 'swiftui').text
    expect(swiftGrid).toContain('LazyVGrid(columns: [GridItem(.fixed(40), spacing: 12), GridItem(.flexible(), spacing: 12)], spacing: 20)')
    expect(swiftGrid).not.toContain('ZStack(alignment: .topLeading)')
    expect(swiftGrid).toContain('startPoint: .top, endPoint: .bottom')
    expect(swiftGrid).toContain('Gradient.Stop(color: Color(red: 1, green: 0, blue: 0, opacity: 0.5), location: 0.2)')
    expect(swiftGrid).toContain('Gradient.Stop(color: Color(red: 0, green: 0, blue: 1, opacity: 1), location: 0.8)')
    expect(swiftGrid).toContain('Color(red: 0, green: 0, blue: 1, opacity: 1), lineWidth: 2')
    expect(swiftGrid).not.toContain('lineWidth: 4')

    const swiftSpan = devHandoffCode(doc, doc.pages[0].id, [spanGrid.id], 'swiftui').text
    expect(swiftSpan).toContain('Grid(horizontalSpacing: 8, verticalSpacing: 10)')
    expect(swiftSpan).toContain('.gridCellColumns(2)')

    const composeGrid = devHandoffCode(doc, doc.pages[0].id, [gridCard.id], 'compose').text
    expect(composeGrid).toContain('LazyVerticalGrid(')
    expect(composeGrid).toContain('columns = GridCells.Fixed(2)')
    expect(composeGrid).toContain('horizontalArrangement = Arrangement.spacedBy(12.dp)')
    expect(composeGrid).toContain('verticalArrangement = Arrangement.spacedBy(20.dp)')
    expect(composeGrid).not.toContain('.offset(')
    expect(composeGrid).toContain('0.2f to Color(0x80FF0000)')
    expect(composeGrid).toContain('0.8f to Color(0xFF0000FF)')
    expect(composeGrid).toContain('start = Offset(0f, 0f), end = Offset(0f, Float.POSITIVE_INFINITY)')
    expect(composeGrid).toContain('border(2.dp, Color(0xFF0000FF)')
    expect(composeGrid).not.toContain('border(4.dp, Color(0xFFFF0000)')

    const swiftDivider = devHandoffCode(doc, doc.pages[0].id, [divider.id], 'swiftui').text
    expect(swiftDivider).toContain('.overlay(alignment: .bottom)')
    expect(swiftDivider).toContain('.frame(height: 1)')
    expect(swiftDivider).not.toContain('.overlay(Rectangle().stroke(')

    const composeDivider = devHandoffCode(doc, doc.pages[0].id, [divider.id], 'compose').text
    expect(composeDivider).toContain('drawBehind {')
    expect(composeDivider).toContain('drawLine(')
    expect(composeDivider).toContain('size.height')
    expect(composeDivider).not.toContain('.border(')
  })

  test('standalone CSS scales fixed gridColumns and gridRows inside a 2x scaled parent container', () => {
    const doc = blank('7326 scaled grid css')
    doc.schemaVersion = 38
    const scaledParent = node('group', 0, 0, 200, 160)
    scaledParent.transform = [2, 0, 0, 2, 0, 0]
    const grid = node('frame', 0, 0, 100, 80)
    grid.name = 'ScaledGrid'
    grid.layout = {
      ...defaultLayout(),
      mode: 'grid',
      columns: 2,
      gap: 12,
      lineGap: 20,
      padding: [4, 4, 4, 4],
      gridColumns: [{ mode: 'fixed', value: 40 }, { mode: 'flex', value: 1 }],
      gridRows: [{ mode: 'fixed', value: 30 }],
    }
    scaledParent.children = [grid.id]
    doc.nodes = { [scaledParent.id]: scaledParent, [grid.id]: grid }
    doc.pages[0].children = [scaledParent.id]

    const css = devHandoffCode(doc, doc.pages[0].id, [grid.id], 'css')
    expect(css.error).toBeUndefined()
    expect(css.text).toContain('width:200px')
    expect(css.text).toContain('height:160px')
    expect(css.text).toContain('gap:40px 24px')
    expect(css.text).toContain('grid-template-columns:80px minmax(0,1fr)')
    expect(css.text).toContain('grid-template-rows:60px')
  })
})

describe('#7325 duplicate-graph rebases animated ComponentSet variants and normalizes Auto Layout wrapAnimated children', () => {
  test('duplicating an animated variant inside ComponentSet rebases keyframes so playback never snaps back to original', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    sketchLayerPreference.set({ duplicateOffset: true })
    const doc = blank('7325 animated variant')
    doc.schemaVersion = 38
    const cs = node('frame', 0, 0, 400, 200)
    cs.componentSet = true
    const v1 = node('frame', 20, 20, 80, 40)
    v1.name = 'State=Default'
    v1.component = { variants: { State: 'Default' }, properties: {} }
    cs.children = [v1.id]
    doc.nodes = { [cs.id]: cs, [v1.id]: v1 }
    doc.pages[0].children = [cs.id]
    const clip = createClip(doc, doc.pages[0].id, [v1.id])
    clip.tracks[0].keyframes = [
      { timeMs: 0, value: pose(v1), easing: { kind: 'linear' } },
      { timeMs: 500, value: { ...pose(v1), transform: [1, 0, 0, 1, 20, 30] }, easing: { kind: 'linear' } },
    ]
    clip.tracks[0].authoredKeyframes = structuredClone(clip.tracks[0].keyframes)
    clip.tracks[0].properties = {
      position: [
        { timeMs: 0, value: { x: 20, y: 20 }, easing: { kind: 'linear' } },
        { timeMs: 500, value: { x: 20, y: 30 }, easing: { kind: 'linear' } },
      ],
    }
    doc.animations = [clip]

    const editor = makeEditor(doc)
    editor.select([v1.id])
    editor.duplicate()
    const v2Id = editor.state.selection[0]
    expect(v2Id).not.toBe(v1.id)
    const after = editor.state.doc
    const v2 = after.nodes[v2Id]
    expect(v2.transform).toEqual([1, 0, 0, 1, 30, 30])
    const v2Track = after.animations?.[0]?.tracks.find(t => t.nodeId === v2Id)
    expect(v2Track).toBeDefined()
    expect(v2Track?.keyframes[0].value.transform).toEqual([1, 0, 0, 1, 30, 30])
    expect(v2Track?.keyframes[1].value.transform).toEqual([1, 0, 0, 1, 30, 40])
    expect(v2Track?.authoredKeyframes?.[0].value.transform).toEqual([1, 0, 0, 1, 30, 30])
    expect(v2Track?.authoredKeyframes?.[1].value.transform).toEqual([1, 0, 0, 1, 30, 40])
    expect(v2Track?.properties?.position?.[0].value).toEqual({ x: 30, y: 30 })
    expect(v2Track?.properties?.position?.[1].value).toEqual({ x: 30, y: 40 })
    // Original variant track stays untouched at (20, 20) -> (20, 30).
    const v1Track = after.animations?.[0]?.tracks.find(t => t.nodeId === v1.id)
    expect(v1Track?.keyframes[0].value.transform).toEqual([1, 0, 0, 1, 20, 20])

    // Direct duplicateGraph without explicit transforms uses the ComponentSet auto-right shift (original.width + 32).
    const clonedForAutoShift = structuredClone(doc)
    const dupSet = duplicateGraph(clonedForAutoShift, {
      document: doc,
      nodes: { [v1.id]: structuredClone(v1) },
      roots: [v1.id],
    })
    const v3Id = dupSet.roots[0]
    const v3 = clonedForAutoShift.nodes[v3Id]
    const expectedX = 20 + 80 + 32
    expect(v3.transform[4]).toBe(expectedX)
    const v3Track = clonedForAutoShift.animations?.[0]?.tracks.find(t => t.nodeId === v3Id)
    expect(v3Track?.keyframes[0].value.transform).toEqual([1, 0, 0, 1, expectedX, 20])
    expect(v3Track?.keyframes[1].value.transform).toEqual([1, 0, 0, 1, expectedX, 30])
  })

  test('duplicating an animated child inside Auto Layout normalizes child & keyframes so playback does not double-offset', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('7325 auto layout wrapAnimated')
    doc.schemaVersion = 38
    const row = node('frame', 0, 0, 300, 72)
    row.layout = { ...defaultLayout(), mode: 'horizontal', gap: 12, padding: [16, 16, 16, 16] }
    const c1 = node('rectangle', 16, 16, 60, 40)
    const c2 = node('rectangle', 88, 16, 60, 40)
    row.children = [c1.id, c2.id]
    doc.nodes = { [row.id]: row, [c1.id]: c1, [c2.id]: c2 }
    doc.pages[0].children = [row.id]
    const clip = createClip(doc, doc.pages[0].id, [c2.id])
    clip.tracks[0].keyframes = [
      { timeMs: 0, value: pose(c2), easing: { kind: 'linear' } },
      { timeMs: 500, value: { ...pose(c2), transform: [1, 0, 0, 1, 88, 26] }, easing: { kind: 'linear' } },
    ]
    doc.animations = [clip]

    const editor = makeEditor(doc)
    editor.select([c2.id])
    editor.duplicate()
    const wrapperId = editor.state.selection[0]
    const after = editor.state.doc
    const wrapper = after.nodes[wrapperId]
    expect(wrapper.kind).toBe('group')
    expect(wrapper.transform).toEqual([1, 0, 0, 1, 160, 16])
    const innerId = wrapper.children[0]
    const inner = after.nodes[innerId]
    expect(inner.transform).toEqual([1, 0, 0, 1, 0, 0])
    const innerTrack = after.animations?.[0]?.tracks.find(t => t.nodeId === innerId)
    expect(innerTrack?.keyframes[0].value.transform).toEqual([1, 0, 0, 1, 0, 0])
    expect(innerTrack?.keyframes[1].value.transform).toEqual([1, 0, 0, 1, 0, 10])

    // Playback at t = 0 matches static Auto Layout slot with zero double offset.
    const sampledAt0 = sampleTrackPose(innerTrack!, 0)
    expect(sampledAt0.transform).toEqual([1, 0, 0, 1, 0, 0])
    const sampledAt500 = sampleTrackPose(innerTrack!, 500)
    expect(sampledAt500.transform).toEqual([1, 0, 0, 1, 0, 10])

    // Direct duplicateGraph(..., { wrapAnimated: true }) also normalizes cleanly.
    const cloned = structuredClone(doc)
    const dup = duplicateGraph(cloned, {
      document: doc,
      nodes: { [c2.id]: structuredClone(c2) },
      roots: [c2.id],
    }, { wrapAnimated: true })
    const directWrapper = cloned.nodes[dup.roots[0]]
    const directInnerId = directWrapper.children[0]
    expect(cloned.nodes[directInnerId].transform).toEqual([1, 0, 0, 1, 0, 0])
    const directTrack = cloned.animations?.[0]?.tracks.find(t => t.nodeId === directInnerId)
    expect(directTrack?.keyframes[0].value.transform).toEqual([1, 0, 0, 1, 0, 0])
    expect(directTrack?.keyframes[1].value.transform).toEqual([1, 0, 0, 1, 0, 10])
  })
})

describe('#7318 text-path-link syncs linked path text when live boolean operands change', () => {
  test('moving, shifting origin of, or resizing a child operand inside a live boolean updates linked textPath in the same transaction', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('7318 boolean text path')
    doc.schemaVersion = 38
    const r1 = node('rectangle', 0, 0, 100, 80)
    const r2 = node('ellipse', 60, 20, 80, 80)
    const boolNode = node('vector', 20, 20, 140, 100)
    boolNode.booleanOperation = 'union'
    boolNode.children = [r1.id, r2.id]
    const label = node('text', 20, 20, 140, 100)
    label.text = 'Boolean Path Text'
    doc.nodes = { [boolNode.id]: boolNode, [r1.id]: r1, [r2.id]: r2, [label.id]: label }
    doc.pages[0].children = [boolNode.id, label.id]

    const editor = makeEditor(doc)
    // Link label to the resolved boolean outline.
    const linkResult = editor.change('Link text path to boolean', draft => {
      const parents = allParents(draft)
      const resolved = resolveLinkedTextPath(draft, draft.nodes[boolNode.id], parents, undefined)
      expect(resolved).toBeDefined()
      const textNode = draft.nodes[label.id]
      textNode.textPath = { network: resolved!.network, offset: 0, normal: 0, reverse: false }
      textNode.transform = resolved!.transform
      textNode.width = resolved!.width
      textNode.height = resolved!.height
      linkTextPathToSource(textNode, boolNode.id)
    })
    expect(linkResult.status).toBe('committed')
    expect(editor.state.doc.nodes[label.id].textPath).toBeDefined()

    const maxX = (net: Network | undefined) => Math.max(...(net?.vertices ?? []).map(v => v.x))
    const initialStoredNet = JSON.stringify(editor.state.doc.nodes[label.id].textPath?.network)
    const initialMaxX = maxX(editor.state.doc.nodes[label.id].textPath?.network)

    // Move operand r2 right by +20px (still overlapping r1).
    editor.change('Move boolean operand right', draft => {
      draft.nodes[r2.id].transform[4] += 20
    })

    const afterRight = editor.state.doc
    const updatedStoredNet = JSON.stringify(afterRight.nodes[label.id].textPath?.network)
    expect(updatedStoredNet).not.toBe(initialStoredNet)
    expect(maxX(afterRight.nodes[label.id].textPath?.network)).toBeGreaterThan(initialMaxX + 10)
    const freshRight = resolveLinkedTextPath(afterRight, afterRight.nodes[boolNode.id], allParents(afterRight), undefined)
    expect(freshRight).toBeDefined()
    expect(updatedStoredNet).toBe(JSON.stringify(freshRight!.network))

    // Move operand r2 left past x=0 so the boolean outline extends into negative local X.
    const minX = (net: Network | undefined) => Math.min(...(net?.vertices ?? []).map(v => v.x))
    editor.change('Shift boolean operand left past origin', draft => {
      draft.nodes[r2.id].transform[4] = -30
    })
    const afterLeft = editor.state.doc
    expect(minX(afterLeft.nodes[label.id].textPath?.network)).toBeLessThan(0)
    expect(afterLeft.nodes[label.id].transform[4]).toBeCloseTo(afterLeft.nodes[boolNode.id].transform[4], 4)
    const freshLeft = resolveLinkedTextPath(afterLeft, afterLeft.nodes[boolNode.id], allParents(afterLeft), undefined)
    expect(JSON.stringify(afterLeft.nodes[label.id].textPath?.network)).toBe(JSON.stringify(freshLeft!.network))

    // Resizing an operand also triggers immediate sync.
    const beforeResize = JSON.stringify(afterLeft.nodes[label.id].textPath?.network)
    editor.change('Resize operand', draft => {
      draft.nodes[r1.id].width += 25
    })
    expect(JSON.stringify(editor.state.doc.nodes[label.id].textPath?.network)).not.toBe(beforeResize)

    // Toggling an operand's visibility also triggers immediate sync.
    const beforeHide = JSON.stringify(editor.state.doc.nodes[label.id].textPath?.network)
    editor.change('Hide boolean operand', draft => {
      draft.nodes[r2.id].visible = false
    })
    const afterHide = editor.state.doc
    expect(JSON.stringify(afterHide.nodes[label.id].textPath?.network)).not.toBe(beforeHide)
    const freshHide = resolveLinkedTextPath(afterHide, afterHide.nodes[boolNode.id], allParents(afterHide), undefined)
    expect(JSON.stringify(afterHide.nodes[label.id].textPath?.network)).toBe(JSON.stringify(freshHide!.network))
  })
})

describe('#7317 sketch-send rebases repeat.pivot & animations, breaks open mask chains, and checks readOnly', () => {
  test('sending an animated repeated frame to a same-page section rebases repeat.pivot and animation keyframes', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('7317 send section')
    doc.schemaVersion = 38
    const targetSection = node('section', 400, 200, 300, 300)
    targetSection.name = 'TargetSection'
    const frame = node('frame', 20, 30, 80, 60)
    frame.name = 'AnimatedRepeatedFrame'
    frame.fills = [paint('#3b82f6')]
    frame.repeat = {
      count: 3,
      translation: { x: 20, y: 0 },
      pivot: { x: 70, y: 80 },
      rotation: Math.PI / 6,
      scale: { x: 1, y: 1 },
    }
    doc.nodes = { [targetSection.id]: targetSection, [frame.id]: frame }
    doc.pages[0].children = [targetSection.id, frame.id]
    const clip = createClip(doc, doc.pages[0].id, [frame.id])
    clip.tracks[0].keyframes = [
      { timeMs: 0, value: pose(frame), easing: { kind: 'linear' } },
      { timeMs: 500, value: { ...pose(frame), transform: [1, 0, 0, 1, 20, 60] }, easing: { kind: 'linear' } },
    ]
    doc.animations = [clip]

    const editor = makeEditor(doc)
    const before = editor.authoredDocument
    editor.select([frame.id])
    const sel = sendSelection(editor)
    expect(sel).toBeDefined()
    const done = sendSketchLayers(editor, sel!, { id: targetSection.id })
    expect(done).toBeDefined()

    const moved = done!.doc.nodes[frame.id]
    expect(moved.transform).toEqual([1, 0, 0, 1, 50, 50])
    expect(moved.repeat?.pivot.x).toBeCloseTo(100, 6)
    expect(moved.repeat?.pivot.y).toBeCloseTo(100, 6)
    const track = done!.doc.animations?.[0]?.tracks.find(t => t.nodeId === frame.id)
    expect(track?.keyframes[0].value.transform).toEqual([1, 0, 0, 1, 50, 50])
    expect(track?.keyframes[1].value.transform).toEqual([1, 0, 0, 1, 50, 80])

    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
  })

  test('sendSelection blocks read-only documents; sending to a page with an active mask breaks the mask chain so the frame renders visibly', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('7317 send masked page')
    doc.schemaVersion = 38
    const page1 = doc.pages[0]
    const page2Id = uid()
    const page2Mask = node('rectangle', 0, 0, 40, 40)
    page2Mask.name = 'Page2Mask'
    page2Mask.mask = true
    page2Mask.fills = [paint('#000000')]
    const redCard = node('frame', 20, 30, 100, 100)
    redCard.name = 'RedCard'
    redCard.fills = [paint('#ff0000')]
    redCard.repeat = {
      count: 2,
      translation: { x: 10, y: 0 },
      pivot: { x: 70, y: 80 },
      rotation: 0,
      scale: { x: 1, y: 1 },
    }
    doc.nodes = { [redCard.id]: redCard, [page2Mask.id]: page2Mask }
    page1.children = [redCard.id]
    doc.pages.push({ id: page2Id, name: 'Page 2', children: [page2Mask.id], background: '#ffffff' })
    const clip = createClip(doc, page1.id, [redCard.id])
    doc.animations = [clip]

    const editor = makeEditor(doc)
    editor.select([redCard.id])

    // Read-only mode must disallow sendSelection.
    editor.setMutationRestriction('只读')
    expect(sendSelection(editor)).toBeUndefined()
    editor.setMutationRestriction(undefined)

    const sel = sendSelection(editor)
    expect(sel).toBeDefined()
    const done = sendSketchLayers(editor, sel!, { id: page2Id })
    expect(done).toBeDefined()

    const sent = done!.doc.nodes[redCard.id]
    expect(sent.transform.slice(4)).toEqual([140, 0])
    expect(sent.maskChain).toBe('break')
    expect(sent.repeat?.pivot).toEqual({ x: 190, y: 50 })
    // Animation clip migrated to page2 and keyframes rebased to (140, 0).
    expect(done!.doc.animations?.[0]?.pageId).toBe(page2Id)
    expect(done!.doc.animations?.[0]?.tracks[0]?.keyframes[0]?.value.transform).toEqual([1, 0, 0, 1, 140, 0])

    // Real Rust WASM pixel render verifies RedCard at center (190, 50) is opaque red, NOT clipped to [0,0,0,0].
    const engine = new VectorEngine()
    engine.load_document(JSON.stringify(done!.doc))
    const rgba = engine.render_rgba(JSON.stringify({
      pageId: page2Id,
      width: 300,
      height: 150,
      view: { x: 0, y: 0, zoom: 1 },
      background: false,
    }))
    const offset = (50 * 300 + 190) * 4
    expect([rgba[offset], rgba[offset + 1], rgba[offset + 2], rgba[offset + 3]]).toEqual([255, 0, 0, 255])
  })
})

describe('#7314 all-assets-plan excludes external library pages, internalOnly pages, and instance-internal children', () => {
  test('document and page scopes keep user slices intact without leaking library masters, internal pages, or instanceOrigin children', () => {
    const doc = blank('7314 export leak')
    doc.schemaVersion = 38
    const page1 = doc.pages[0]
    page1.name = '页面 1'

    const userLogo = node('rectangle', 0, 0, 64, 64)
    userLogo.name = 'Logo'
    userLogo.fills = [paint('#e11d48')]
    userLogo.exportSettings = [{ id: 'user-logo-png', format: 'png', scale: 1, suffix: '' }]

    // External read-only library page with master Logo (preset) + child InnerIcon (preset).
    const extPageId = uid()
    const extMaster = node('frame', 0, 0, 64, 64)
    extMaster.name = 'Logo'
    extMaster.component = { properties: {}, variants: {} }
    extMaster.exportSettings = [{ id: 'lib-logo-png', format: 'png', scale: 1, suffix: '' }]
    const extInner = node('rectangle', 8, 8, 32, 32)
    extInner.name = 'InnerIcon'
    extInner.fills = [paint('#2563eb')]
    extInner.exportSettings = [{ id: 'lib-inner-png', format: 'png', scale: 1, suffix: '' }]
    extMaster.children = [extInner.id]

    // Internal-only Figma hidden page (direct flag) and figDocument.internalPages hidden page.
    const internalFlagPageId = uid()
    const internalSwatch = node('rectangle', 0, 0, 24, 24)
    internalSwatch.name = 'InternalSwatch'
    internalSwatch.exportSettings = [{ id: 'internal-flag-png', format: 'png', scale: 1, suffix: '' }]

    const internalReceiptPageId = uid()
    const receiptSwatch = node('rectangle', 0, 0, 24, 24)
    receiptSwatch.name = 'ReceiptSwatch'
    receiptSwatch.exportSettings = [{ id: 'internal-receipt-png', format: 'png', scale: 1, suffix: '' }]

    doc.nodes = {
      [userLogo.id]: userLogo,
      [extMaster.id]: extMaster,
      [extInner.id]: extInner,
      [internalSwatch.id]: internalSwatch,
      [receiptSwatch.id]: receiptSwatch,
    }
    page1.children = [userLogo.id]
    doc.pages.push(
      { id: extPageId, name: 'External UI Kit', children: [extMaster.id], background: '#ffffff' },
      Object.assign({ id: internalFlagPageId, name: 'Internal Only Canvas', children: [internalSwatch.id], background: '#ffffff' }, { internalOnly: true }),
      { id: internalReceiptPageId, name: 'Fig Internal', children: [receiptSwatch.id], background: '#ffffff' },
    )
    doc.designSystem = emptySystem()
    doc.designSystem.libraries = {
      'ext-kit': {
        name: 'External UI Kit',
        version: 1,
        digest: 'ext-kit-digest',
        pageId: extPageId,
        componentIds: [extMaster.id],
        nodeMap: { [extMaster.id]: extMaster.id },
      },
    }
    doc.designSystem.sketchContainers = {
      figDocument: { source: 'figma', internalPages: [internalReceiptPageId] },
    }
    stampKeys(doc, extMaster.id)

    // Place an external library instance on Page 1 (inherits master Logo + InnerIcon presets).
    const instId = insertInstance(doc, extMaster.id, page1.id, { x: 100, y: 0 })
    // Place a second instance where the user explicitly authored an export preset override on the instance root.
    const explicitInstId = insertInstance(doc, extMaster.id, page1.id, { x: 200, y: 0 })
    const explicitInst = doc.nodes[explicitInstId]
    explicitInst.name = 'CustomLogoInstance'
    explicitInst.exportSettings = [{ id: 'custom-inst-svg', format: 'svg', scale: 1, suffix: '' }]
    explicitInst.instance!.overrides.$root = {
      ...(explicitInst.instance!.overrides.$root ?? {}),
      exportSettings: structuredClone(explicitInst.exportSettings),
    }

    const docPlan = planAllAssets(doc, { scope: 'document', pageId: page1.id, revision: 1 })
    expect(docPlan.tasks.map(t => ({ nodeId: t.nodeId, path: t.path, pageId: t.pageId }))).toEqual([
      { nodeId: userLogo.id, path: 'Logo.png', pageId: page1.id },
      { nodeId: explicitInstId, path: 'CustomLogoInstance.svg', pageId: page1.id },
    ])

    // Page scope also excludes instanceOrigin children and master-inherited instance presets.
    const pagePlan = planAllAssets(doc, { scope: 'page', pageId: page1.id, revision: 1 })
    expect(pagePlan.tasks.map(t => ({ nodeId: t.nodeId, path: t.path }))).toEqual([
      { nodeId: userLogo.id, path: 'Logo.png' },
      { nodeId: explicitInstId, path: 'CustomLogoInstance.svg' },
    ])

    // Explicit selection scope still honors selecting an instance directly.
    const selPlan = planAllAssets(doc, { scope: 'selection', pageId: page1.id, revision: 1, nodeIds: [instId] })
    expect(selPlan.tasks).toHaveLength(1)
    expect(selPlan.tasks[0].nodeId).toBe(instId)
  })
})
