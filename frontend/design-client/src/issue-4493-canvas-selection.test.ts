import { afterEach, expect, test } from 'vitest'
import { canvasMarqueeSelection } from './canvas-selection-workflows'
import { Editor } from './engine'
import { kernelHitWorld } from './kernel/picking'
import { blank, node, paint } from './model'

const editors: Editor[] = []
afterEach(() => editors.splice(0).forEach(editor => editor.dispose()))
function editorFor(doc: ReturnType<typeof blank>) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

test('transparent frames do not intercept clicks or deep picks aimed at lower layers', () => {
  const doc = blank(), frame = node('frame', 0, 0, 220, 180), lower = node('rectangle', 40, 40, 120, 80)
  frame.fills = []
  frame.strokes = []
  doc.nodes = { [frame.id]: frame, [lower.id]: lower }
  doc.pages[0].children = [lower.id, frame.id]
  const editor = editorFor(doc)
  expect(kernelHitWorld(frame, { x: 80, y: 70 }, frame.transform, 1)).toBe(false)
  expect(editor.selectionHit({ x: 80, y: 70 })).toBe(lower.id)
  expect(editor.selectionHit({ x: 80, y: 70 }, true)).toBe(lower.id)
  editor.select([frame.id])
  expect(editor.selectDeeper({ x: 80, y: 70 })).toEqual({ id: lower.id, changed: true })
  // With nothing beneath, a transparent frame keeps its empty-area selection.
  expect(editor.selectionHit({ x: 5, y: 5 })).toBe(frame.id)
})

test('rounded filled frames keep true corner geometry for clicks while letting corners pass through', () => {
  const doc = blank(), frame = node('frame', 0, 0, 100, 100), lower = node('rectangle', 0, 0, 100, 100)
  frame.radii = [50, 50, 50, 50]
  frame.fills = [paint('#ffffff')]
  doc.nodes = { [frame.id]: frame, [lower.id]: lower }
  doc.pages[0].children = [lower.id, frame.id]
  const editor = editorFor(doc)
  expect(editor.selectionHit({ x: 1, y: 1 })).toBe(lower.id)
  expect(editor.selectionHit({ x: 50, y: 50 }, true)).toBe(frame.id)
})

test('marquee excludes fully clipped overflow children but selects their visible region', () => {
  const doc = blank(), frame = node('frame', 0, 0, 100, 100), overflow = node('rectangle', 150, 10, 100, 80)
  frame.clip = true
  frame.fills = []
  frame.children = [overflow.id]
  doc.nodes = { [frame.id]: frame, [overflow.id]: overflow }
  doc.pages[0].children = [frame.id]
  const editor = editorFor(doc), entries = editor.entries(), page = doc.pages[0].id
  const options = { deep: true, contained: false, additive: false, toggle: false }
  expect(canvasMarqueeSelection(doc, page, [], entries, { x: 140, y: 0, width: 120, height: 100 }, options)).toEqual([])
  expect(canvasMarqueeSelection(doc, page, [], entries, { x: 130, y: 0, width: 140, height: 100 }, { ...options, contained: true })).toEqual([])
  expect(canvasMarqueeSelection(doc, page, [frame.id], entries, { x: 140, y: 0, width: 120, height: 100 }, {
    deep: false, contained: false, additive: false, toggle: false, scope: frame.id,
  })).toEqual([])

  doc.nodes[overflow.id] = { ...overflow, transform: [1, 0, 0, 1, 80, 10] }
  const partialDoc = { ...doc, nodes: { ...doc.nodes } }
  const partialEditor = editorFor(partialDoc), partialEntries = partialEditor.entries()
  expect(canvasMarqueeSelection(partialDoc, page, [], partialEntries, { x: 85, y: 20, width: 10, height: 10 }, options))
    .toEqual([overflow.id])
})

test('marquee respects rounded ancestor clip geometry away from the frame interior', () => {
  const doc = blank(), frame = node('frame', 0, 0, 100, 100), child = node('rectangle', 0, 0, 100, 100)
  frame.clip = true
  frame.radii = [50, 50, 50, 50]
  frame.fills = []
  frame.children = [child.id]
  doc.nodes = { [frame.id]: frame, [child.id]: child }
  doc.pages[0].children = [frame.id]
  const editor = editorFor(doc), entries = editor.entries(), page = doc.pages[0].id
  const options = { deep: true, contained: false, additive: false, toggle: false }
  expect(canvasMarqueeSelection(doc, page, [], entries, { x: 0, y: 0, width: 8, height: 8 }, options)).toEqual([frame.id])
  expect(canvasMarqueeSelection(doc, page, [], entries, { x: 45, y: 45, width: 10, height: 10 }, options))
    .toEqual([child.id])
})
