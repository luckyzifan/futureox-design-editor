import { afterEach, expect, test } from 'vitest'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { around, apply, multiply, rotate, translate, worldMatrix } from './geometry'
import { kernelLayout } from './kernel/picking'
import { blank, defaultLayout, defaultSizing, node, type DesignDocument, type DesignNode } from './model'
import { decomposeLayerMatrix, preferredNodeFlipAxis } from './rotation-field'
import { normalizedPivotPoint, selectionPivotWorld, selectionRotationFrame } from './selection-pivot'
import { selectionLocalBounds, rotateNode, rotateNodeAroundWorld } from './canvas-view'
import { interfacePreference } from './interface-preference'

const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
})
function editorFor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}
const centerOf = (doc: DesignDocument, node: DesignNode) => {
  const box = selectionLocalBounds(doc, node.id)
  return apply(worldMatrix(doc, node.id), { x: box.x + box.width / 2, y: box.y + box.height / 2 })
}

function autoLayoutFixture(degrees: number) {
  const doc = blank('Rotated auto layout flip')
  doc.schemaVersion = 38
  const frame = node('frame', 100, 100, 200, 100)
  frame.layout = { ...defaultLayout(), mode: 'horizontal', padding: [5, 20, 15, 40], gap: 10, justify: 'start', align: 'start' }
  frame.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
  frame.transform = multiply(translate(100, 100), around({ x: 100, y: 50 }, rotate(degrees)))
  const c1 = node('rectangle', 0, 0, 40, 40)
  const c2 = node('rectangle', 0, 0, 60, 20)
  frame.children = [c1.id, c2.id]
  doc.nodes = { [frame.id]: frame, [c1.id]: c1, [c2.id]: c2 }
  doc.pages[0].children = [frame.id]
  return { doc, frame, children: [c1, c2] }
}

test('#6247 rotated horizontal auto layout flips match the exact screen reflection at 0/45/90/180 degrees', async () => {
  for (const degrees of [0, 45, 90, 180]) {
    for (const command of ['flip-horizontal', 'flip-vertical'] as const) {
      const { doc, frame, children } = autoLayoutFixture(degrees)
      const editor = editorFor(doc)
      editor.select([frame.id])
      const laid = kernelLayout(editor.state.doc)
      const before = children.map((child) => centerOf(laid, child))
      const bounds = editor.selectionBounds()
      const op = command === 'flip-horizontal'
        ? [-1, 0, 0, 1, 2 * bounds.x + bounds.width, 0] as const
        : [1, 0, 0, -1, 0, 2 * bounds.y + bounds.height] as const
      await dispatchEditorCommand(editor, command)
      const solved = kernelLayout(editor.state.doc)
      const afterFrame = solved.nodes[frame.id]
      expect(afterFrame.transform[0] * afterFrame.transform[3] - afterFrame.transform[1] * afterFrame.transform[2]).toBeGreaterThan(0)
      children.forEach((child, index) => {
        const expected = apply([...op], before[index])
        const actual = centerOf(solved, solved.nodes[child.id])
        expect(actual.x, `${degrees}° ${command} child ${index + 1} x`).toBeCloseTo(expected.x, 5)
        expect(actual.y, `${degrees}° ${command} child ${index + 1} y`).toBeCloseTo(expected.y, 5)
      })
      editor.dispose()
      editors.splice(editors.indexOf(editor), 1)
    }
  }
})

function gridFixture() {
  const doc = blank('Grid flip')
  doc.schemaVersion = 38
  const grid = node('frame', 0, 0, 200, 200)
  grid.layout = {
    ...defaultLayout(), mode: 'grid', columns: 2, gap: 10, lineGap: 10,
    padding: [10, 20, 30, 40], justify: 'start', align: 'start',
  }
  const c1 = node('rectangle', 0, 0, 50, 50)
  const c2 = node('rectangle', 0, 0, 50, 50)
  grid.children = [c1.id, c2.id]
  doc.nodes = { [grid.id]: grid, [c1.id]: c1, [c2.id]: c2 }
  doc.pages[0].children = [grid.id]
  return { doc, grid, children: [c1, c2] }
}

test('#6247 grid auto layout horizontal and vertical flips mirror tracks, anchors and padding', async () => {
  {
    const { doc, grid, children } = gridFixture()
    const editor = editorFor(doc)
    editor.select([grid.id])
    const before = kernelLayout(editor.state.doc)
    const left = centerOf(before, before.nodes[children[0].id])
    const right = centerOf(before, before.nodes[children[1].id])
    expect(left.x).toBeLessThan(right.x)
    await dispatchEditorCommand(editor, 'flip-horizontal')
    const solved = kernelLayout(editor.state.doc)
    const afterC1 = centerOf(solved, solved.nodes[children[0].id])
    const afterC2 = centerOf(solved, solved.nodes[children[1].id])
    expect(afterC1.x).toBeCloseTo(200 - left.x, 5)
    expect(afterC1.y).toBeCloseTo(left.y, 5)
    expect(afterC2.x).toBeCloseTo(200 - right.x, 5)
    expect(afterC2.y).toBeCloseTo(right.y, 5)
    expect(solved.nodes[grid.id].layout?.padding).toEqual([10, 40, 30, 20])
    expect(solved.nodes[grid.id].layout?.justify).toBe('end')
  }
  {
    const doc = blank('Explicit grid flip')
    doc.schemaVersion = 38
    const grid = node('frame', 0, 0, 220, 180)
    grid.layout = {
      ...defaultLayout(), mode: 'grid', columns: 2, gap: 0, lineGap: 0, padding: [5, 10, 15, 20],
      gridColumns: [{ mode: 'fixed', value: 70 }, { mode: 'fixed', value: 120 }],
      gridRows: [{ mode: 'fixed', value: 40 }, { mode: 'fixed', value: 80 }],
    }
    const a = node('rectangle', 0, 0, 30, 30)
    a.sizing = { ...defaultSizing(), columnStart: 1, rowStart: 1, columnSpan: 1, rowSpan: 1 }
    const b = node('rectangle', 0, 0, 30, 30)
    b.sizing = { ...defaultSizing(), columnStart: 2, rowStart: 2, columnSpan: 1, rowSpan: 1 }
    grid.children = [a.id, b.id]
    doc.nodes = { [grid.id]: grid, [a.id]: a, [b.id]: b }
    doc.pages[0].children = [grid.id]
    const editor = editorFor(doc)
    editor.select([grid.id])
    await dispatchEditorCommand(editor, 'flip-horizontal')
    const afterH = editor.state.doc
    expect(afterH.nodes[grid.id].layout?.gridColumns?.map((t) => t.mode === 'fixed' ? t.value : 0)).toEqual([120, 70])
    expect(afterH.nodes[a.id].sizing?.columnStart).toBe(2)
    expect(afterH.nodes[b.id].sizing?.columnStart).toBe(1)
    expect(afterH.nodes[grid.id].layout?.padding).toEqual([5, 20, 15, 10])

    editor.select([grid.id])
    await dispatchEditorCommand(editor, 'flip-vertical')
    const afterV = editor.state.doc
    expect(afterV.nodes[grid.id].layout?.gridRows?.map((t) => t.mode === 'fixed' ? t.value : 0)).toEqual([80, 40])
    expect(afterV.nodes[a.id].sizing?.rowStart).toBe(2)
    expect(afterV.nodes[b.id].sizing?.rowStart).toBe(1)
    expect(afterV.nodes[grid.id].layout?.padding).toEqual([15, 20, 5, 10])
  }
})

test('#6247 flip axis cache follows flips, rotations, undo and redo', async () => {
  {
    const doc = blank('Flip axis rotation')
    const rect = node('rectangle', 0, 0, 80, 60)
    rect.transform = multiply(rect.transform, rotate(30))
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = editorFor(doc)
    editor.select([rect.id])
    await dispatchEditorCommand(editor, 'flip-horizontal')
    let state = decomposeLayerMatrix(editor.state.doc.nodes[rect.id].transform, preferredNodeFlipAxis(rect.id, editor.state.doc.nodes[rect.id].transform))
    expect(state.flipH).toBe(true)
    expect(state.rotation).toBeCloseTo(-30, 6)
    await dispatchEditorCommand(editor, 'rotate-90-left')
    state = decomposeLayerMatrix(editor.state.doc.nodes[rect.id].transform, preferredNodeFlipAxis(rect.id, editor.state.doc.nodes[rect.id].transform))
    expect(state.flipH).toBe(true)
    expect(state.flipV).toBe(false)
    expect(state.rotation).toBeCloseTo(-120, 6)
    editor.dispose(); editors.splice(editors.indexOf(editor), 1)
  }
  {
    const doc = blank('Flip axis undo cleanup')
    const rect = node('rectangle', 0, 0, 80, 60)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = editorFor(doc)
    editor.select([rect.id])
    await dispatchEditorCommand(editor, 'flip-horizontal')
    editor.updateProperties([rect.id], (target) => rotateNode(target, 10, selectionLocalBounds(editor.state.doc, target.id)))
    editor.undo()
    editor.undo()
    expect(editor.state.doc.nodes[rect.id].transform).toEqual(rect.transform)
    await dispatchEditorCommand(editor, 'flip-vertical')
    const state = decomposeLayerMatrix(editor.state.doc.nodes[rect.id].transform, preferredNodeFlipAxis(rect.id, editor.state.doc.nodes[rect.id].transform))
    expect(state.rotation).toBeCloseTo(0, 6)
    expect(state.flipH).toBe(false)
    expect(state.flipV).toBe(true)
  }
})

const rect = (x: number, y: number, width = 50, height = 50) => node('rectangle', x, y, width, height)

test('#6246 multi-selection custom pivot stays anchored through 4×90°, 90° crossings and mixed angles', async () => {
  {
    const doc = blank('Pivot four turns')
    const a = rect(0, 0), b = rect(100, 0)
    doc.nodes = { [a.id]: a, [b.id]: b }
    doc.pages[0].children = [a.id, b.id]
    const editor = editorFor(doc)
    editor.select([a.id, b.id])
    editor.setSelectionPivot({ point: { x: 0, y: 0 }, visible: true })
    const pivot = selectionPivotWorld(editor)!
    expect(pivot.x).toBeCloseTo(0, 8)
    expect(pivot.y).toBeCloseTo(0, 8)
    for (let turn = 0; turn < 4; turn++) {
      await dispatchEditorCommand(editor, 'rotate-90-right')
      const now = selectionPivotWorld(editor)!
      expect(now.x, `turn ${turn + 1} x`).toBeCloseTo(pivot.x, 6)
      expect(now.y, `turn ${turn + 1} y`).toBeCloseTo(pivot.y, 6)
    }
    expect(editor.state.doc.nodes[a.id].transform.slice(0, 6).every((value, index) => Math.abs(value - a.transform[index]) < 1e-6)).toBe(true)
    expect(editor.state.doc.nodes[b.id].transform.slice(0, 6).every((value, index) => Math.abs(value - b.transform[index]) < 1e-6)).toBe(true)
    editor.dispose(); editors.splice(editors.indexOf(editor), 1)
  }
  {
    const doc = blank('Pivot crossing 90')
    const a = rect(0, 0), b = rect(100, 0)
    doc.nodes = { [a.id]: a, [b.id]: b }
    doc.pages[0].children = [a.id, b.id]
    const editor = editorFor(doc)
    editor.select([a.id, b.id])
    editor.setSelectionPivot({ point: { x: 1, y: 0 }, visible: true })
    const pivot = selectionPivotWorld(editor)!
    expect(pivot.x).toBeCloseTo(150, 8)
    editor.transformSelection(around(pivot, rotate(30)))
    expect(selectionPivotWorld(editor)!.x).toBeCloseTo(pivot.x, 6)
    expect(selectionPivotWorld(editor)!.y).toBeCloseTo(pivot.y, 6)
    editor.transformSelection(around(pivot, rotate(60)))
    expect(selectionPivotWorld(editor)!.x).toBeCloseTo(pivot.x, 6)
    expect(selectionPivotWorld(editor)!.y).toBeCloseTo(pivot.y, 6)
    editor.dispose(); editors.splice(editors.indexOf(editor), 1)
  }
  {
    const doc = blank('Pivot inspector rotation')
    const a = rect(0, 0), b = rect(100, 0)
    doc.nodes = { [a.id]: a, [b.id]: b }
    doc.pages[0].children = [a.id, b.id]
    const editor = editorFor(doc)
    editor.select([a.id, b.id])
    editor.setSelectionPivot({ point: { x: 1, y: 0 }, visible: true })
    const pivot = selectionPivotWorld(editor)!
    editor.updateProperties([a.id, b.id], (node) => rotateNodeAroundWorld(editor.state.doc, node, 30, pivot, editor.parentMap()))
    expect(selectionPivotWorld(editor)!.x).toBeCloseTo(pivot.x, 6)
    expect(selectionPivotWorld(editor)!.y).toBeCloseTo(pivot.y, 6)
    editor.updateProperties([a.id, b.id], (node) => rotateNodeAroundWorld(editor.state.doc, node, 60, pivot, editor.parentMap()))
    expect(selectionPivotWorld(editor)!.x).toBeCloseTo(pivot.x, 6)
    expect(selectionPivotWorld(editor)!.y).toBeCloseTo(pivot.y, 6)
    editor.dispose(); editors.splice(editors.indexOf(editor), 1)
  }
  {
    const doc = blank('Pivot mixed angles')
    const a = rect(0, 0), b = rect(100, 0)
    b.transform = multiply(b.transform, rotate(30))
    doc.nodes = { [a.id]: a, [b.id]: b }
    doc.pages[0].children = [a.id, b.id]
    const editor = editorFor(doc)
    editor.select([a.id, b.id])
    editor.setSelectionPivot({ point: { x: 0, y: 0 }, visible: true })
    const pivot = selectionPivotWorld(editor)!
    editor.transformSelection(around(pivot, rotate(45)))
    expect(selectionPivotWorld(editor)!.x).toBeCloseTo(pivot.x, 6)
    expect(selectionPivotWorld(editor)!.y).toBeCloseTo(pivot.y, 6)
  }
})

test('#6246 multi-frame rotate commands honor the visible custom pivot', async () => {
  const doc = blank('Multi frame pivot')
  const f1 = node('frame', 0, 0, 200, 200), f2 = node('frame', 300, 0, 200, 200)
  const r1 = rect(10, 10, 40, 40), r2 = rect(10, 10, 40, 40)
  f1.children = [r1.id]; f2.children = [r2.id]
  doc.nodes = { [f1.id]: f1, [f2.id]: f2, [r1.id]: r1, [r2.id]: r2 }
  doc.pages[0].children = [f1.id, f2.id]
  const editor = editorFor(doc)
  editor.select([r1.id, r2.id])
  editor.setSelectionPivot({ point: { x: 0, y: 0 }, visible: true })
  const pivot = selectionPivotWorld(editor)!
  expect(pivot.x).toBeCloseTo(10, 6)
  expect(pivot.y).toBeCloseTo(10, 6)
  await dispatchEditorCommand(editor, 'rotate-90-right')
  expect(selectionPivotWorld(editor)!.x).toBeCloseTo(pivot.x, 6)
  expect(selectionPivotWorld(editor)!.y).toBeCloseTo(pivot.y, 6)
  const r2Center = apply(worldMatrix(editor.state.doc, r2.id), { x: 20, y: 20 })
  expect(r2Center.x).toBeCloseTo(-10, 5)
  expect(r2Center.y).toBeCloseTo(330, 5)
})

test('#6246 normalized pivot helper preserves the selection world point', () => {
  const doc = blank('Pivot normalization')
  const a = rect(0, 0), b = rect(100, 0)
  doc.nodes = { [a.id]: a, [b.id]: b }
  doc.pages[0].children = [a.id, b.id]
  const editor = editorFor(doc)
  editor.select([a.id, b.id])
  editor.setSelectionPivot({ point: { x: 1, y: 0 }, visible: true })
  const world = selectionPivotWorld(editor)!
  const frame = selectionRotationFrame(editor.state.doc, editor.state.page, editor.topSelection(), editor.parentMap())
  expect(normalizedPivotPoint(frame, world)).toEqual({ x: 1, y: 0 })
})
