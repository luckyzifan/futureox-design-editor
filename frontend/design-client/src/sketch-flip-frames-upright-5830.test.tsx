// @vitest-environment jsdom
// Regression suite for #5830: in Sketch layout, Shift+H / Shift+V on Frame,
// Artboard and Stack containers must not write a negative-determinist mirror
// matrix into the container. Desktop Sketch keeps the container upright with a
// readable title and flips only the content: children mirror inside the
// container bounds and a stack reverses its arrangement flow. Scope: jsdom /
// Vitest with the real Editor command path; no real-GPU Electron window
// acceptance is claimed here.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { apply, bounds, boxPoints, worldMatrix } from './geometry'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, node, paint, type DesignDocument, type Matrix } from './model'

const editors: Editor[] = []

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
})

afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  localStorage.clear()
  vi.restoreAllMocks()
})

function makeEditor(doc = blank('Sketch Flip 5830')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

const det = (m: Matrix) => m[0] * m[3] - m[1] * m[2]

function worldBox(doc: DesignDocument, id: string) {
  const item = doc.nodes[id]
  return bounds(boxPoints({ x: 0, y: 0, width: item.width, height: item.height }).map(p => apply(worldMatrix(doc, id), p)))
}

/** An artboard named like the Wave 23B repro with a child rectangle. */
function artboardFixture() {
  const doc = blank('SketchFrameTitle')
  const frame = node('frame', 100, 140, 300, 200)
  frame.name = 'SketchFrameTitle'
  const rect = node('rectangle', 20, 30, 80, 40)
  rect.name = 'ChildRect'
  rect.fills = [paint('#ff0000')]
  frame.children = [rect.id]
  doc.nodes[frame.id] = frame
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [frame.id]
  return { doc, frame, rect }
}

test('#5830.1 Sketch Shift+H on an artboard keeps the container upright and mirrors only the child', async () => {
  const { doc, frame, rect } = artboardFixture()
  const editor = makeEditor(doc)
  const before = editor.state.doc
  editor.select([frame.id])

  await dispatchEditorCommand(editor, 'flip-horizontal')

  // 1. The artboard keeps a positive-determinant, untranslated orientation:
  // the canvas frame title under chromeEntry.matrix stays readable.
  const afterFrame = editor.state.doc.nodes[frame.id]
  expect(det(afterFrame.transform)).toBeGreaterThan(0)
  expect(afterFrame.transform).toEqual([1, 0, 0, 1, 100, 140])

  // 2. The child mirrors horizontally inside the frame bounds.
  const box = worldBox(editor.state.doc, rect.id)
  expect(box.x).toBeCloseTo(300, 6)
  expect(box.y).toBeCloseTo(170, 6)
  expect(box.width).toBeCloseTo(80, 6)
  expect(box.height).toBeCloseTo(40, 6)

  // 3. Involution: a second Shift+H restores the original document.
  editor.select([frame.id])
  await dispatchEditorCommand(editor, 'flip-horizontal')
  expect(editor.state.doc.nodes[frame.id].transform).toEqual([1, 0, 0, 1, 100, 140])
  expect(worldBox(editor.state.doc, rect.id).x).toBeCloseTo(120, 6)
  editor.undo()
  editor.undo()
  expect(editor.state.doc).toEqual(before)
})

test('#5830.2 Sketch Shift+V on an artboard keeps the container upright and mirrors only the child', async () => {
  const { doc, frame, rect } = artboardFixture()
  const editor = makeEditor(doc)
  editor.select([frame.id])

  await dispatchEditorCommand(editor, 'flip-vertical')

  const afterFrame = editor.state.doc.nodes[frame.id]
  expect(det(afterFrame.transform)).toBeGreaterThan(0)
  expect(afterFrame.transform).toEqual([1, 0, 0, 1, 100, 140])
  const box = worldBox(editor.state.doc, rect.id)
  expect(box.x).toBeCloseTo(120, 6)
  expect(box.y).toBeCloseTo(270, 6)
})

test('#5830.3 Sketch Shift+H on a stack reverses the arrangement flow instead of mirroring the whole stack', async () => {
  const doc = blank('SketchStack')
  const stack = node('frame', 0, 0, 220, 60)
  stack.name = 'Stack'
  stack.layout = defaultLayout()
  const a = node('rectangle', 16, 16, 40, 28)
  const b = node('rectangle', 68, 16, 40, 28)
  stack.children = [a.id, b.id]
  doc.nodes[stack.id] = stack
  doc.nodes[a.id] = a
  doc.nodes[b.id] = b
  doc.pages[0].children = [stack.id]
  const editor = makeEditor(doc)
  editor.select([stack.id])

  await dispatchEditorCommand(editor, 'flip-horizontal')

  const after = editor.state.doc.nodes[stack.id]
  expect(det(after.transform)).toBeGreaterThan(0)
  // The flow carries the reflection; the container matrix stays upright.
  expect(after.layout?.reverseFlow).toBe(true)
})

test('#5830.4 Sketch standalone shapes still flip with a mirrored matrix', async () => {
  const doc = blank('SketchShapeFlip')
  const solo = node('rectangle', 50, 50, 100, 60)
  doc.nodes[solo.id] = solo
  doc.pages[0].children = [solo.id]
  const editor = makeEditor(doc)
  editor.select([solo.id])

  await dispatchEditorCommand(editor, 'flip-horizontal')

  expect(det(editor.state.doc.nodes[solo.id].transform)).toBeLessThan(0)
})

test('#5830.5 Sketch multi-frame flip keeps every frame upright', async () => {
  const doc = blank('SketchTwoFrames')
  const frameA = node('frame', 0, 0, 100, 80)
  frameA.name = 'FrameA'
  const frameB = node('frame', 140, 0, 100, 80)
  frameB.name = 'FrameB'
  doc.nodes[frameA.id] = frameA
  doc.nodes[frameB.id] = frameB
  doc.pages[0].children = [frameA.id, frameB.id]
  const editor = makeEditor(doc)
  editor.select([frameA.id, frameB.id])

  await dispatchEditorCommand(editor, 'flip-horizontal')

  expect(det(editor.state.doc.nodes[frameA.id].transform)).toBeGreaterThan(0)
  expect(det(editor.state.doc.nodes[frameB.id].transform)).toBeGreaterThan(0)
  // Each frame stays centred where the reflection put it.
  const boxA = worldBox(editor.state.doc, frameA.id)
  expect(boxA.x).toBeCloseTo(140, 6)
  const boxB = worldBox(editor.state.doc, frameB.id)
  expect(boxB.x).toBeCloseTo(0, 6)
})
