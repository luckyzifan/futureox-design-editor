import { expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, node, type DesignDocument, type Matrix } from './model'
import { apply, bounds, boxPoints, multiply, worldMatrix } from './geometry'
import { dispatchEditorCommand } from './editor-commands'
import { figmaRotationDegrees } from './rotation-field'
import { resizedNode } from './selection-properties'
import { resizeInBasis } from './canvas-view'
import { rotatedResizeCursor } from './rotated-cursor'
import { uprightTextMatrix } from './text-transform'

const determinant = (m: Matrix) => m[0] * m[3] - m[1] * m[2]

function requiredPatch(patch: ReturnType<typeof resizedNode>) {
  if (!patch.transform || patch.width === undefined || patch.height === undefined) throw new Error('Resize patch is incomplete')
  return { transform: patch.transform, width: patch.width, height: patch.height }
}

function worldBounds(doc: DesignDocument, id: string) {
  const node = doc.nodes[id]
  const box = { x: 0, y: 0, width: node.width, height: node.height }
  return bounds(boxPoints(box).map(point => apply(worldMatrix(doc, id), point)))
}

function expectBounds(actual: ReturnType<typeof bounds>, expected: ReturnType<typeof bounds>) {
  expect(actual.x).toBeCloseTo(expected.x, 7)
  expect(actual.y).toBeCloseTo(expected.y, 7)
  expect(actual.width).toBeCloseTo(expected.width, 7)
  expect(actual.height).toBeCloseTo(expected.height, 7)
}

function mirroredBox(box: ReturnType<typeof bounds>, command: 'flip-horizontal' | 'flip-vertical', centerX: number, centerY: number) {
  return command === 'flip-horizontal'
    ? { x: 2 * centerX - (box.x + box.width), y: box.y, width: box.width, height: box.height }
    : { x: box.x, y: 2 * centerY - (box.y + box.height), width: box.width, height: box.height }
}

test('Shift+H/V on a single text layer keeps glyph transforms upright without a mirror', async () => {
  for (const command of ['flip-horizontal', 'flip-vertical'] as const) {
    const doc = blank(), text = node('text', 120, 80, 200, 40)
    text.text = 'Hello Figma'
    doc.nodes[text.id] = text
    doc.pages[0].children.push(text.id)
    const editor = new Editor(doc)
    try {
      editor.select([text.id])
      const before = editor.state.doc, beforeWorld = worldMatrix(before, text.id), beforeBox = worldBounds(before, text.id)
      await dispatchEditorCommand(editor, command)
      expect(editor.state.selection).toEqual([text.id])
      expect(determinant(editor.state.doc.nodes[text.id].transform)).toBeGreaterThan(0)
      expect(determinant(worldMatrix(editor.state.doc, text.id))).toBeGreaterThan(0)
      expect(worldMatrix(editor.state.doc, text.id)).toEqual(beforeWorld)
      expectBounds(worldBounds(editor.state.doc, text.id), beforeBox)
      if (editor.canUndo) editor.undo()
      expect(editor.state.doc).toEqual(before)
    } finally { editor.dispose() }
  }
})

test('Shift+H/V multi-selection mirrors shapes, moves text without mirroring, and undoes as one step', async () => {
  for (const command of ['flip-horizontal', 'flip-vertical'] as const) {
    const doc = blank()
    const shape = node('rectangle', 0, 20, 100, 60)
    const text = node('text', 120, 30, 80, 30)
    const ellipse = node('ellipse', 220, 10, 50, 50)
    text.text = 'Hello Figma'
    for (const item of [shape, text, ellipse]) doc.nodes[item.id] = item
    doc.pages[0].children = [shape.id, text.id, ellipse.id]
    const editor = new Editor(doc)
    try {
      editor.select([shape.id, text.id, ellipse.id])
      const before = editor.state.doc, selectionBox = editor.selectionBounds()
      const centerX = selectionBox.x + selectionBox.width / 2, centerY = selectionBox.y + selectionBox.height / 2
      const beforeText = worldBounds(before, text.id), beforeShape = worldBounds(before, shape.id)
      await dispatchEditorCommand(editor, command)
      const after = editor.state.doc
      expect(editor.state.selection).toEqual([shape.id, text.id, ellipse.id])
      expect(determinant(after.nodes[text.id].transform)).toBeGreaterThan(0)
      expect(determinant(worldMatrix(after, text.id))).toBeGreaterThan(0)
      expect(figmaRotationDegrees(worldMatrix(after, text.id))).toBeCloseTo(0, 8)
      expectBounds(worldBounds(after, text.id), mirroredBox(beforeText, command, centerX, centerY))
      expect(determinant(worldMatrix(after, shape.id))).toBeLessThan(0)
      expectBounds(worldBounds(after, shape.id), mirroredBox(beforeShape, command, centerX, centerY))
      expect(editor.selectionBounds().width).toBeCloseTo(selectionBox.width, 7)
      expect(editor.selectionBounds().height).toBeCloseTo(selectionBox.height, 7)
      editor.undo()
      expect(editor.state.doc).toEqual(before)
      expect(editor.canUndo).toBe(false)
      editor.redo()
      expect(editor.state.doc).toEqual(after)
    } finally { editor.dispose() }
  }
})

test('flipping a group with text and shapes mirrors positions while text stays upright readable', async () => {
  for (const command of ['flip-horizontal', 'flip-vertical'] as const) {
    const doc = blank()
    const group = node('group', 40, 30, 200, 60)
    const shape = node('rectangle', 0, 5, 90, 25)
    const text = node('text', 110, 30, 80, 24)
    text.text = 'Hello Figma'
    group.children = [shape.id, text.id]
    for (const item of [group, shape, text]) doc.nodes[item.id] = item
    doc.pages[0].children = [group.id]
    const editor = new Editor(doc)
    try {
      editor.select([group.id])
      const before = editor.state.doc, selectionBox = editor.selectionBounds()
      const centerX = selectionBox.x + selectionBox.width / 2, centerY = selectionBox.y + selectionBox.height / 2
      const beforeText = worldBounds(before, text.id), beforeShape = worldBounds(before, shape.id)
      await dispatchEditorCommand(editor, command)
      const after = editor.state.doc
      expect(editor.state.selection).toEqual([group.id])
      expect(determinant(worldMatrix(after, group.id))).toBeLessThan(0)
      expect(determinant(worldMatrix(after, shape.id))).toBeLessThan(0)
      expect(determinant(worldMatrix(after, text.id))).toBeGreaterThan(0)
      expect(figmaRotationDegrees(worldMatrix(after, text.id))).toBeCloseTo(0, 8)
      expectBounds(worldBounds(after, text.id), mirroredBox(beforeText, command, centerX, centerY))
      expectBounds(worldBounds(after, shape.id), mirroredBox(beforeShape, command, centerX, centerY))
      editor.undo()
      expect(editor.state.doc).toEqual(before)
      expect(editor.canUndo).toBe(false)
      editor.redo()
      expect(editor.state.doc).toEqual(after)
    } finally { editor.dispose() }
  }
})

test('flipping rotated text keeps a positive determinant and readable reflected angle', async () => {
  const doc = blank(), text = node('text', 100, 100, 120, 40)
  text.text = 'Rotated'
  const angle = Math.PI / 6, c = Math.cos(angle), s = Math.sin(angle)
  text.transform = [c, s, -s, c, 200, 120]
  doc.nodes[text.id] = text
  doc.pages[0].children.push(text.id)
  const editor = new Editor(doc)
  try {
    editor.select([text.id])
    const before = editor.state.doc, beforeBox = editor.selectionBounds()
    await dispatchEditorCommand(editor, 'flip-horizontal')
    const afterBox = editor.selectionBounds(), after = editor.state.doc
    expect(determinant(after.nodes[text.id].transform)).toBeGreaterThan(0)
    expect(figmaRotationDegrees(after.nodes[text.id].transform)).toBeCloseTo(-30, 7)
    expect(afterBox.x + afterBox.width / 2).toBeCloseTo(beforeBox.x + beforeBox.width / 2, 7)
    expect(afterBox.y + afterBox.height / 2).toBeCloseTo(beforeBox.y + beforeBox.height / 2, 7)
    expect(afterBox.width).toBeCloseTo(beforeBox.width, 7)
    expect(afterBox.height).toBeCloseTo(beforeBox.height, 7)
    editor.undo()
    expect(editor.state.doc).toEqual(before)
  } finally { editor.dispose() }
})

test('uprightTextMatrix preserves the world box while removing negative determinants', () => {
  const width = 80, height = 30
  for (const matrix of [
    [-1, 0, 0, 1, 180, 40],
    [1, 0, 0, -1, 100, 70],
    [-1, 0, 0, -1, 180, 70],
  ] as Matrix[]) {
    const upright = uprightTextMatrix(matrix, width, height)
    expect(determinant(upright)).toBeGreaterThan(0)
    const before = bounds(boxPoints({ x: 0, y: 0, width, height }).map(point => apply(matrix, point)))
    const after = bounds(boxPoints({ x: 0, y: 0, width, height }).map(point => apply(upright, point)))
    expectBounds(after, before)
  }
  const positive: Matrix = [1, 0, 0, 1, 10, 20]
  expect(uprightTextMatrix(positive, width, height)).toBe(positive)
})

test('diagonal corner drags past the opposite corner keep frames and text upright at every corner', () => {
  for (const kind of ['frame', 'text'] as const) {
    for (let corner = 0; corner < 4; corner++) {
      const source = node(kind, 100, 100, 100, 80)
      if (kind === 'text') source.text = 'Hello Figma'
      const basis = source.transform
      const box = { x: 0, y: 0, width: 100, height: 80 }
      const corners = boxPoints(box)
      const start = apply(basis, corners[corner])
      const anchor = apply(basis, corners[(corner + 2) % 4])
      const end = {
        x: anchor.x + (anchor.x - start.x) * 0.2,
        y: anchor.y + (anchor.y - start.y) * 0.2,
      }
      const gesture = resizeInBasis(basis, box, start, end, corner, false, false, false)
      const target = multiply(gesture, source.transform)
      const patch = requiredPatch(resizedNode(source, target, ['width', 'height']))
      const transform = patch.transform
      expect(determinant(transform)).toBeGreaterThan(0)
      expect(figmaRotationDegrees(transform)).toBeCloseTo(0, 8)
      expect(patch.width).toBeCloseTo(Math.abs(end.x - anchor.x), 8)
      expect(patch.height).toBeCloseTo(Math.abs(end.y - anchor.y), 8)
      const actual = bounds(boxPoints({ x: 0, y: 0, width: patch.width, height: patch.height }).map(point => apply(transform, point)))
      expectBounds(actual, {
        x: Math.min(anchor.x, end.x), y: Math.min(anchor.y, end.y),
        width: Math.abs(end.x - anchor.x), height: Math.abs(end.y - anchor.y),
      })
    }
  }
})

test('single-axis crossing and rectangles keep existing resize semantics without regressions', () => {
  const basis: Matrix = [1, 0, 0, 1, 100, 100]
  const box = { x: 0, y: 0, width: 100, height: 80 }
  const corners = boxPoints(box)
  const start = apply(basis, corners[1]), anchor = apply(basis, corners[0])
  const end = { x: anchor.x - 20, y: start.y }
  const gesture = resizeInBasis(basis, box, start, end, 1, false, false, false)
  for (const kind of ['frame', 'text'] as const) {
    const source = node(kind, 100, 100, 100, 80)
    if (kind === 'text') source.text = 'Hello Figma'
    const patch = requiredPatch(resizedNode(source, multiply(gesture, source.transform), ['width', 'height']))
    expect(determinant(patch.transform)).toBeGreaterThan(0)
    expect(figmaRotationDegrees(patch.transform)).toBeCloseTo(0, 8)
    expect(patch.width).toBeCloseTo(20, 8)
    expect(patch.height).toBeCloseTo(80, 8)
  }
  const start2 = apply(basis, corners[2]), anchor2 = apply(basis, corners[0])
  const end2 = { x: anchor2.x + (start2.x - anchor2.x) * 0.5, y: anchor2.y + (start2.y - anchor2.y) * 0.5 }
  const inside = resizeInBasis(basis, box, start2, end2, 2, false, false, false)
  for (const kind of ['frame', 'text'] as const) {
    const source = node(kind, 100, 100, 100, 80)
    if (kind === 'text') source.text = 'Hello Figma'
    const patch = requiredPatch(resizedNode(source, multiply(inside, source.transform), ['width', 'height']))
    expect(determinant(patch.transform)).toBeGreaterThan(0)
    expect(patch.width).toBeCloseTo(50, 8)
    expect(patch.height).toBeCloseTo(40, 8)
  }
  const rect = node('rectangle', 100, 100, 100, 80)
  const crossedEnd = { x: anchor2.x - 20, y: anchor2.y - 16 }
  const crossed = resizeInBasis(basis, box, start2, crossedEnd, 2, false, false, false)
  const rectPatch = requiredPatch(resizedNode(rect, multiply(crossed, rect.transform), ['width', 'height']))
  expect(determinant(rectPatch.transform)).toBeGreaterThan(0)
  expect(rectPatch.transform[0]).toBeCloseTo(-1, 8)
  expect(rectPatch.transform[3]).toBeCloseTo(-1, 8)
  expect(rectPatch.width).toBeCloseTo(20, 8)
  expect(rectPatch.height).toBeCloseTo(16, 8)
})

test('rotatedResizeCursor maps every corner diagonal in screen space for identity and rotated matrices', () => {
  const identity: Matrix = [1, 0, 0, 1, 0, 0]
  expect(rotatedResizeCursor(-1, -1, identity)).toBe('nwse-resize')
  expect(rotatedResizeCursor(1, -1, identity)).toBe('nesw-resize')
  expect(rotatedResizeCursor(-1, 1, identity)).toBe('nesw-resize')
  expect(rotatedResizeCursor(1, 1, identity)).toBe('nwse-resize')
  expect(rotatedResizeCursor(1, 0, identity)).toBe('ew-resize')
  expect(rotatedResizeCursor(-1, 0, identity)).toBe('ew-resize')
  expect(rotatedResizeCursor(0, 1, identity)).toBe('ns-resize')
  expect(rotatedResizeCursor(0, -1, identity)).toBe('ns-resize')
  const r90: Matrix = [0, 1, -1, 0, 0, 0]
  expect(rotatedResizeCursor(-1, -1, r90)).toBe('nesw-resize')
  expect(rotatedResizeCursor(1, -1, r90)).toBe('nwse-resize')
  expect(rotatedResizeCursor(-1, 1, r90)).toBe('nwse-resize')
  expect(rotatedResizeCursor(1, 1, r90)).toBe('nesw-resize')
  const r180: Matrix = [-1, 0, 0, -1, 0, 0]
  expect(rotatedResizeCursor(-1, -1, r180)).toBe('nwse-resize')
  expect(rotatedResizeCursor(1, -1, r180)).toBe('nesw-resize')
  expect(rotatedResizeCursor(-1, 1, r180)).toBe('nesw-resize')
  expect(rotatedResizeCursor(1, 1, r180)).toBe('nwse-resize')
  const c45 = Math.SQRT1_2, r45: Matrix = [c45, c45, -c45, c45, 0, 0]
  expect(rotatedResizeCursor(-1, -1, r45)).toBe('ns-resize')
  expect(rotatedResizeCursor(1, -1, r45)).toBe('ew-resize')
  expect(rotatedResizeCursor(-1, 1, r45)).toBe('ew-resize')
  expect(rotatedResizeCursor(1, 1, r45)).toBe('ns-resize')
  const a = Math.PI / 6, c = Math.cos(a), s = Math.sin(a), r30: Matrix = [c, s, -s, c, 0, 0]
  expect(rotatedResizeCursor(1, -1, r30)).toBe('ew-resize')
  expect(rotatedResizeCursor(-1, -1, r30)).toBe('ns-resize')
  expect(rotatedResizeCursor(1, 1, r30)).toBe('ns-resize')
  expect(rotatedResizeCursor(-1, 1, r30)).toBe('ew-resize')
  expect(rotatedResizeCursor(0, 0, identity)).toBe('default')
  expect(rotatedResizeCursor(Number.NaN, 1, identity)).toBe('default')
})
