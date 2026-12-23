import { expect, test } from 'vitest'
import { apply, around, inverse, multiply, rotate } from './geometry'
import { blank, node } from './model'
import { rotateNode, rotationDegrees } from './canvas-view'
import { Editor } from './engine'
import { decomposeLayerMatrix, figmaRotationDegrees, formatFigmaAngle, snapRotationDelta } from './rotation-field'
import { nextConstraint } from './layout-constraints'

test('the angle field is clockwise-positive, wraps at a half turn, and trims trailing zeros', () => {
  const n = node('rectangle', 10, 20, 80, 40)
  rotateNode(n, 17)
  expect(figmaRotationDegrees(n.transform)).toBeCloseTo(rotationDegrees(n), 10)
  expect(formatFigmaAngle(figmaRotationDegrees(n.transform))).toBe('17')
  n.transform = rotate(90)
  expect(formatFigmaAngle(figmaRotationDegrees(n.transform))).toBe('90')
  rotateNode(n, -45)
  expect(formatFigmaAngle(figmaRotationDegrees(n.transform))).toBe('-45')
  rotateNode(n, 0)
  expect(formatFigmaAngle(figmaRotationDegrees(n.transform))).toBe('0')
  expect(formatFigmaAngle(-45.256)).toBe('-45.26')
  expect(formatFigmaAngle(15.254)).toBe('15.25')
  expect(formatFigmaAngle(-0.004)).toBe('0')
  expect(formatFigmaAngle(190)).toBe('-170')
  expect(formatFigmaAngle(-190)).toBe('170')
  expect(formatFigmaAngle(180)).toBe('180')
  expect(formatFigmaAngle(-180)).toBe('180')
})

test('flips and rotation are independent: a mirrored layer keeps its angle and typing 0 does not flip it again', () => {
  const horizontal = node('rectangle', 50, 50, 100, 100)
  horizontal.transform = [-1, 0, 0, 1, 150, 50]
  expect(decomposeLayerMatrix(horizontal.transform)).toEqual({ rotation: 0, flipH: true, flipV: false })
  expect(figmaRotationDegrees(horizontal.transform)).toBe(0)
  rotateNode(horizontal, 0)
  expect(horizontal.transform).toEqual([-1, 0, 0, 1, 150, 50])
  rotateNode(horizontal, 90)
  const turned = decomposeLayerMatrix(horizontal.transform)
  expect(turned.flipH).toBe(true)
  expect(turned.rotation).toBeCloseTo(90, 8)
  expect(formatFigmaAngle(turned.rotation)).toBe('90')
  const vertical = node('rectangle', 50, 50, 100, 100)
  vertical.transform = [1, 0, 0, -1, 50, 150]
  expect(decomposeLayerMatrix(vertical.transform)).toEqual({ rotation: 0, flipH: false, flipV: true })
  rotateNode(vertical, 0)
  expect(vertical.transform).toEqual([1, 0, 0, -1, 50, 150])
  // A float half turn from atan2 stays a half turn, not a mirrored zero.
  expect(figmaRotationDegrees([-1, 0, 0, -1, 0, 0])).toBe(-180)
  expect(formatFigmaAngle(figmaRotationDegrees([-1, 0, 0, -1, 0, 0]))).toBe('180')
})

test('shift-snap corrects the layer angle, not the parent, onto 15 degree steps', () => {
  const frame = node('frame', 0, 0, 400, 300), child = node('rectangle', 40, 50, 80, 40)
  rotateNode(frame, 20)
  const world = multiply(frame.transform, child.transform)
  const center = apply(world, { x: 40, y: 20 })
  const delta = around(center, rotate(12))
  const unsnapped = multiply(inverse(frame.transform), multiply(delta, world))
  expect(figmaRotationDegrees(unsnapped)).toBeCloseTo(12, 5)
  const snapped = snapRotationDelta(frame.transform, world, delta, center)
  const local = multiply(inverse(frame.transform), multiply(snapped, world))
  expect(figmaRotationDegrees(local)).toBeCloseTo(15, 5)
  expect(formatFigmaAngle(figmaRotationDegrees(local))).toBe('15')
  expect(apply(multiply(snapped, world), { x: 40, y: 20 }).x).toBeCloseTo(center.x, 6)
  expect(apply(multiply(snapped, world), { x: 40, y: 20 }).y).toBeCloseTo(center.y, 6)
})

test('a canvas rotation publishes the formatted angle before the document preview', () => {
  const doc = blank(), rect = node('rectangle', 0, 0, 30, 20)
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = new Editor(doc)
  try {
    editor.select([rect.id])
    const before = editor.state.doc
    let notices = 0
    const stop = editor.subscribeLiveRotation(() => { notices += 1 })
    const live = {
      session: editor.sessionGeneration, page: editor.state.page, documentId: editor.state.doc.id,
      textById: { [rect.id]: '-12.5' },
    }
    editor.setLiveRotation(live)
    editor.setLiveRotation({ ...live, textById: { [rect.id]: '-12.5' } })
    expect(notices).toBe(1)
    expect(editor.liveRotation?.textById[rect.id]).toBe('-12.5')
    expect(editor.state.doc).toBe(before)
    editor.setLiveRotation(null)
    expect(editor.liveRotation).toBeNull()
    expect(notices).toBe(2)
    stop()
  } finally { editor.dispose() }
})

test('constraint clicks match the Figma diagram, including shift for both edges', () => {
  expect(nextConstraint('start', 'end', false)).toBe('end')
  expect(nextConstraint('start', 'end', true)).toBe('stretch')
  expect(nextConstraint('stretch', 'start', true)).toBe('end')
  expect(nextConstraint('stretch', 'end', false)).toBe('end')
  expect(nextConstraint('scale', 'start', false)).toBe('start')
  expect(nextConstraint('center', 'center', false)).toBe('center')
})

test('#5406 shift-snap under a mirrored parent lands the local angle on a 15° step', () => {
  const parent = node('frame', 0, 0, 400, 300)
  parent.transform = [-1, 0, 0, 1, 400, 0]
  const child = node('rectangle', 40, 50, 80, 40)
  const worldStart = multiply(parent.transform, child.transform)
  const center = apply(worldStart, { x: 40, y: 20 })
  const delta = around(center, rotate(10))
  const localBefore = multiply(inverse(parent.transform), multiply(delta, worldStart))
  expect(figmaRotationDegrees(localBefore)).toBeCloseTo(-10, 6)
  const snapped = snapRotationDelta(parent.transform, worldStart, delta, center)
  const localAfter = multiply(inverse(parent.transform), multiply(snapped, worldStart))
  expect(figmaRotationDegrees(localAfter)).toBeCloseTo(-15, 6)
  expect(apply(multiply(snapped, worldStart), { x: 40, y: 20 }).x).toBeCloseTo(center.x, 6)
  expect(apply(multiply(snapped, worldStart), { x: 40, y: 20 }).y).toBeCloseTo(center.y, 6)
})

test('#5406 Rotate 90° uses the rotated layer rotation-frame center, not the world AABB center', async () => {
  const doc = blank('Rotate 90 pivot')
  const triangle = node('vector', 100, 100, 100, 100)
  triangle.vectorGeometry = {
    fillRule: 'nonzero', fill: [
      { move: [0, 0] }, { line: [100, 0] }, { line: [0, 100] }, 'close',
    ],
  }
  triangle.transform = around({ x: 100, y: 100 }, rotate(30))
  doc.nodes[triangle.id] = triangle
  doc.pages[0].children = [triangle.id]
  const editor = new Editor(doc)
  try {
    editor.select([triangle.id])
    const { selectionPivotWorld, selectionRotationCenterWorld, selectionRotationFrame } = await import('./selection-pivot')
    const frame = selectionRotationFrame(editor.state.doc, editor.state.page, [triangle.id], editor.parentMap())
    const expected = selectionRotationCenterWorld(editor)!
    expect(selectionPivotWorld(editor)).toBeNull()
    const boundsCenter = editor.selectionBounds()
    const aabbCenter = { x: boundsCenter.x + boundsCenter.width / 2, y: boundsCenter.y + boundsCenter.height / 2 }
    expect(Math.hypot(expected.x - aabbCenter.x, expected.y - aabbCenter.y)).toBeGreaterThan(1)
    expect(frame.box.width).toBeCloseTo(100, 6)
    const beforeCenter = apply(triangle.transform, { x: 50, y: 50 })
    const { dispatchEditorCommand } = await import('./editor-commands')
    await dispatchEditorCommand(editor, 'rotate-90-right')
    const after = editor.state.doc.nodes[triangle.id]
    expect(apply(after.transform, { x: 50, y: 50 }).x).toBeCloseTo(beforeCenter.x, 6)
    expect(apply(after.transform, { x: 50, y: 50 }).y).toBeCloseTo(beforeCenter.y, 6)
  } finally { editor.dispose() }
})
