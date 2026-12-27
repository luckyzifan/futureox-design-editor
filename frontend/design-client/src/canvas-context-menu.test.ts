import { parseDocumentJson } from './document-compact-json'
import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node, paint, stroke, uid, type DesignDocument } from './model'
import { allParents, multiply, translate, worldMatrix } from './geometry'
import { canvasContextItems, canvasMenuItems, clampContextMenu, moveToPageIndex, pluginsMenuIndex, sketchSelectionCommands } from './canvas-menu-model'
import { interfacePreference } from './interface-preference'
import { dispatchEditorCommand, type EditorCommand } from './editor-commands'
import { createClip } from './animation'
import { VectorEngine, geometry_json } from './generated/design-kernel/design_kernel'
import { prepareDocumentForEditing } from './kernel/picking'
import { alignmentAvailability, alignmentCommandIds } from './alignment-availability'
import { operationStatusText } from './operation-status-messages'

afterEach(() => vi.unstubAllGlobals())

test('Figma Frame selection and native unframe preserve world transforms with one undo each', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  const { editor, parent, a, b } = rotatedFixture(), before = editor.state.doc
  const worlds = [a.id, b.id].map(id => worldMatrix(before, id))
  await dispatchEditorCommand(editor, 'frame-selection')
  const id = editor.state.selection[0], frame = editor.state.doc.nodes[id]
  expect(frame.kind).toBe('frame'); expect(frame.fills).toEqual([]); expect(frame.clip).toBe(true)
  expect(allParents(editor.state.doc).get(id)).toBe(parent.id)
  for (const [index, child] of [a.id, b.id].entries()) worldMatrix(editor.state.doc, child).forEach((v, i) => expect(v).toBeCloseTo(worlds[index][i], 10))
  const wrapped = editor.state.doc
  await dispatchEditorCommand(editor, 'ungroup')
  expect(editor.state.doc.nodes[id]).toBeUndefined()
  for (const [index, child] of [a.id, b.id].entries()) worldMatrix(editor.state.doc, child).forEach((v, i) => expect(v).toBeCloseTo(worlds[index][i], 10))
  editor.undo(); expect(editor.state.doc).toEqual(wrapped)
  editor.undo(); expect(editor.state.doc).toEqual(before); editor.dispose()
})
function canvasPixels(document: DesignDocument, points: readonly [number, number][]) {
  const renderer = new VectorEngine()
  try {
    renderer.load_document(JSON.stringify(document))
    const width = 80
    const frame = renderer.render_rgba(JSON.stringify({
      pageId: document.pages[0].id, width, height: 48, view: { x: 0, y: 0, zoom: 1 },
      transparent: true, grid: false, rasterProfile: 'figma',
    }))
    return points.map(([x, y]) => Array.from(frame.slice(4 * (y * width + x), 4 * (y * width + x + 1))))
  } finally { renderer.free() }
}

function maskCommandFixture() {
  const doc = blank(), behind = node('rectangle', 0, 0, 28, 16)
  const mask = node('rectangle', 8, 4, 8, 8)
  const selected = node('rectangle', 0, 0, 28, 16)
  const unselected = node('rectangle', 0, 0, 28, 16)
  behind.fills = [paint('#ff0000')]
  mask.fills = [paint('#ffffff')]
  selected.fills = [paint('#0000ff')]
  unselected.fills = [paint('#00ff00')]
  doc.nodes = Object.fromEntries([behind, mask, selected, unselected].map(layer => [layer.id, layer]))
  doc.pages[0].children = [behind.id, mask.id, selected.id, unselected.id]
  return { doc, mask, selected, unselected }
}

test('Figma wraps one selected layer in a Mask group and removes the wrapper as one undo step', async () => {
  const previous = interfacePreference.getSnapshot().uiMode
  interfacePreference.set({ uiMode: 'figma' })
  const { doc, mask } = maskCommandFixture()
  const editor = new Editor(doc)
  try {
    editor.select([mask.id])
    const before = editor.authoredDocument
    const item = canvasMenuItems(editor).find(item => item.command === 'mask-selection')!
    expect(item.disabled).toBe(false)
    await dispatchEditorCommand(editor, 'mask-selection')
    const after = editor.authoredDocument
    const groupId = allParents(after).get(mask.id)!
    const group = after.nodes[groupId]
    expect(group).toMatchObject({ kind: 'group', children: [mask.id] })
    expect(group.name).toMatch(/蒙版组|Mask group/)
    expect(after.nodes[mask.id]).toMatchObject({ mask: true, maskType: 'alpha', maskChain: 'start' })
    expect(after.pages[0].children).toEqual([before.pages[0].children[0], groupId, ...before.pages[0].children.slice(2)])
    expect(Object.keys(after.nodes)).toHaveLength(Object.keys(before.nodes).length + 1)
    expect(canvasPixels(after, [[2, 2], [12, 8]])).toEqual([[0, 255, 0, 255], [0, 255, 0, 255]])
    expect(editor.state.selection).toEqual([mask.id])
    expect(canvasMenuItems(editor).find(item => item.command === 'mask-selection')?.label).toMatch(/移除蒙版|Remove mask/)
    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
    expect(editor.canUndo).toBe(false)
    editor.redo()
    await dispatchEditorCommand(editor, 'mask-selection')
    expect(editor.authoredDocument.nodes[groupId]).toBeUndefined()
    expect(editor.authoredDocument.nodes[mask.id].mask).toBe(false)
    expect(editor.authoredDocument.nodes[mask.id].maskChain).toBeUndefined()
    expect(editor.state.selection).toEqual([mask.id])
    expect(canvasPixels(editor.authoredDocument, [[2, 2], [12, 8]])).toEqual([[0, 255, 0, 255], [0, 255, 0, 255]])
  } finally {
    editor.dispose()
    interfacePreference.set({ uiMode: previous })
  }
})

test('Figma wraps a multi-selection in a Mask group without clipping unselected siblings', async () => {
  const previous = interfacePreference.getSnapshot().uiMode
  interfacePreference.set({ uiMode: 'figma' })
  const { doc, mask, selected, unselected } = maskCommandFixture()
  const editor = new Editor(doc)
  try {
    editor.select([selected.id, mask.id])
    const before = editor.authoredDocument
    const change = vi.spyOn(editor, 'change')
    await dispatchEditorCommand(editor, 'mask-selection')
    const after = editor.authoredDocument
    expect(change).toHaveBeenCalledTimes(1)
    const groupId = allParents(after).get(mask.id)!
    expect(groupId).toBe(allParents(after).get(selected.id))
    expect(after.nodes[groupId]).toMatchObject({ kind: 'group', children: [mask.id, selected.id] })
    expect(after.nodes[groupId].name).toMatch(/蒙版组|Mask group/)
    expect(after.pages[0].children).toEqual([before.pages[0].children[0], groupId, unselected.id])
    expect(after.nodes[mask.id]).toMatchObject({ mask: true, maskType: 'alpha', maskChain: 'start' })
    expect(after.nodes[selected.id].mask).toBe(false)
    expect(after.nodes[unselected.id]).toEqual(before.nodes[unselected.id])
    expect(canvasPixels(after, [[2, 2], [12, 8]])).toEqual([[0, 255, 0, 255], [0, 255, 0, 255]])
    expect(editor.state.selection).toEqual([groupId])
    // ⇧⌘G releases the mask child without leaving orphan mask metadata.
    editor.select([groupId])
    editor.ungroup()
    expect(editor.authoredDocument.nodes[mask.id]).toMatchObject({ mask: false })
    expect(editor.authoredDocument.nodes[mask.id].maskType).toBeUndefined()
    expect(editor.authoredDocument.nodes[mask.id].maskChain).toBeUndefined()
    expect(editor.authoredDocument.nodes[unselected.id]).toEqual(before.nodes[unselected.id])
    editor.undo()
    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
    expect(editor.canUndo).toBe(false)
  } finally {
    editor.dispose()
    interfacePreference.set({ uiMode: previous })
  }
})

test('Sketch still groups only the selected objects for a multi-layer mask', async () => {
  const previous = interfacePreference.getSnapshot().uiMode
  interfacePreference.set({ uiMode: 'sketch' })
  const { doc, mask, selected, unselected } = maskCommandFixture()
  const editor = new Editor(doc)
  try {
    editor.select([selected.id, mask.id])
    await dispatchEditorCommand(editor, 'mask-selection')
    const after = editor.authoredDocument
    const wrapper = after.nodes[editor.state.selection[0]]
    expect(wrapper.children).toEqual([mask.id, selected.id])
    expect(after.nodes[mask.id].mask).toBe(true)
    expect(after.nodes[mask.id].maskChain).toBeUndefined()
    expect(after.pages[0].children.at(-1)).toBe(unselected.id)
    expect(canvasPixels(after, [[2, 2], [12, 8]])).toEqual([[0, 255, 0, 255], [0, 255, 0, 255]])
    editor.undo()
    expect(editor.authoredDocument.nodes[mask.id].mask).toBe(false)
    expect(editor.canUndo).toBe(false)
  } finally {
    editor.dispose()
    interfacePreference.set({ uiMode: previous })
  }
})

test.each(['figma', 'sketch'] as const)('%s Group keeps the selected children in order and places the wrapper at the expected slot', async uiMode => {
  const previous = interfacePreference.getSnapshot()
  interfacePreference.set({ uiMode })
  const document = blank('group slots')
  const a = node('rectangle', 8, 8, 20, 18), b = node('rectangle', 0, 0, 56, 40)
  const c = node('rectangle', 34, 8, 16, 18), d = node('rectangle', 56, 8, 16, 18)
  const layers = [a, b, c, d]
  layers.forEach((layer, index) => { layer.fills = [paint(['#ff0000', '#0000ff', '#ff0000', '#ffff00'][index])] })
  document.nodes = Object.fromEntries(layers.map(layer => [layer.id, layer]))
  document.pages[0].children = layers.map(layer => layer.id)
  const editor = new Editor(document)
  try {
    editor.select([c.id, a.id])
    const before = editor.state.doc
    const points: [number, number][] = [[12, 12], [38, 12], [60, 12]]
    const blue = [0, 0, 255, 255], red = [255, 0, 0, 255], yellow = [255, 255, 0, 255]
    expect(canvasPixels(before, points)).toEqual([blue, red, yellow])
    await dispatchEditorCommand(editor, 'group')
    const after = editor.state.doc, [group] = editor.state.selection
    expect(after.pages[0].children).toEqual(uiMode === 'figma' ? [b.id, group, d.id] : [group, b.id, d.id])
    expect(after.nodes[group].children).toEqual([a.id, c.id])
    expect(after.nodes[group].clip).toBe(false)
    for (const { id } of [a, c]) expect(worldMatrix(after, id)).toEqual(worldMatrix(before, id))
    expect(canvasPixels(after, points)).toEqual(uiMode === 'figma' ? [red, red, yellow] : [blue, blue, yellow])
    editor.undo()
    expect(editor.state.doc).toEqual(before)
    expect(editor.canUndo).toBe(false)
    editor.redo()
    expect(editor.state.doc).toEqual(after)
  } finally {
    editor.dispose()
    interfacePreference.set(previous)
  }
})

test.each(['figma', 'sketch'] as const)('%s Flatten matches the expected front or back slot without changing the source name', async uiMode => {
  const previous = interfacePreference.getSnapshot()
  interfacePreference.set({ uiMode })
  const document = blank('flatten slots')
  const a = node('rectangle', 8, 8, 30, 18), b = node('rectangle', 0, 0, 56, 40), c = node('rectangle', 26, 8, 24, 18)
  a.name = 'A'; b.name = 'B'; c.name = 'C'
  const layers = [a, b, c]
  layers.forEach((layer, index) => { layer.fills = [paint(index === 1 ? '#0000ff' : '#ff0000')] })
  document.nodes = Object.fromEntries(layers.map(layer => [layer.id, layer]))
  document.pages[0].children = layers.map(layer => layer.id)
  const editor = new Editor(document)
  Object.assign(editor, { runGeometry: async (payload: unknown) => JSON.parse(geometry_json(JSON.stringify(payload))) })
  try {
    editor.select([c.id, a.id])
    const before = editor.state.doc
    await dispatchEditorCommand(editor, 'flatten')
    const after = editor.state.doc, [vector] = editor.state.selection
    expect(after.nodes[vector]).toMatchObject({ kind: 'vector', name: 'C' })
    expect(after.pages[0].children).toEqual(uiMode === 'figma' ? [b.id, vector] : [vector, b.id])
    expect(canvasPixels(after, [[12, 12]])).toEqual([uiMode === 'figma' ? [255, 0, 0, 255] : [0, 0, 255, 255]])
    editor.undo()
    expect(editor.state.doc).toEqual(before)
    expect(editor.canUndo).toBe(false)
    editor.redo()
    expect(editor.state.doc).toEqual(after)
  } finally {
    editor.dispose()
    interfacePreference.set(previous)
  }
})

test.each(['figma', 'sketch'] as const)('%s Frame selection controls newly overflowing pixels after resize', async uiMode => {
  const previous = interfacePreference.getSnapshot()
  interfacePreference.set({ uiMode })
  const document = blank('frame clipping')
  const child = node('rectangle', 8, 2, 22, 8)
  child.fills = [paint('#ff0000')]
  document.nodes[child.id] = child
  document.pages[0].children = [child.id]
  const editor = new Editor(document)
  try {
    editor.select([child.id])
    const before = editor.state.doc
    await dispatchEditorCommand(editor, 'frame-selection')
    const [frame] = editor.state.selection, wrapped = editor.state.doc
    expect(wrapped.nodes[frame]).toMatchObject({ kind: 'frame', clip: uiMode === 'figma', blend: 'pass-through', fills: [] })
    editor.change('Shrink frame', draft => { draft.nodes[frame].width = 16 })
    const shrunk = editor.state.doc, red = [255, 0, 0, 255]
    const points: [number, number][] = [[12, 6], [24, 6]]
    expect(worldMatrix(shrunk, child.id)).toEqual(worldMatrix(before, child.id))
    expect(canvasPixels(shrunk, points)).toEqual([red, uiMode === 'figma' ? [0, 0, 0, 0] : red])
    editor.undo()
    expect(editor.state.doc).toEqual(wrapped)
    expect(canvasPixels(editor.state.doc, points)).toEqual([red, red])
    editor.undo()
    expect(editor.state.doc).toEqual(before)
    expect(editor.canUndo).toBe(false)
  } finally {
    editor.dispose()
    interfacePreference.set(previous)
  }
})

test('Move to page keeps world placement, invalid targets are no-ops, and Undo restores source hierarchy', async () => {
  const previous = interfacePreference.getSnapshot()
  interfacePreference.set({ uiMode: 'figma' })
  const { editor, a, b } = rotatedFixture(), targetPage = uid()
  try {
    editor.change('add page', d => { d.pages.push({ id: targetPage, name: 'Target', background: '#ffffff', children: [] }) })
    const before = editor.state.doc, worlds = [a.id, b.id].map(id => worldMatrix(before, id))
    const sourcePage = editor.state.page
    await dispatchEditorCommand(editor, 'move-to-page', { pageId: 'missing' })
    await dispatchEditorCommand(editor, 'move-to-page', { pageId: sourcePage })
    expect(editor.state.doc).toBe(before)
    expect(editor.state.messagePresentation).toBeUndefined()
    await dispatchEditorCommand(editor, 'move-to-page', { pageId: targetPage })
    expect(editor.state.page).toBe(sourcePage)
    expect(editor.state.selection).toEqual([])
    expect(editor.state.doc.pages.find(p => p.id === targetPage)!.children).toEqual([a.id, b.id])
    expect(operationStatusText(editor.state.message, editor.state.messagePresentation, 'en')).toBe('2 layers moved to Target')
    for (const [index, id] of [a.id, b.id].entries()) worldMatrix(editor.state.doc, id).forEach((v, i) => expect(v).toBeCloseTo(worlds[index][i], 10))
    editor.undo()
    expect(editor.state.doc).toEqual(before)
    expect(editor.state.messagePresentation).toBeUndefined()

    editor.select([a.id])
    editor.setMutationRestriction('Read only')
    await dispatchEditorCommand(editor, 'move-to-page', { pageId: targetPage })
    expect(editor.state.doc).toEqual(before)
    expect(editor.state.messagePresentation).toBeUndefined()
    expect(editor.state.selection).toEqual([a.id])
    editor.setMutationRestriction(undefined)
    await dispatchEditorCommand(editor, 'move-to-page', { pageId: targetPage })
    expect(operationStatusText(editor.state.message, editor.state.messagePresentation, 'en')).toBe(`${a.name} moved to Target`)
    expect(editor.state.message).toBe(`已将 ${a.name} 移动到 Target`)
  } finally {
    editor.dispose()
    interfacePreference.set(previous)
  }
})
test('Context auto layout, remove layout, component and mask dispatch to native document operations', async () => {
  for (const command of ['auto-layout', 'create-component', 'mask-selection'] as const) {
    const { editor, parent, a, b } = rotatedFixture(), before = editor.state.doc
    await dispatchEditorCommand(editor, command)
    const root = editor.state.doc.nodes[editor.state.selection[0]]
    if (command === 'auto-layout') { expect(root.layout?.mode).toBe('vertical'); await dispatchEditorCommand(editor, 'remove-auto-layout'); expect(editor.state.doc.nodes[root.id].layout).toBeUndefined(); editor.undo() }
    if (command === 'create-component') expect(root.component).toBeDefined()
    if (command === 'mask-selection') {
      const groupId = allParents(editor.state.doc).get(a.id)!
      expect(groupId).toBe(allParents(editor.state.doc).get(b.id))
      expect(editor.state.doc.nodes[a.id]).toMatchObject({ mask: true, maskType: 'alpha', maskChain: 'start' })
      expect(editor.state.doc.nodes[parent.id].children).toEqual([groupId])
      expect(editor.state.doc.nodes[groupId].children).toEqual([a.id, b.id])
      expect(editor.state.selection).toEqual([groupId])
    }
    editor.undo(); expect(editor.state.doc).toEqual(before); editor.dispose()
  }
})
function rotatedFixture() {
  const document = blank('context placement'), parent = node('frame', 0, 0, 400, 400)
  parent.transform = [0.8, 0.6, -0.4, 1.2, 140, -60]
  const a = node('rectangle', -20, 10, 80, 50), b = node('ellipse', 100, 80, 40, 60)
  parent.children = [a.id, b.id]
  document.nodes = { [parent.id]: parent, [a.id]: a, [b.id]: b }; document.pages[0].children = [parent.id]
  const editor = new Editor(document); editor.select([a.id, b.id])
  return { editor, parent, a, b }
}
function animationHistoryShape(document: DesignDocument) {
  const value = structuredClone(document)
  // Rust's Option field in animation keyframe paints roundtrips omitted image
  // as null. Compare every authored field, normalizing only that absent value.
  for (const clip of value.animations || []) for (const track of clip.tracks) for (const key of track.keyframes)
    for (const paint of [...key.value.fills, ...key.value.strokes.map((stroke) => stroke.paint)])
      if (paint.image == null) delete paint.image
  return value
}

test('Paste here uses the selection top-left in world space, at negative coordinates, as one page-level undo', () => {
  const { editor, parent, a, b } = rotatedFixture(), before = editor.state.doc
  const box = editor.selectionBounds()!, at = { x: -450, y: -240 }, delta = { x: at.x - box.x, y: at.y - box.y }
  const originals = [a.id, b.id].map((id) => worldMatrix(before, id))
  editor.copy(); editor.paste(false, at)
  const selected = editor.state.selection, result = editor.selectionBounds()!, parents = allParents(editor.state.doc)
  expect(result.x).toBeCloseTo(at.x, 10); expect(result.y).toBeCloseTo(at.y, 10)
  selected.forEach((id, index) => {
    expect(parents.get(id)).toBe(editor.state.page)
    expect(parents.get(id)).not.toBe(parent.id)
    worldMatrix(editor.state.doc, id).forEach((value, component) => expect(value).toBeCloseTo(multiply(translate(delta.x, delta.y), originals[index])[component], 10))
  })
  editor.undo(); expect(editor.state.doc).toEqual(before)
  editor.dispose()
})

test('Paste here preserves nested animation world frames with independent x/y offsets and one undo', () => {
  const fixture = rotatedFixture(), document = structuredClone(fixture.editor.state.doc)
  fixture.editor.dispose()
  document.animations = [createClip(document, document.pages[0].id, [fixture.a.id])]
  const clip = document.animations[0]
  clip.tracks[0].keyframes[1].value.transform = [0.9, 0.3, -0.3, 0.9, 75, -25]
  const editor = new Editor(prepareDocumentForEditing(document)); editor.select([fixture.a.id])
  const before = editor.state.doc, box = editor.selectionBounds()!, at = { x: -230, y: 460 }
  const delta = translate(at.x - box.x, at.y - box.y)
  editor.copy(); editor.paste(false, at)
  const wrapperId = editor.state.selection[0], pasted = editor.state.doc, imported = pasted.animations!.find((value) => value.id !== clip.id)!
  const wrapper = pasted.nodes[wrapperId]
  expect(wrapper.kind).toBe('group')
  expect(allParents(pasted).get(wrapperId)).toBe(pasted.pages[0].id)
  const animatedId = imported.tracks[0].nodeId
  expect(wrapper.children).toEqual([animatedId])
  expect(allParents(pasted).get(animatedId)).toBe(wrapperId)
  const kernel = new VectorEngine()
  try {
    for (const timeMs of [0, 173, 500, 1000]) {
      const source = parseDocumentJson(kernel.animation_document(JSON.stringify(before), JSON.stringify({ clipId: clip.id, timeMs })))
      const target = parseDocumentJson(kernel.animation_document(JSON.stringify(pasted), JSON.stringify({ clipId: imported.id, timeMs })))
      const expected = multiply(delta, worldMatrix(source, fixture.a.id)), actual = worldMatrix(target, animatedId)
      actual.forEach((value, index) => expect(value).toBeCloseTo(expected[index], 10))
    }
  } finally { kernel.free() }
  editor.undo(); expect(animationHistoryShape(editor.state.doc)).toEqual(animationHistoryShape(before))
  editor.dispose()
})

test('Paste here into a translated frame preserves animated world poses even with zero paste offset', () => {
  const doc = blank(), shape = node('rectangle', 120, 100, 20, 30), frame = node('frame', 100, 80, 200, 150)
  doc.pages[0].children = [shape.id, frame.id]
  doc.nodes = { [shape.id]: shape, [frame.id]: frame }
  doc.animations = [createClip(doc, doc.pages[0].id, [shape.id])]
  const clip = doc.animations[0]
  clip.tracks[0].keyframes[1].value.transform = [0, 1, -1, 0, 180, 135]
  const editor = new Editor(prepareDocumentForEditing(doc)), kernel = new VectorEngine()
  try {
    editor.select([shape.id]); editor.copy()
    const before = editor.state.doc
    editor.paste(false, { x: 120, y: 100 })
    const after = editor.state.doc, wrapperId = editor.state.selection[0]
    const wrapper = after.nodes[wrapperId]
    expect(wrapper.kind).toBe('group')
    expect(after.nodes[frame.id].children).toContain(wrapperId)
    expect(allParents(after).get(wrapperId)).toBe(frame.id)
    const copiedClip = after.animations!.find(c => c.id !== clip.id)!
    const animatedId = copiedClip.tracks[0].nodeId
    expect(wrapper.children).toEqual([animatedId])
    expect(allParents(after).get(animatedId)).toBe(wrapperId)
    for (const timeMs of [0, 173, 500, 1000]) {
      const source = parseDocumentJson(kernel.animation_document(JSON.stringify(before), JSON.stringify({ clipId: clip.id, timeMs })))
      const copy = parseDocumentJson(kernel.animation_document(JSON.stringify(after), JSON.stringify({ clipId: copiedClip.id, timeMs })))
      expect(worldMatrix(copy, animatedId)).toEqual(worldMatrix(source, shape.id))
    }
    editor.undo()
    expect(animationHistoryShape(editor.state.doc)).toEqual(animationHistoryShape(before))
  } finally { kernel.free(); editor.dispose() }
})

test('ordinary Figma Duplicate steps 10px; Sketch top-level layers still step and nested ordinary layers stay in place', () => {
  interfacePreference.set({ uiMode: 'figma' })
  const { editor, a, parent } = rotatedFixture()
  editor.select([a.id]); const before = worldMatrix(editor.state.doc, a.id)
  editor.duplicate(); const copied = worldMatrix(editor.state.doc, editor.state.selection[0])
  expect(copied[4] - before[4]).toBeCloseTo(10, 8)
  expect(copied[5] - before[5]).toBeCloseTo(10, 8)
  editor.undo()
  interfacePreference.set({ uiMode: 'sketch' })
  editor.select([parent.id]); const parentBefore = worldMatrix(editor.state.doc, parent.id)
  editor.duplicate()
  expect(editor.state.doc.nodes[editor.state.selection[0]].name).toBe('画板 2')
  const stepped = worldMatrix(editor.state.doc, editor.state.selection[0])
  expect(stepped[4] - parentBefore[4]).toBeCloseTo(10, 8)
  expect(stepped[5] - parentBefore[5]).toBeCloseTo(10, 8)
  editor.undo()
  editor.select([a.id]); editor.duplicate()
  const nested = worldMatrix(editor.state.doc, editor.state.selection[0])
  expect(nested[4] - before[4]).toBeCloseTo(0, 8)
  expect(nested[5] - before[5]).toBeCloseTo(0, 8)
  editor.undo()
  interfacePreference.set({ uiMode: 'figma' })
  editor.select([parent.id]); const box = editor.selectionBounds()!
  editor.duplicate(); const duplicated = editor.selectionBounds()!
  expect(duplicated.x).toBeCloseTo(box.x + box.width + 40, 8)
  expect(duplicated.y).toBeCloseTo(box.y, 8)
  editor.dispose()
  interfacePreference.set({ uiMode: 'figma' })
})

test('Figma Duplicate places a top-level frame or section to the right while groups and nested frames step +10,+10; paste steps +10,+10', () => {
  interfacePreference.set({ uiMode: 'figma' })
  const document = blank('container duplicate'), frame = node('frame', 140, 486, 500, 300), nested = node('frame', 16, 18, 40, 30)
  const section = node('section', 20, 30, 80, 40), group = node('group', 8, 12, 40, 20), child = node('rectangle', 4, 6, 10, 10)
  frame.children = [nested.id]; group.children = [child.id]
  document.nodes = Object.fromEntries([frame, nested, section, group, child].map(n => [n.id, n]))
  document.pages[0].children = [frame.id, section.id, group.id]
  const editor = new Editor(document)
  const step = (id: string, dx: number, dy: number) => {
    editor.select([id])
    const before = worldMatrix(editor.state.doc, id)
    editor.duplicate()
    const copy = editor.state.selection[0]
    const after = worldMatrix(editor.state.doc, copy)
    after.slice(0, 4).forEach((value, index) => expect(value).toBeCloseTo(before[index], 8))
    expect(after[4] - before[4]).toBeCloseTo(dx, 8)
    expect(after[5] - before[5]).toBeCloseTo(dy, 8)
    editor.duplicate()
    const again = worldMatrix(editor.state.doc, editor.state.selection[0])
    expect(again[4] - after[4]).toBeCloseTo(dx, 8)
    expect(again[5] - after[5]).toBeCloseTo(dy, 8)
    editor.undo(); editor.undo()
    expect(worldMatrix(editor.state.doc, id)).toEqual(before)
  }
  step(frame.id, frame.width + 40, 0)
  step(section.id, section.width + 40, 0)
  for (const id of [group.id, nested.id]) step(id, 10, 10)
  editor.select([frame.id]); const origin = worldMatrix(editor.state.doc, frame.id)
  editor.copy(); editor.paste()
  const pasted = worldMatrix(editor.state.doc, editor.state.selection[0])
  pasted.slice(0, 4).forEach((value, index) => expect(value).toBeCloseTo(origin[index], 8))
  expect(pasted[4] - origin[4]).toBeCloseTo(10, 8)
  expect(pasted[5] - origin[5]).toBeCloseTo(10, 8)
  editor.undo(); expect(worldMatrix(editor.state.doc, frame.id)).toEqual(origin)
  editor.dispose()
})

test('context commands flip, order and unlock inherited locks through reversible editor changes', async () => {
  const { editor, a, b, parent } = rotatedFixture()
  editor.select([a.id]); const before = editor.state.doc, box = editor.selectionBounds()!
  await dispatchEditorCommand(editor, 'flip-horizontal')
  const expected = multiply([-1, 0, 0, 1, 2 * box.x + box.width, 0], worldMatrix(before, a.id))
  worldMatrix(editor.state.doc, a.id).forEach((value, index) => expect(value).toBeCloseTo(expected[index], 10))
  editor.undo(); expect(editor.state.doc).toEqual(before)
  await dispatchEditorCommand(editor, 'bring-to-front')
  expect(editor.state.doc.nodes[parent.id].children).toEqual([b.id, a.id])
  editor.undo(); expect(editor.state.doc.nodes[parent.id].children).toEqual([a.id, b.id])
  editor.update([parent.id], { locked: true }, 'lock ancestor')
  expect(canvasMenuItems(editor).find((item) => item.command === 'delete')?.disabled).toBe(true)
  expect(canvasMenuItems(editor).find((item) => item.command === 'unlock-selection')?.label).toBe('解锁图层及父级')
  await dispatchEditorCommand(editor, 'unlock-selection')
  expect(editor.state.doc.nodes[parent.id].locked).toBe(false)
  editor.undo(); expect(editor.state.doc.nodes[parent.id].locked).toBe(true)
  editor.select([parent.id])
  await dispatchEditorCommand(editor, 'hide-selection')
  expect(editor.state.doc.nodes[parent.id].visible).toBe(false)
  editor.undo(); expect(editor.state.doc.nodes[parent.id].visible).toBe(true)
  editor.dispose()
})

test('the canvas right-click list follows the Mac desktop order for a selected shape', () => {
  interfacePreference.set({ locale: 'zh-CN' })
  const { editor, a } = rotatedFixture()
  editor.select([a.id])
  const items = canvasContextItems(editor, { profile: 'figma-like', platform: 'mac', desktop: true })
  const commands = items.map(item => item.command)
  expect(commands).toEqual([
    'copy', 'cut', 'paste', 'paste-here', 'paste-to-replace', 'duplicate', 'delete', 'paste-over-selection',
    'copy-as-svg', 'copy-as-png', 'copy-as-css', 'copy-as-html', 'copy-as-tailwind', 'copy-as-swiftui', 'copy-as-compose', 'copy-link', 'copy-properties', 'paste-properties', 'copy-fills', 'copy-strokes', 'copy-effects',
    'bring-to-front', 'bring-forward', 'send-backward', 'send-to-back',
    'group', 'frame-selection', 'rename',
    'auto-layout',
    'create-component',
    'flatten', 'flatten-to-bitmap', 'outline-stroke', 'mask-selection',
    'hide-selection', 'lock-selection',
    'flip-horizontal', 'flip-vertical',
    'check-designs',
  ])
  expect(items.find(item => item.command === 'outline-stroke')?.disabled).toBe(true)
  expect(items.find(item => item.command === 'hide-selection')?.label).toBe('显示/隐藏')
  expect(items.find(item => item.command === 'lock-selection')?.label).toBe('锁定/解锁')
  interfacePreference.set({ locale: 'en' })
  const english = canvasContextItems(editor, { profile: 'figma-like', platform: 'mac', desktop: true })
  expect(english.find(item => item.command === 'hide-selection')?.label).toBe('Show/Hide')
  expect(english.find(item => item.command === 'lock-selection')?.label).toBe('Lock/Unlock')
  expect(english.find(item => item.command === 'outline-stroke')?.label).toBe('Outline stroke')
  interfacePreference.set({ locale: 'zh-CN' })
  expect(moveToPageIndex(commands)).toBe(commands.length)
  expect(pluginsMenuIndex(commands)).toBe(commands.length)
  expect(commands.indexOf('flip-vertical')).toBeLessThan(moveToPageIndex(commands))
  for (const absent of ['paste-in-place', 'undo', 'select-inverse', 'rotate-180', 'rotate-90-left', 'rotate-90-right'] as const)
    expect(commands, absent).not.toContain(absent)
  expect(items.find(item => item.command === 'cut')).toMatchObject({ label: '剪切', shortcut: '⌘X' })
  expect(items.find(item => item.command === 'duplicate')).toMatchObject({ label: '创建副本', shortcut: '⌘D' })
  expect(items.find(item => item.command === 'delete')).toMatchObject({ label: '删除', shortcut: '⌫' })
  editor.select([])
  expect(canvasContextItems(editor, { profile: 'figma-like', platform: 'mac', desktop: true }).map(item => item.command))
    .toEqual(['paste-here', 'select-all', 'check-designs', 'toggle-rulers', 'toggle-layout-grids', 'toggle-pixel-grid', 'toggle-outlines', 'toggle-pixel-snapping', 'figma-show-comments', 'zoom-fit', 'zoom-100'])
  editor.dispose()
})

test('context origin and layout choose the menu while the shortcut preference supplies key labels', () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const { editor, parent, a, b } = rotatedFixture()
  const keys = { profile: 'figma-like', platform: 'mac', desktop: true } as const
  editor.select([parent.id])
  const layers = canvasContextItems(editor, keys, 'figma', 'layers').map(item => item.command)
  expect(layers.slice(0, 6)).toEqual(['copy', 'cut', 'paste', 'paste-to-replace', 'duplicate', 'delete'])
  expect(layers).not.toContain('paste-here')
  expect(layers).toContain('convert-section')
  expect(layers.indexOf('rename')).toBeGreaterThan(layers.indexOf('ungroup'))
  expect(canvasContextItems(editor, keys, 'figma', 'empty-canvas').map(item => item.command)).toEqual([
    'paste-here', 'select-all', 'check-designs', 'toggle-rulers', 'toggle-layout-grids', 'toggle-pixel-grid', 'toggle-outlines', 'toggle-pixel-snapping', 'figma-show-comments', 'zoom-fit', 'zoom-100',
  ])
  expect(editor.state.selection).toEqual([parent.id])
  expect(sketchSelectionCommands(editor)).toMatchObject({ canBringForward: false, canSendBackward: false, canCombine: false })
  editor.select([a.id])
  const sketch = canvasContextItems(editor, keys, 'sketch', 'layers')
  expect(sketch.slice(0, 6).map(item => item.command)).toEqual(['cut', 'copy', 'paste', 'paste-in-place', 'duplicate', 'delete'])
  expect(sketch.map(item => item.command)).not.toContain('paste-to-replace')
  expect(sketch.find(item => item.command === 'bring-forward')?.label).toBe('向前移动')
  expect(sketch.find(item => item.command === 'bring-forward')?.shortcut).toBe('⌘]')
  expect(sketch.find(item => item.command === 'bring-to-front')?.shortcut).toBe('⌥⌘]')
  expect(sketch.find(item => item.command === 'send-backward')?.shortcut).toBe('⌘[')
  expect(sketch.find(item => item.command === 'send-to-back')?.shortcut).toBe('⌥⌘[')
  expect(sketch.at(-1)?.command).toBe('export-selected')
  expect(sketch.find(item => item.command === 'ungroup')?.disabled).toBe(true)
  expect(sketchSelectionCommands(editor)).toMatchObject({ canBringForward: true, canSendBackward: false, canCombine: false })
  editor.select([a.id, b.id])
  expect(sketchSelectionCommands(editor)).toMatchObject({ canBringForward: false, canSendBackward: false, canCombine: true })
  editor.update([b.id], { kind: 'text' }, 'text')
  expect(sketchSelectionCommands(editor).canCombine).toBe(true)
  editor.update([b.id], { locked: true }, 'lock')
  expect(sketchSelectionCommands(editor).canCombine).toBe(false)
  editor.clearSelection()
  expect(sketchSelectionCommands(editor)).toMatchObject({ canGroup: false, canUngroup: false, canCombine: false })
  editor.dispose()
})

test('Sketch context alignment follows the inspector admission and dispatches one edit', async () => {
  const { editor, a } = rotatedFixture()
  const keys = { profile: 'sketch-like', platform: 'mac', desktop: true } as const
  editor.select([a.id])
  const matching = (origin: 'canvas' | 'layers', uiMode: 'sketch' | 'figma' = 'sketch') =>
    canvasContextItems(editor, keys, uiMode, origin).filter(item => item.group === 'alignment')
  expect(alignmentAvailability(editor).align).toBe(true)
  for (const origin of ['canvas', 'layers'] as const) {
    expect(matching(origin).map(item => item.command)).toEqual(alignmentCommandIds)
    expect(matching(origin).filter(item => !item.command.startsWith('distribute-')).every(item => !item.disabled)).toBe(true)
    expect(matching(origin).filter(item => item.command.startsWith('distribute-')).every(item => item.disabled)).toBe(true)
    expect(matching(origin, 'figma')).toEqual([])
  }
  const before = editor.state.doc
  await dispatchEditorCommand(editor, 'align-left')
  expect(editor.state.doc.nodes[a.id].transform[4]).toBeCloseTo(0)
  editor.undo()
  expect(editor.state.doc).toEqual(before)
  expect(editor.canUndo).toBe(false)
  editor.update([a.id], { locked: true }, '切换锁定')
  expect(alignmentAvailability(editor).align).toBe(false)
  expect(matching('layers').every(item => item.disabled)).toBe(true)
  const locked = editor.state.doc
  await dispatchEditorCommand(editor, 'align-left')
  expect(editor.state.doc).toBe(locked)
  editor.dispose()
})

test('distribution requires three movable layers and uses the existing undoable arrangement', async () => {
  const doc = blank('Distribution')
  const layers = [node('rectangle', 0, 0, 20, 20), node('rectangle', 40, 40, 30, 20), node('rectangle', 120, 100, 20, 20)]
  for (const layer of layers) {
    doc.nodes[layer.id] = layer
    doc.pages[0].children.push(layer.id)
  }
  const editor = new Editor(doc), keys = { profile: 'sketch-like', platform: 'mac', desktop: true } as const
  const horizontal = () => canvasContextItems(editor, keys, 'sketch').find(item => item.command === 'distribute-horizontal')
  editor.select(layers.slice(0, 2).map(layer => layer.id))
  const before = editor.state.doc
  expect(horizontal()?.disabled).toBe(true)
  await dispatchEditorCommand(editor, 'distribute-horizontal')
  expect(editor.state.doc).toBe(before)
  expect(editor.canUndo).toBe(false)

  editor.select(layers.map(layer => layer.id))
  expect(horizontal()?.disabled).toBe(false)
  await dispatchEditorCommand(editor, 'distribute-horizontal')
  expect(layers.map(layer => editor.state.doc.nodes[layer.id].transform[4])).toEqual([0, 55, 120])
  editor.undo()
  expect(editor.state.doc).toEqual(before)
  expect(editor.canUndo).toBe(false)
  editor.dispose()
})

test('the object menu follows Mac Figma order: clipboard, stacking, structure, then history', () => {
  const { editor, a } = rotatedFixture()
  editor.select([a.id])
  const commands = canvasMenuItems(editor).map(item => item.command)
  const at = (command: EditorCommand) => commands.indexOf(command)
  expect(at('copy')).toBeGreaterThanOrEqual(0)
  for (const [earlier, later] of [
    ['copy', 'cut'], ['cut', 'paste-here'], ['paste-here', 'duplicate'], ['duplicate', 'delete'],
    ['delete', 'copy-properties'], ['copy-as-svg', 'bring-to-front'], ['bring-to-front', 'bring-forward'],
    ['bring-forward', 'send-backward'], ['send-backward', 'send-to-back'], ['send-to-back', 'group'],
    ['group', 'frame-selection'], ['frame-selection', 'flatten'], ['flatten', 'auto-layout'], ['auto-layout', 'create-component'],
    ['create-component', 'lock-selection'], ['lock-selection', 'hide-selection'], ['hide-selection', 'flip-horizontal'],
    ['flip-horizontal', 'flip-vertical'], ['rename', 'select-matching'], ['zoom-selection', 'undo'], ['undo', 'redo'],
  ] as const) expect(at(earlier), `${earlier} before ${later}`).toBeLessThan(at(later))
  editor.select([])
  const empty = canvasMenuItems(editor).map(item => item.command)
  expect(empty.indexOf('paste-here' as EditorCommand)).toBeLessThan(empty.indexOf('select-all'))
  expect(empty.indexOf('select-all')).toBeLessThan(empty.indexOf('undo'))
  expect(empty.includes('delete')).toBe(false)
  editor.dispose()
})

test('the menu lists applicable operations for empty, multiple, text, vector and locked selections', () => {
  const { editor, a, b } = rotatedFixture()
  editor.select([])
  expect(canvasMenuItems(editor).some((item) => item.command === 'delete')).toBe(false)
  expect(canvasMenuItems(editor).some((item) => item.command === 'paste-here')).toBe(true)
  editor.select([a.id, b.id])
  expect(canvasMenuItems(editor).find((item) => item.command === 'group')?.disabled).toBe(false)
  expect(canvasMenuItems(editor).some((item) => item.command === 'convert-vector')).toBe(true)
  editor.update([a.id], { kind: 'text', text: 'Abc' }, 'text'); editor.select([a.id])
  expect(canvasMenuItems(editor).some((item) => item.command === 'convert-vector')).toBe(false)
  expect(canvasMenuItems(editor).find((item) => item.command === 'outline-stroke')?.disabled).toBe(false)
  editor.update([a.id], { text: '' }, 'empty text')
  expect(canvasMenuItems(editor).some((item) => item.command === 'outline-stroke')).toBe(false)
  expect(canvasMenuItems(editor).find((item) => item.command === 'flatten')?.disabled).toBe(true)
  editor.update([b.id], { strokes: [stroke()] }, 'stroke'); editor.select([b.id])
  expect(canvasMenuItems(editor).some((item) => item.command === 'outline-stroke')).toBe(true)
  editor.update([b.id], { locked: true }, 'lock')
  expect(canvasMenuItems(editor).find((item) => item.command === 'cut')?.disabled).toBe(true)
  expect(canvasMenuItems(editor).find((item) => item.command === 'unlock-selection')?.disabled).toBe(false)
  editor.dispose()
})

test('right-edge and bottom-edge menus clamp into the viewport', () => {
  expect(clampContextMenu({ x: 995, y: 935 }, { width: 252, height: 600 }, { width: 1000, height: 940 })).toEqual({ x: 740, y: 332 })
  expect(clampContextMenu({ x: -5, y: -8 }, { width: 252, height: 100 }, { width: 1000, height: 940 })).toEqual({ x: 8, y: 8 })
})

test('explicit ellipse conversion produces editable curves rather than a 96-edge polygon and undoes once', async () => {
  const document = blank('smooth conversion'), ellipse = node('ellipse', 0.25, 7.5, 123.5, 89.25)
  document.nodes[ellipse.id] = ellipse; document.pages[0].children.push(ellipse.id)
  const editor = new Editor(document); editor.select([ellipse.id]); const before = editor.state.doc
  await dispatchEditorCommand(editor, 'convert-vector')
  const converted = editor.state.doc.nodes[ellipse.id]
  expect(converted.kind).toBe('vector')
  expect(converted.network?.vertices).toHaveLength(4)
  expect(converted.network?.edges).toHaveLength(4)
  expect(converted.network?.edges.every(edge => edge.c1 && edge.c2)).toBe(true)
  editor.undo(); expect(editor.state.doc).toEqual(before)
  editor.dispose()
})

test('blank canvas menus follow Mac Figma and Sketch and view toggles do not edit the document', async () => {
  const previous = interfacePreference.getSnapshot()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const editor = new Editor(blank('Blank menu'))
  editor.set({ rulers: false, pixelGrid: false, outlines: false, snapPixels: true, showAuthoredLayout: true, grid: false })
  const mac = { profile: 'figma-like' as const, platform: 'mac' as const, desktop: true }
  try {
    const figma = canvasContextItems(editor, mac, 'figma', 'empty-canvas')
    expect(figma.map(item => item.command)).toEqual([
      'paste-here', 'select-all', 'check-designs', 'toggle-rulers', 'toggle-layout-grids', 'toggle-pixel-grid', 'toggle-outlines', 'toggle-pixel-snapping', 'figma-show-comments', 'zoom-fit', 'zoom-100',
    ])
    expect(figma.find(item => item.command === 'toggle-rulers')).toMatchObject({ label: '标尺', checked: false, shortcut: '⇧R' })
    expect(figma.find(item => item.command === 'toggle-layout-grids')).toMatchObject({ label: '布局参考线', checked: true, shortcut: '⇧G' })
    expect(figma.find(item => item.command === 'toggle-pixel-grid')).toMatchObject({ checked: false, shortcut: "⇧'" })
    expect(figma.find(item => item.command === 'toggle-outlines')).toMatchObject({ label: '轮廓', checked: false, shortcut: '⌘Y' })
    expect(figma.find(item => item.command === 'toggle-pixel-snapping')).toMatchObject({ label: '对齐像素网格', checked: true })
    expect(figma.find(item => item.command === 'select-all')?.disabled).toBe(true)
    const before = editor.state.doc
    await dispatchEditorCommand(editor, 'toggle-rulers')
    await dispatchEditorCommand(editor, 'toggle-pixel-snapping')
    expect(editor.state.rulers).toBe(true)
    expect(editor.state.snapPixels).toBe(false)
    expect(editor.state.doc).toBe(before)
    expect(editor.canUndo).toBe(false)
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const sketch = canvasContextItems(editor, { ...mac, profile: 'sketch-like' }, 'sketch', 'empty-canvas')
    expect(sketch.map(item => item.command)).toEqual([
      'paste-here', 'select-all', 'zoom-100', 'zoom-fit', 'toggle-rulers', 'toggle-grid', 'toggle-layout-guides', 'set-tool-frame', 'set-tool-rectangle', 'set-tool-ellipse', 'set-tool-text',
    ])
    expect(sketch.find(item => item.command === 'paste-here')?.label).toBe('粘贴')
    expect(sketch.find(item => item.command === 'zoom-100')).toMatchObject({ label: '缩放至实际尺寸', shortcut: '⌘0' })
    expect(sketch.find(item => item.command === 'zoom-fit')).toMatchObject({ label: '适应画布', shortcut: '⌘1' })
    expect(sketch.find(item => item.command === 'toggle-rulers')).toMatchObject({ label: '显示标尺', shortcut: '⌃R' })
    expect(sketch.find(item => item.command === 'toggle-grid')).toMatchObject({ label: '网格', checked: false, shortcut: '⌃G' })
    expect(sketch.find(item => item.command === 'toggle-layout-guides')).toMatchObject({ label: '布局', shortcut: '⌃L' })
    expect(sketch.find(item => item.command === 'set-tool-frame')?.label).toBe('插入画框')
    await dispatchEditorCommand(editor, 'set-tool-frame')
    expect(editor.state.tool).toBe('frame')
    expect(editor.state.doc).toBe(before)
    expect(editor.canUndo).toBe(false)
  } finally {
    editor.dispose()
    interfacePreference.set(previous)
  }
})

test('#3366 Sketch 拷贝为 submenu uses consistent 拷贝 wording in Chinese and keeps English labels', () => {
  const previous = interfacePreference.getSnapshot()
  const doc = blank('Sketch copy labels'), rect = node('rectangle', 0, 0, 40, 40)
  doc.nodes[rect.id] = rect
  doc.pages[0].children.push(rect.id)
  const editor = new Editor(doc)
  const keys = { profile: 'sketch-like', platform: 'linux', desktop: true } as const
  const copyAsCommands = ['copy-properties', 'sketch-copy-css', 'copy-as-html', 'copy-as-svg', 'copy-as-png']
  try {
    editor.select([rect.id])
    const labels = () => Object.fromEntries(canvasContextItems(editor, keys, 'sketch', 'layers')
      .filter(item => item.group === 'copy-as' && copyAsCommands.includes(item.command))
      .map(item => [item.command, item.label]))
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    expect(labels()).toEqual({
      'copy-properties': '拷贝属性',
      'sketch-copy-css': '拷贝 CSS 代码',
      'copy-as-html': '拷贝为 HTML',
      'copy-as-svg': '拷贝 SVG 代码',
      'copy-as-png': '拷贝为 PNG',
    })
    for (const label of Object.values(labels())) {
      expect(label.startsWith('拷贝')).toBe(true)
      expect(label).not.toContain('复制')
    }
    interfacePreference.set({ locale: 'en' })
    expect(labels()).toEqual({
      'copy-properties': 'Copy Properties',
      'sketch-copy-css': 'Copy CSS Code',
      'copy-as-html': 'Copy as HTML',
      'copy-as-svg': 'Copy SVG Code',
      'copy-as-png': 'Copy as PNG',
    })
  } finally {
    editor.dispose()
    interfacePreference.set(previous)
  }
})

test('Figma right-click keeps the ancestor unlock label for a child of a locked parent', () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const doc = blank('ancestor lock menu'), parent = node('frame', 0, 0, 200, 200), child = node('rectangle', 10, 10, 40, 40)
  parent.children = [child.id]
  parent.locked = true
  doc.nodes = { [parent.id]: parent, [child.id]: child }
  doc.pages[0].children = [parent.id]
  const editor = new Editor(doc)
  editor.select([child.id])
  const label = (locale: 'zh-CN' | 'en') => {
    interfacePreference.set({ locale })
    return canvasContextItems(editor, { profile: 'figma-like', platform: 'mac', desktop: true }).find(item => item.command === 'unlock-selection')?.label
  }
  expect(label('zh-CN')).toBe('解锁图层及父级')
  expect(label('en')).toBe('Unlock layers and ancestors')
  editor.dispose()
  interfacePreference.reset()
})
