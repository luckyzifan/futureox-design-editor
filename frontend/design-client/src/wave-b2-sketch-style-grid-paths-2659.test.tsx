import { afterEach, expect, test } from 'vitest'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { joinFigmaVectorEndpoints } from './figma-vector-menu'
import { interfacePreference } from './interface-preference'
import { blank, node, paint } from './model'
import { shortcutBindings } from './shortcut-profiles'
import { convertPageGroupsToFrames } from './sketch-container-commands'
import {
  bindMakeGridDialog,
  computeMakeGridPreviewRects,
  makeGridPreviewMatrix,
  requestMakeGrid,
  type MakeGridTarget,
} from './sketch-make-grid'
import { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'
import {
  canRemoveSketchScissorsSegment,
  closeSelectionPath,
  deleteSketchInteriorAnchor,
  insertSketchSegmentMidpoint,
  joinSelectionPaths,
  removeSketchScissorsSegment,
  reverseSelectionPath,
} from './sketch-path-commands'

afterEach(() => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
})

function openGrid(editor: Editor): MakeGridTarget {
  let target: MakeGridTarget | undefined
  const unbind = bindMakeGridDialog(editor, selected => { target = selected })
  requestMakeGrid(editor)
  unbind()
  expect(target).toBeDefined()
  return target!
}

test('Sketch frame tint is distinct from a background, and style-add-fill skips plain groups (#2659)', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  const doc = blank('sketch-styles')
  doc.schemaVersion = 19
  const frame = node('frame', 0, 0, 200, 150)
  frame.fills = []
  const group = node('group', 250, 0, 100, 100)
  const child = node('rectangle', 10, 10, 40, 40)
  child.fills = [paint('#ef4444')]
  group.children = [child.id]
  group.fills = []
  doc.nodes = { [frame.id]: frame, [group.id]: group, [child.id]: child }
  doc.pages[0].children = [frame.id, group.id]

  const editor = new Editor(doc)
  try {
    // Frame tint has its own marker and must never be duplicated (#5150).
    editor.select([frame.id])
    await dispatchEditorCommand(editor, 'style-add-tint')
    await dispatchEditorCommand(editor, 'style-add-tint')
    expect(editor.state.doc.nodes[frame.id].fills.map(fill => fill.id)).toEqual(['sketch-instance-tint'])
    editor.undo()
    expect(editor.state.doc.nodes[frame.id].fills).toEqual([])

    // Add Fill on a plain group must NOT add a gray overlay onto the group.
    editor.select([group.id])
    await dispatchEditorCommand(editor, 'style-add-fill')
    expect(editor.state.doc.nodes[group.id].fills).toEqual([])
  } finally {
    editor.dispose()
  }
})

test('convertPageGroupsToFrames skips locked groups, converts nested unlocked groups atomically, and preserves selection (#2659)', () => {
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  const doc = blank('convert-groups')
  doc.schemaVersion = 19
  const lockedGroup = node('group', 0, 0, 50, 50)
  lockedGroup.locked = true
  const lockedChild = node('rectangle', 0, 0, 50, 50)
  lockedGroup.children = [lockedChild.id]

  const outerFrame = node('frame', 100, 0, 200, 200)
  const nestedGroup = node('group', 10, 10, 80, 80)
  const nestedChild = node('rectangle', 0, 0, 80, 80)
  nestedGroup.children = [nestedChild.id]
  outerFrame.children = [nestedGroup.id]

  const topGroup = node('group', 350, 0, 60, 60)
  const topChild = node('rectangle', 0, 0, 60, 60)
  topGroup.children = [topChild.id]

  doc.nodes = {
    [lockedGroup.id]: lockedGroup,
    [lockedChild.id]: lockedChild,
    [outerFrame.id]: outerFrame,
    [nestedGroup.id]: nestedGroup,
    [nestedChild.id]: nestedChild,
    [topGroup.id]: topGroup,
    [topChild.id]: topChild,
  }
  doc.pages[0].children = [lockedGroup.id, outerFrame.id, topGroup.id]

  const editor = new Editor(doc)
  try {
    editor.select([outerFrame.id])
    expect(convertPageGroupsToFrames(editor)).toBe(true)
    expect(editor.state.doc.nodes[lockedGroup.id].kind).toBe('group')
    expect(editor.state.doc.nodes[nestedGroup.id].kind).toBe('frame')
    expect(editor.state.doc.nodes[topGroup.id].kind).toBe('frame')
    // Selection is not hijacked away from outerFrame.
    expect(editor.state.selection).toEqual([outerFrame.id])
    // Single atomic undo reverts both converted groups.
    editor.undo()
    expect(editor.state.doc.nodes[nestedGroup.id].kind).toBe('group')
    expect(editor.state.doc.nodes[topGroup.id].kind).toBe('group')
  } finally {
    editor.dispose()
  }
})

test('Make Grid preview computes world coordinates and full parent affine matrix for translated and rotated parents (#2659)', () => {
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  const doc = blank('grid-world')
  doc.schemaVersion = 19
  const translatedParent = node('frame', 200, 150, 300, 300)
  const itemA = node('rectangle', 10, 20, 40, 30)
  translatedParent.children = [itemA.id]

  const angle = Math.PI / 4
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const rotatedParent = node('frame', 300, 100, 300, 300)
  rotatedParent.transform = [cos, sin, -sin, cos, 300, 100]
  const itemB = node('rectangle', 10, 20, 40, 30)
  rotatedParent.children = [itemB.id]

  doc.nodes = {
    [translatedParent.id]: translatedParent,
    [itemA.id]: itemA,
    [rotatedParent.id]: rotatedParent,
    [itemB.id]: itemB,
  }
  doc.pages[0].children = [translatedParent.id, rotatedParent.id]
  const editor = new Editor(doc)
  try {
    editor.select([itemA.id])
    const translatedTarget = openGrid(editor)
    const rects = computeMakeGridPreviewRects(translatedTarget, { rows: 2, columns: 2, gapX: 10, gapY: 10 })
    expect(rects).toHaveLength(4)
    // First cell world coords = parentWorld(200, 150) + local(10, 20) = (210, 170).
    expect(rects[0].x).toBeCloseTo(210, 5)
    expect(rects[0].y).toBeCloseTo(170, 5)
    expect(rects[0].localX).toBeCloseTo(10, 5)
    expect(rects[0].localY).toBeCloseTo(20, 5)
    // Second cell in row 0 = local(60, 20) -> world(260, 170).
    expect(rects[1].x).toBeCloseTo(260, 5)
    expect(rects[1].y).toBeCloseTo(170, 5)

    editor.select([itemB.id])
    const rotatedTarget = openGrid(editor)
    const matrix = makeGridPreviewMatrix(rotatedTarget)
    expect(matrix[0]).toBeCloseTo(cos, 6)
    expect(matrix[1]).toBeCloseTo(sin, 6)
    expect(matrix[4]).toBeCloseTo(300, 6)
    expect(matrix[5]).toBeCloseTo(100, 6)
  } finally {
    editor.dispose()
  }
})

test('Sketch Join Paths joins two touching arcs into a closed leaf, keeps vertex order for Scissors, and handles differing styles/transforms (#2659)', () => {
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  const doc = blank('join-paths')
  doc.schemaVersion = 19
  // Two touching open cubic arcs meeting at BOTH (0, 20) and (100, 20) -> closed leaf!
  const arcA = node('vector', 0, 0, 100, 40)
  arcA.strokes = [{ id: 'sa', paint: paint('#111111'), width: 2, align: 'center', cap: 'round', join: 'round', dash: '', visible: true }]
  arcA.network = {
    fillRule: 'nonzero',
    vertices: [{ id: 'a0', x: 0, y: 20 }, { id: 'a1', x: 100, y: 20 }],
    edges: [{ id: 'ea', from: 'a0', to: 'a1', c1: { x: 30, y: 0 }, c2: { x: 70, y: 0 } }],
  }
  const arcB = node('vector', 0, 0, 100, 40)
  arcB.strokes = [{ id: 'sb', paint: paint('#ef4444'), width: 6, align: 'center', cap: 'butt', join: 'miter', dash: '', visible: true }]
  arcB.network = {
    fillRule: 'nonzero',
    vertices: [{ id: 'b0', x: 100, y: 20 }, { id: 'b1', x: 0, y: 20 }],
    edges: [{ id: 'eb', from: 'b0', to: 'b1', c1: { x: 70, y: 40 }, c2: { x: 30, y: 40 } }],
  }
  // Two open polylines where top prepends before bottom, testing vertex ordering + Scissors after closing.
  const bottom = node('vector', 100, 100, 100, 20)
  bottom.strokes = [{ id: 'sc', paint: paint('#000000'), width: 2, align: 'center', cap: 'round', join: 'round', dash: '', visible: true }]
  bottom.network = {
    fillRule: 'nonzero',
    vertices: [{ id: 'v0', x: 0, y: 0 }, { id: 'v1', x: 100, y: 20 }],
    edges: [{ id: 'e0', from: 'v0', to: 'v1' }],
  }
  const top = node('vector', 0, 100, 100, 20)
  top.strokes = [{ id: 'sd', paint: paint('#2563eb'), width: 4, align: 'center', cap: 'square', join: 'bevel', dash: '', visible: true }]
  top.network = {
    fillRule: 'nonzero',
    vertices: [{ id: 'u0', x: 0, y: 20 }, { id: 'u1', x: 95, y: 0 }],
    edges: [{ id: 'f0', from: 'u0', to: 'u1' }],
  }

  doc.nodes = { [arcA.id]: arcA, [arcB.id]: arcB, [bottom.id]: bottom, [top.id]: top }
  doc.pages[0].children = [arcA.id, arcB.id, bottom.id, top.id]
  const editor = new Editor(doc)
  try {
    editor.select([arcA.id, arcB.id])
    expect(joinSelectionPaths(editor)).toBe(true)
    const leaf = editor.state.doc.nodes[arcA.id]
    expect(leaf.network?.edges).toHaveLength(2)
    expect(leaf.network?.vertices).toHaveLength(2)
    // Closed cycle: edge 0 connects v0->v1 and edge 1 connects v1->v0.
    const [e0, e1] = leaf.network!.edges
    expect(e0.to).toBe(e1.from)
    expect(e1.to).toBe(e0.from)
    // Retained bottom style (#111111, width 2).
    expect(leaf.strokes[0].paint.color).toBe('#111111')
    expect(leaf.strokes[0].width).toBe(2)

    // Prepend join keeps sequential vertex order so closing -> Scissors remains enabled.
    editor.select([bottom.id, top.id])
    expect(joinSelectionPaths(editor)).toBe(true)
    const joined = editor.state.doc.nodes[bottom.id]
    for (let i = 0; i < joined.network!.edges.length; i++) {
      expect(joined.network!.edges[i].from).toBe(joined.network!.vertices[i].id)
      expect(joined.network!.edges[i].to).toBe(joined.network!.vertices[i + 1].id)
    }
    expect(closeSelectionPath(editor)).toBe(true)
    const closedJoined = editor.state.doc.nodes[bottom.id]
    expect(canRemoveSketchScissorsSegment(editor, closedJoined)).toBe(true)
  } finally {
    editor.dispose()
  }
})

test('Midpoint insert, interior anchor delete, Reverse Path sync sketchPointCornerRadii; Scissors keeps custom layer names; Figma Cmd+J welds coincident endpoints; Sketch shortcuts do not collide (#2659)', () => {
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  const doc = blank('path-ops')
  doc.schemaVersion = 19

  // Open path for midpoint insert + interior anchor delete corner-radius sync.
  const openPoly = node('vector', 0, 0, 100, 100)
  openPoly.network = {
    fillRule: 'nonzero',
    vertices: [
      { id: 'o0', x: 0, y: 0 },
      { id: 'o1', x: 50, y: 0 },
      { id: 'o2', x: 100, y: 100 },
    ],
    edges: [
      { id: 'oe0', from: 'o0', to: 'o1' },
      { id: 'oe1', from: 'o1', to: 'o2' },
    ],
  }
  setSketchNodeBinding(doc, openPoly, 'sketchPointCornerRadii', JSON.stringify([0, 14, 0]))

  // Closed stroked path with custom fixed name for midpoint + Reverse + Scissors.
  const closedPoly = node('vector', 150, 0, 100, 100)
  closedPoly.name = 'Hero Card Outline'
  closedPoly.network = {
    fillRule: 'nonzero',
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
  setSketchNodeBinding(doc, closedPoly, 'sketchLayerFlags', JSON.stringify({ nameIsFixed: true }))
  setSketchNodeBinding(doc, closedPoly, 'sketchPointCornerRadii', JSON.stringify([0, 12, 24, 0]))

  doc.nodes = { [openPoly.id]: openPoly, [closedPoly.id]: closedPoly }
  doc.pages[0].children = [openPoly.id, closedPoly.id]

  const editor = new Editor(doc)
  try {
    // 1. Midpoint insert on open edge oe0 shifts radii [0, 14, 0] -> [0, 0, 14, 0].
    editor.select([openPoly.id])
    editor.set({ tool: 'vector', editingVertex: 'o0', editingVertices: ['o0'] })
    expect(insertSketchSegmentMidpoint(editor, editor.state.doc.nodes[openPoly.id], 'oe0')).toBe(true)
    expect(JSON.parse(readSketchNodeBinding(editor.state.doc, editor.state.doc.nodes[openPoly.id], 'sketchPointCornerRadii')!))
      .toEqual([0, 0, 14, 0])

    // 2. Deleting the inserted interior midpoint restores [0, 14, 0].
    const insertedId = editor.state.doc.nodes[openPoly.id].network!.vertices[1].id
    editor.set({ tool: 'vector', editingVertex: insertedId, editingVertices: [insertedId] })
    expect(deleteSketchInteriorAnchor(editor)).toBe(true)
    expect(JSON.parse(readSketchNodeBinding(editor.state.doc, editor.state.doc.nodes[openPoly.id], 'sketchPointCornerRadii')!))
      .toEqual([0, 14, 0])

    // 3. Reverse Path on closed path remaps corner radii to reversed order (v0, v3, v2, v1 -> [0, 0, 24, 12]).
    editor.set({ tool: 'select', editingVertex: null, editingVertices: [] })
    editor.select([closedPoly.id])
    expect(reverseSelectionPath(editor)).toBe(true)
    expect(JSON.parse(readSketchNodeBinding(editor.state.doc, editor.state.doc.nodes[closedPoly.id], 'sketchPointCornerRadii')!))
      .toEqual([0, 0, 24, 12])

    // 4. Scissors preserves custom layer name "Hero Card Outline".
    const cutNode = editor.state.doc.nodes[closedPoly.id]
    expect(removeSketchScissorsSegment(editor, cutNode, cutNode.network!.edges[0].id, '路径')).toBe(true)
    expect(editor.state.doc.nodes[closedPoly.id].name).toBe('Hero Card Outline')

    // 5. Figma Cmd+J welds coincident open endpoints (dist <= 1e-6) into one vertex.
    interfacePreference.set({ locale: 'en', uiMode: 'figma' })
    const coinc = node('vector', 0, 150, 100, 100)
    coinc.network = {
      fillRule: 'nonzero',
      vertices: [
        { id: 'p0', x: 0, y: 0 },
        { id: 'p1', x: 50, y: 50 },
        { id: 'p2', x: 50, y: 50 },
        { id: 'p3', x: 100, y: 0 },
      ],
      edges: [
        { id: 'ep0', from: 'p0', to: 'p1' },
        { id: 'ep1', from: 'p2', to: 'p3' },
      ],
    }
    editor.change('add coincident', draft => {
      draft.nodes[coinc.id] = coinc
      draft.pages[0].children.push(coinc.id)
    })
    editor.select([coinc.id])
    editor.set({ tool: 'vector', editingVertex: 'p1', editingVertices: ['p1', 'p2'] })
    expect(joinFigmaVectorEndpoints(editor)).toBe(true)
    expect(editor.state.doc.nodes[coinc.id].network!.vertices).toHaveLength(3)
    expect(editor.state.doc.nodes[coinc.id].network!.edges).toHaveLength(2)

    // 6. Sketch Convert to Outlines is Mod+Alt+O (#4726); Close Path has no Sketch
    //    chord, so the two commands still cannot collide.
    const sketchMac = shortcutBindings({ uiMode: 'sketch', profile: 'sketch-like', platform: 'mac', desktop: true })
    expect(sketchMac.find(b => b.command === 'outline-stroke')?.combo).toBe('Mod+Alt+O')
    expect(sketchMac.find(b => b.command === 'close-path')).toBeUndefined()
  } finally {
    editor.dispose()
  }
})
