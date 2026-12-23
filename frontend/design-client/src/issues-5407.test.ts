import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { canvasDropFrame, canvasMoveKeepsContainer } from './canvas-drop'
import { scene, SpatialIndex, worldMatrix, allParents, boxPoints } from './geometry'
import { canvasMarqueeSelection } from './canvas-selection-workflows'
import { canvasLayerFeedback } from './canvas-layer-feedback'
import { CanvasSceneSnapshots } from './canvas-scene-snapshots'
import { fitEditorCamera } from './editor-commands'
import { selectedChildDragIntent, selectedOwnedDragIntent } from './canvas-pointer-intent'
import { interactionPatchedDocument } from './kernel/interaction-document-source'
import { interfacePreference } from './interface-preference'
import { blank, node, stroke, type DesignDocument, type DesignNode } from './model'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})
function editorFor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}
function place(doc: DesignDocument, nodes: DesignNode[], roots: string[]) {
  doc.nodes = Object.fromEntries(nodes.map(item => [item.id, item]))
  doc.pages[0].children = roots
  return doc
}

test('#5407-1 Sketch deep-select drag keeps boolean operands and mask-group members', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('5407-1')
  doc.schemaVersion = 4
  const frame = node('frame', 0, 0, 100, 100)
  const combined = node('vector', 10, 10, 60, 60)
  combined.booleanOperation = 'union'
  const op1 = node('rectangle', 0, 0, 30, 30)
  const op2 = node('ellipse', 20, 20, 30, 30)
  combined.children = [op1.id, op2.id]
  const maskGroup = node('group', 10, 10, 50, 50)
  const maskShape = node('rectangle', 0, 0, 50, 50)
  maskShape.mask = true
  maskShape.maskType = 'shape'
  maskShape.maskChain = 'start'
  const maskedChild = node('rectangle', 0, 0, 50, 50)
  maskGroup.children = [maskShape.id, maskedChild.id]
  frame.children = [combined.id, maskGroup.id]
  place(doc, [frame, combined, op1, op2, maskGroup, maskShape, maskedChild], [frame.id])
  const editor = editorFor(doc)
  const page = editor.state.page

  const move = (id: string) => {
    const before = editor.topSelection()
    expect(before).toEqual([id])
    editor.begin('Deep move')
    expect(editor.preview({ [id]: { transform: [1, 0, 0, 1, 140, 50] } },
      { ids: [id], point: { x: 140, y: 50 }, force: true, preserveParent: false })).toBe(true)
    editor.finishCanvasMove({ x: 140, y: 50 }, true)
    editor.commit()
  }

  editor.select([op2.id])
  expect(canvasMoveKeepsContainer(editor.state.doc, op2.id, true, allParents(editor.state.doc))).toBe(true)
  move(op2.id)
  expect(allParents(editor.state.doc).get(op2.id)).toBe(combined.id)
  expect(editor.state.doc.nodes[combined.id].children).toEqual([op1.id, op2.id])

  editor.select([maskShape.id])
  expect(canvasMoveKeepsContainer(editor.state.doc, maskShape.id, true, allParents(editor.state.doc))).toBe(true)
  move(maskShape.id)
  expect(allParents(editor.state.doc).get(maskShape.id)).toBe(maskGroup.id)
  expect(editor.state.doc.nodes[maskShape.id]).toMatchObject({ mask: true, maskType: 'shape', maskChain: 'start' })
  expect(editor.state.doc.nodes[maskGroup.id].children).toEqual([maskShape.id, maskedChild.id])
  expect(page).toBeTruthy()
})

test('#5407-2 rotated child keeps frame membership at pointer edge and returns from page', () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('5407-2')
  const frame = node('frame', 0, 0, 100, 100)
  const child = node('rectangle', 10, 10, 80, 80)
  const c = Math.SQRT1_2, s = Math.SQRT1_2
  child.transform = [c, s, -s, c, 50 - 50 * c + 50 * s, 50 - 50 * s - 50 * c]
  frame.children = [child.id]
  place(doc, [frame, child], [frame.id])
  const page = doc.pages[0].id
  expect(canvasDropFrame(doc, page, [child.id], { x: -2, y: 50 }, false, undefined, { allowOversize: false })).toBe(frame.id)
  expect(canvasDropFrame(doc, page, [child.id], { x: -2, y: 50 }, false, undefined, { allowOversize: false, retainMembership: true })).toBe(frame.id)

  const detached = structuredClone(doc)
  detached.nodes[frame.id].children = []
  detached.pages[0].children = [frame.id, child.id]
  expect(canvasDropFrame(detached, page, [child.id], { x: 50, y: 50 }, false, undefined, { allowOversize: false })).toBe(frame.id)
  expect(canvasDropFrame(detached, page, [child.id], { x: 50, y: 50 }, false, undefined, { allowOversize: false, retainMembership: true })).toBe(frame.id)

  // Genuinely oversized authored dimensions still refuse frame admission.
  const huge = node('rectangle', 0, 0, 140, 140)
  detached.nodes[huge.id] = huge
  detached.pages[0].children.push(huge.id)
  expect(canvasDropFrame(detached, page, [huge.id], { x: 50, y: 50 }, false, undefined, { allowOversize: false })).toBeUndefined()
})

test('#5407-4 returning multi-frame drag restores mask, maskType and maskChain', () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('5407-4')
  const f1 = node('frame', 0, 0, 200, 200)
  const f2 = node('frame', 300, 0, 200, 200)
  const maskLeaf = node('rectangle', 20, 120, 40, 40)
  maskLeaf.mask = true
  maskLeaf.maskType = 'shape'
  maskLeaf.maskChain = 'start'
  const leaf2 = node('rectangle', 20, 120, 40, 40)
  f1.children = [maskLeaf.id]
  f2.children = [leaf2.id]
  place(doc, [f1, f2, maskLeaf, leaf2], [f1.id, f2.id])
  const editor = editorFor(doc)
  editor.select([maskLeaf.id, leaf2.id])
  const ids = [maskLeaf.id, leaf2.id]
  editor.begin('Multi-frame drag')
  expect(editor.preview({
    [maskLeaf.id]: { transform: [1, 0, 0, 1, 20, 150] },
    [leaf2.id]: { transform: [1, 0, 0, 1, 20, 150] },
  }, { ids, point: { x: 100, y: 205 }, force: false, preserveParent: false, allowOversize: false })).toBe(true)
  expect(allParents(editor.state.doc).get(maskLeaf.id)).toBe(editor.state.page)
  expect(editor.state.doc.nodes[maskLeaf.id].mask).toBe(false)
  editor.finishCanvasMove({ x: 100, y: 195 })
  editor.commit()
  expect(allParents(editor.state.doc).get(maskLeaf.id)).toBe(f1.id)
  expect(allParents(editor.state.doc).get(leaf2.id)).toBe(f2.id)
  expect(editor.state.doc.nodes[maskLeaf.id]).toMatchObject({ mask: true, maskType: 'shape', maskChain: 'start' })
  expect(editor.state.doc.nodes[leaf2.id].mask).toBe(false)
})

test('#5407-5a zoom to selection frames a mask group by its clipped visible region', () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('5407-5a')
  const group = node('group', 100, 100, 2000, 2000)
  group.name = 'MaskedGrp'
  const mask = node('rectangle', 0, 0, 20, 20)
  mask.mask = true
  mask.maskType = 'shape'
  const image = node('rectangle', 0, 0, 2000, 2000)
  group.children = [mask.id, image.id]
  place(doc, [group, mask, image], [group.id])
  const editor = editorFor(doc)
  editor.select([group.id])
  fitEditorCamera(editor, { width: 1000, height: 700 }, true, 'sketch')
  // 20x20 selection plus Sketch's 25pt world margin fits at zoom 10, not the
  // 0.294 produced by the invisible 2000x2000 overflow.
  expect(editor.state.view.zoom).toBeCloseTo(10, 5)
})

test('#5407-5b hidden active mask stays locatable and zoomable', () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('5407-5b')
  const artboard = node('frame', 0, 0, 400, 300)
  artboard.name = '117'
  const group = node('group', 50, 60, 100, 80)
  group.name = '主视觉'
  const mask = node('ellipse', 0, 0, 100, 80)
  mask.name = '椭圆 63'
  mask.mask = true
  mask.maskType = 'shape'
  mask.visible = false
  const image = node('rectangle', 0, 0, 100, 80)
  image.name = 'image.png'
  group.children = [mask.id, image.id]
  artboard.children = [group.id]
  place(doc, [artboard, group, mask, image], [artboard.id])
  const editor = editorFor(doc)
  editor.select([mask.id])
  const feedback = canvasLayerFeedback(editor.state.doc, editor.state.page, [mask.id])
  expect(feedback.ids).toEqual([mask.id])
  expect(feedback.readOnly).toBe(true)
  expect(editor.selectionBounds()).toEqual({ x: 50, y: 60, width: 100, height: 80 })
  fitEditorCamera(editor, { width: 1000, height: 700 }, true, 'sketch')
  expect(editor.state.view.zoom).toBeGreaterThan(2)
})

test('#5407-6 moving a child inside a group syncs both scene bounds and hitBounds for marquee + pose reuse', () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('5407-6')
  const group = node('group', 0, 0, 50, 50)
  const child = node('rectangle', 0, 0, 50, 50)
  group.children = [child.id]
  place(doc, [group, child], [group.id])
  const editor = editorFor(doc)
  const page = editor.state.page
  editor.update([child.id], { transform: [1, 0, 0, 1, 300, 300] })
  const entries = scene(editor.state.doc, page)
  const groupEntry = entries.find(entry => entry.id === group.id)!
  expect(groupEntry.bounds).toEqual({ x: 300, y: 300, width: 50, height: 50 })
  expect(groupEntry.hitBounds).toEqual({ x: 300, y: 300, width: 50, height: 50 })
  const index = new SpatialIndex(entries)
  const area = { x: 280, y: 280, width: 90, height: 90 }
  expect(index.query(area).map(entry => entry.id)).toContain(group.id)
  expect(canvasMarqueeSelection(editor.state.doc, page, [], index.query(area), area, {
    sketch: true, deep: false, contained: false, additive: false, toggle: false,
  })).toContain(group.id)

  // The incremental pose path must agree with a cold scene rebuild.
  const base = editor.state.doc
  const store = new CanvasSceneSnapshots()
  store.begin(editor, editor.sessionGeneration, page, true)
  const initial = store.currentScene(base, page)
  void initial.index
  const next = interactionPatchedDocument(base, { [child.id]: { transform: [1, 0, 0, 1, 420, 300] } })
  const displayed = store.displayedScene(next, page)!
  const posed = displayed.entry(group.id)!
  const cold = scene(next, page).find(entry => entry.id === group.id)!
  expect(posed).toEqual(cold)
  expect(posed.bounds).toEqual({ x: 420, y: 300, width: 50, height: 50 })
  expect(posed.hitBounds).toEqual({ x: 420, y: 300, width: 50, height: 50 })
})

test('#5407-6 boolean group pose keeps its own authored bounds instead of child-union bounds', () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('5407-6b')
  doc.schemaVersion = 4
  const group = node('vector', 10, 10, 80, 60)
  group.booleanOperation = 'union'
  const child = node('rectangle', 0, 0, 30, 30)
  group.children = [child.id]
  place(doc, [group, child], [group.id])
  const editor = editorFor(doc)
  const page = editor.state.page
  const base = editor.state.doc
  const store = new CanvasSceneSnapshots()
  store.begin(editor, editor.sessionGeneration, page, true)
  const initial = store.currentScene(base, page)
  void initial.index
  const next = interactionPatchedDocument(base, { [child.id]: { transform: [1, 0, 0, 1, 300, 300] } })
  const displayed = store.displayedScene(next, page)!
  expect(displayed.entry(group.id)).toEqual(scene(next, page).find(entry => entry.id === group.id))
})

test('#5407-6 hollow selected child keeps drag ownership over a backing sibling', () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('5407-3')
  const frame = node('frame', 0, 0, 400, 400)
  const card = node('rectangle', 40, 40, 250, 250)
  card.name = 'CardBG'
  const iconGroup = node('group', 100, 100, 100, 100)
  const hollow = node('rectangle', 0, 0, 100, 100)
  hollow.name = 'HollowIcon'
  hollow.fills = []
  hollow.strokes = [{ ...stroke('#111111', 2), width: 2 }]
  iconGroup.children = [hollow.id]
  frame.children = [card.id, iconGroup.id]
  place(doc, [frame, card, iconGroup, hollow], [frame.id])
  const editor = editorFor(doc)
  editor.select([hollow.id])
  const point = { x: 150, y: 150 }
  expect(editor.hit(point)).toBe(card.id)
  // Mirrors Canvas: the backing hit sits earlier in paint order than the selected child.
  const entries = scene(editor.state.doc, editor.state.page)
  const rank = (id: string) => entries.findIndex(entry => entry.id === id)
  expect(rank(card.id)).toBeLessThan(rank(hollow.id))
  const corners = boxPoints({ x: 100, y: 100, width: 100, height: 100 })
  const options = { deep: false, additive: false, readOnly: false }
  expect(selectedOwnedDragIntent(editor.state.doc.nodes[hollow.id], card.id, 'rectangle', corners, point, 1, options))
    .toEqual({ selection: [hollow.id], clickSelection: [card.id] })
  expect(selectedChildDragIntent(editor.state.doc.nodes[hollow.id], card.id, [frame.id, iconGroup.id],
    { inside: true, deep: false, additive: false, readOnly: false }))
    .toEqual({ selection: [hollow.id], clickSelection: [card.id] })
  // A known foreground hit still keeps normal picking rules.
  expect(selectedOwnedDragIntent(editor.state.doc.nodes[hollow.id], card.id, 'rectangle', corners, point, 1,
    { ...options, hitBehind: false })).toBeNull()
})


test('#5407-7a finishCanvasMove preserveParent rolls back a preview reparent while keeping world pose', () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('5407-7a')
  const f1 = node('frame', 0, 0, 200, 200)
  const f2 = node('frame', 300, 0, 200, 200)
  const child = node('rectangle', 20, 20, 40, 40)
  f1.children = [child.id]
  place(doc, [f1, f2, child], [f1.id, f2.id])
  const editor = editorFor(doc)
  editor.select([child.id])
  editor.begin('Space preserve parent')
  expect(editor.preview({ [child.id]: { transform: [1, 0, 0, 1, 320, 80] } },
    { ids: [child.id], point: { x: 340, y: 100 }, force: false, preserveParent: false, allowOversize: false })).toBe(true)
  expect(allParents(editor.state.doc).get(child.id)).toBe(f2.id)
  editor.finishCanvasMove({ x: 340, y: 100 }, false, false, true)
  editor.commit()
  expect(allParents(editor.state.doc).get(child.id)).toBe(f1.id)
  expect(worldMatrix(editor.state.doc, child.id).slice(4)).toEqual([320, 80])
})
