import { afterEach, expect, test } from 'vitest'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { blank, defaultLayout, defaultSizing, node, uid } from './model'
import { allParents, multiply, translate, worldMatrix } from './geometry'
import { createClip } from './animation'
import { canvasMenuItems } from './canvas-menu-model'
import { componentFixture } from './component-fixtures'
import { interfacePreference } from './interface-preference'
import { createDesignAutomation } from './automation/core'
import { dispatchEditorShortcut } from './editor-shortcuts'

const editors: Editor[] = []
afterEach(() => { editors.splice(0).forEach(editor => editor.dispose()); interfacePreference.set({ uiMode: 'figma' }) })
function fixture() {
  const doc = blank(), frame = node('frame', 100.25, 80.125, 400, 300), a = node('rectangle', 20.5, 30.25, 60, 40), b = node('ellipse', 120, 30, 60, 40)
  frame.transform = [1.2, .25, -.15, .9, 100.25, 80.125]
  doc.nodes = Object.fromEntries([frame, a, b].map(n => [n.id, n])); frame.children = [a.id, b.id]; doc.pages[0].children = [frame.id]
  const editor = new Editor(doc); editors.push(editor); return { doc: editor.state.doc, editor, frame, a, b }
}
test('duplicate assigns nested imported text metrics to independent copy IDs across undo and redo', () => {
  const doc = blank(), frame = node('frame', 0, 0, 200, 100), label = node('text', 10, 20, 99, 33)
  doc.schemaVersion = 38
  label.text = 'Label'
  doc.nodes = { [frame.id]: frame, [label.id]: label }
  frame.children = [label.id]
  doc.pages[0].children = [frame.id]
  doc.designSystem = emptySystem()
  const measurement = { width: 99, height: 33, lines: [{ width: 99 }] }
  doc.designSystem.sketchContainers = { textSourceLayouts: { [label.id]: measurement } }
  const editor = new Editor(doc)
  editors.push(editor)
  const layouts = () => editor.state.doc.designSystem!.sketchContainers!.textSourceLayouts as Record<string, typeof measurement>
  editor.select([frame.id])
  editor.duplicate()
  const copy = editor.state.doc.nodes[editor.state.selection[0]].children[0]
  expect(copy).not.toBe(label.id)
  expect(layouts()[copy]).toEqual(measurement)
  expect(layouts()[copy].lines).not.toBe(layouts()[label.id].lines)
  editor.undo()
  expect(layouts()).not.toHaveProperty(copy)
  editor.redo()
  expect(layouts()[copy]).toEqual(measurement)
  editor.change('edit copy', d => { d.nodes[copy].text = 'Edited' })
  expect(editor.state.doc.nodes[label.id].text).toBe('Label')
  expect(layouts()[label.id]).toEqual(measurement)
})

test('Mac Figma paste steps inspector X/Y by 10, including a selected frame and a repeat', () => {
  const doc = blank(), source = node('frame', 0, 0, 200, 160), target = node('frame', 400, 50, 200, 160), child = node('rectangle', 20, 30, 40, 40)
  source.children = [child.id]
  doc.nodes = Object.fromEntries([source, target, child].map(n => [n.id, n]))
  doc.pages[0].children = [source.id, target.id]
  const editor = new Editor(doc); editors.push(editor)
  editor.select([child.id]); editor.copy(); editor.select([target.id]); editor.pasteToSelection(false)
  const copy = editor.state.selection[0]
  expect(copy).not.toBe(child.id)
  expect(allParents(editor.state.doc).get(copy)).toBe(target.id)
  expect(editor.state.doc.nodes[copy].transform[4]).toBeCloseTo(30, 8)
  expect(editor.state.doc.nodes[copy].transform[5]).toBeCloseTo(40, 8)
  expect(editor.state.doc.nodes[child.id]).toEqual(doc.nodes[child.id])
  editor.select([copy]); editor.pasteToSelection(false)
  const again = editor.state.selection[0]
  expect(allParents(editor.state.doc).get(again)).toBe(target.id)
  expect(editor.state.doc.nodes[again].transform[4]).toBeCloseTo(40, 8)
  expect(editor.state.doc.nodes[again].transform[5]).toBeCloseTo(50, 8)
})
test('copy and paste offsets a page layer and a sibling by 10, including the clipboard roundtrip', () => {
  const doc = blank(), frame = node('frame', 100, 80, 200, 160), child = node('rectangle', 20, 30, 40, 40), page = node('rectangle', 15, 25, 10, 10)
  frame.children = [child.id]
  doc.nodes = Object.fromEntries([frame, child, page].map(n => [n.id, n]))
  doc.pages[0].children = [frame.id, page.id]
  const editor = new Editor(doc); editors.push(editor)
  editor.select([page.id]); editor.copy(); editor.pasteToSelection(false)
  const pasted = editor.state.doc.nodes[editor.state.selection[0]]
  expect(pasted.transform[4]).toBeCloseTo(25, 8)
  expect(pasted.transform[5]).toBeCloseTo(35, 8)
  editor.select([child.id]); editor.copy(); editor.pasteToSelection(false)
  const sibling = editor.state.doc.nodes[editor.state.selection[0]]
  expect(allParents(editor.state.doc).get(sibling.id)).toBe(frame.id)
  expect(sibling.transform[4]).toBeCloseTo(30, 8)
  expect(sibling.transform[5]).toBeCloseTo(40, 8)
  editor.importClipboard(editor.exportClipboard()!)
  editor.pasteToSelection(false)
  const round = editor.state.doc.nodes[editor.state.selection[0]]
  expect(allParents(editor.state.doc).get(round.id)).toBe(frame.id)
  expect(round.transform[4]).toBeCloseTo(40, 8)
  expect(round.transform[5]).toBeCloseTo(50, 8)
})
test('Figma duplicates frame 117 as 118 without renumbering its contents', () => {
  const doc = blank(), frame = node('frame', -410, 358, 1922, 1080), child = node('frame')
  frame.name = '117'
  child.name = '900'
  frame.children = [child.id]
  doc.nodes = { [frame.id]: frame, [child.id]: child }
  doc.pages[0].children = [frame.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([frame.id])
  editor.duplicate()
  const copy = editor.state.doc.nodes[editor.state.selection[0]]
  expect(copy.name).toBe('118')
  expect(copy.transform.slice(4)).toEqual([1552, 358])
  expect(editor.state.doc.nodes[copy.children[0]].name).toBe('900')
  editor.undo()
  expect(editor.state.doc.pages[0].children).toEqual([frame.id])
  expect(editor.state.doc.nodes[frame.id].name).toBe('117')
})

test('Figma Duplicate numbers default siblings per container and preserves authored and descendant names', () => {
  const doc = blank(), frame = node('frame'), first = node('rectangle'), third = node('rectangle')
  const authored = node('rectangle'), buttonText = node('text')
  frame.name = 'Frame 1'; first.name = 'Rectangle 1'; third.name = 'Rectangle 3'
  authored.name = 'Flight 99'; buttonText.name = 'Rectangle 24'
  frame.children = [first.id, third.id, authored.id, buttonText.id]
  doc.nodes = Object.fromEntries([frame, first, third, authored, buttonText].map(n => [n.id, n]))
  doc.pages[0].children = [frame.id]
  const editor = new Editor(doc); editors.push(editor)
  editor.select([first.id, third.id, authored.id, buttonText.id])
  editor.duplicate()
  expect(editor.state.selection.map(id => editor.state.doc.nodes[id].name)).toEqual(['Rectangle 4', 'Rectangle 5', 'Flight 99', 'Rectangle 24'])
  editor.undo()
  editor.select([frame.id]); editor.duplicate()
  const copy = editor.state.doc.nodes[editor.state.selection[0]]
  expect(copy.name).toBe('Frame 2')
  expect(copy.children.map(id => editor.state.doc.nodes[id].name)).toEqual(['Rectangle 1', 'Rectangle 3', 'Flight 99', 'Rectangle 24'])
})

test('ordinary duplicate keeps the affine parent, appearance and one native history action', () => {
  const { editor, doc, frame, a } = fixture(); editor.select([a.id]); editor.duplicate()
  const copy = editor.state.selection[0]
  expect(copy).not.toBe(a.id)
  expect(allParents(editor.state.doc).get(copy)).toBe(frame.id)
  const source = worldMatrix(doc, a.id), copied = worldMatrix(editor.state.doc, copy)
  expect(copied[4] - source[4]).toBeCloseTo(10, 8)
  expect(copied[5] - source[5]).toBeCloseTo(10, 8)
  expect(editor.state.doc.nodes[a.id]).toEqual(doc.nodes[a.id])
  editor.undo(); expect(editor.state.doc).toEqual(doc); expect(editor.canUndo).toBe(false)
})
test('repeating an unmoved duplicate steps exactly 10px without affine roundoff', () => {
  const { editor, doc, a } = fixture(); editor.select([a.id])
  let previous = worldMatrix(doc, a.id)
  for (let i = 0; i < 12; i++) {
    editor.duplicate()
    const next = worldMatrix(editor.state.doc, editor.state.selection[0])
    expect(next[4] - previous[4]).toBeCloseTo(10, 8)
    expect(next[5] - previous[5]).toBeCloseTo(10, 8)
    previous = next
  }
})
test('repeated duplicate carries the last world displacement without using the OS clipboard', () => {
  const { editor, a } = fixture(); editor.select([a.id]); editor.duplicate()
  editor.transformSelection(translate(25.125, -10.25))
  const at = worldMatrix(editor.state.doc, editor.state.selection[0]); editor.duplicate()
  const next = worldMatrix(editor.state.doc, editor.state.selection[0])
  expect(next[4] - at[4]).toBeCloseTo(35.125, 10); expect(next[5] - at[5]).toBeCloseTo(-0.25, 10)
  editor.duplicate(); const last = worldMatrix(editor.state.doc, editor.state.selection[0])
  expect(last[4] - next[4]).toBeCloseTo(35.125, 10)
  expect(last[5] - next[5]).toBeCloseTo(-0.25, 10)
})
test('Option preview toggles without extra versions, cancel preserves original graph, commit is one undo', () => {
  const { editor, doc, a } = fixture(); editor.select([a.id]); const version = editor.state.version
  editor.begin('拖动复制'); const [copy] = editor.moveDuplication(true, [a.id])
  const start = editor.state.doc.nodes[copy].transform
  editor.preview({ [copy]: { transform: multiply(translate(15.25, 3.75), start) } })
  expect(editor.state.doc.nodes[a.id]).toEqual(doc.nodes[a.id]); expect(editor.state.version).toBe(version)
  editor.moveDuplication(false, [a.id]); expect(editor.state.doc).toBe(doc)
  expect(editor.moveDuplication(true, [a.id])).toEqual([copy])
  editor.cancel(); expect(editor.state.doc).toBe(doc); expect(editor.canUndo).toBe(false)
  editor.begin('拖动复制'); editor.moveDuplication(true, [a.id]); editor.commit()
  expect(editor.state.version).toBe(version + 1); editor.undo(); expect(editor.state.doc).toEqual(doc); expect(editor.canUndo).toBe(false)
})
test('locked layers copy losslessly but cannot be cut through keyboard dispatch', () => {
  const { editor, a } = fixture(); editor.update([a.id], { locked: true }); editor.select([a.id])
  const payload = JSON.parse(editor.exportClipboard()!)
  expect(payload.document.nodes[a.id].locked).toBe(true)
  expect(canvasMenuItems(editor).find(item => item.command === 'copy')?.disabled).toBe(false)
  expect(() => editor.exportClipboard(true)).toThrow('解锁')
})
test('page duplication/remap/reorder retain precision and support undo navigation', () => {
  const { editor, doc, frame, a } = fixture(); const page = editor.state.page
  editor.duplicatePage(); const copyPage = editor.state.page
  expect(copyPage).not.toBe(page); expect(editor.state.doc.pages).toHaveLength(2)
  const clone = editor.state.doc.nodes[editor.state.doc.pages[1].children[0]]
  expect(clone.id).not.toBe(frame.id); expect(clone.transform).toEqual(frame.transform)
  expect(editor.state.doc.nodes[clone.children[0]].transform).toEqual(a.transform)
  editor.reorderPage(copyPage, page); expect(editor.state.doc.pages[0].id).toBe(copyPage)
  editor.undo(); expect(editor.state.doc.pages[0].id).toBe(page)
  editor.undo(); expect(editor.state.doc).toEqual(doc); expect(editor.state.page).toBe(page)
})
test('internal copies preserve prototype links and duplicate tracks in the same clip', () => {
  const { doc, a, b } = fixture(); const source = structuredClone(doc); source.schemaVersion = 4
  source.prototype = { interactions: { [a.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: b.id, durationMs: 0 }] }] } }
  source.animations = [createClip(source, source.pages[0].id, [a.id])]
  const editor = new Editor(source); editors.push(editor); editor.select([a.id, b.id]); editor.duplicate()
  const [ac, bc] = editor.state.selection
  const content = editor.state.doc.nodes[ac].kind === 'group' ? editor.state.doc.nodes[ac].children[0] : ac
  expect(editor.state.doc.prototype?.interactions[content][0].actions[0].target).toBe(bc)
  expect(editor.state.doc.animations?.[0].tracks.some(track => track.nodeId === content)).toBe(true)
  expect(editor.state.doc.animations).toHaveLength(1)
})
test('duplicating an instance retains its definition and copying a page remaps copied definitions together', () => {
  const { doc, ids } = componentFixture(), editor = new Editor(doc); editors.push(editor)
  editor.select([ids.a]); editor.duplicate()
  expect(editor.state.doc.nodes[editor.state.selection[0]].instance?.componentId).toBe(ids.button)
  const old = editor.state.doc, page = editor.state.page
  editor.duplicatePage(page)
  expect(editor.state.page, editor.state.message).not.toBe(page)
  const roots = editor.state.doc.pages.find(value => value.id === editor.state.page)!.children
  const button = roots.map(id => editor.state.doc.nodes[id]).find(n => n.component && n.name === '按钮')!
  expect(button.id).not.toBe(ids.button)
  const instances = roots.map(id => editor.state.doc.nodes[id]).filter(n => n.instance)
  expect(instances.every(n => n.instance!.componentId === button.id)).toBe(true)
  expect(editor.state.doc.nodes[ids.button]).toEqual(old.nodes[ids.button])
})

test('Figma layout ⌘D places top-level frames and sections to the right by the world box width plus 40', () => {
  interfacePreference.set({ uiMode: 'figma' })
  const doc = blank('top-level duplicate')
  const frame = node('frame', 100, 50, 300, 200)
  const turned = node('frame', 0, 0, 80, 40)
  turned.transform = [0, 1, -1, 0, 100, 50]
  const sibling = node('frame', 500, 20, 40, 40)
  const nested = node('frame', 12, 16, 40, 30)
  const section = node('section', 20, 30, 80, 40)
  const group = node('group', 8, 12, 40, 20)
  const shape = node('rectangle', 4, 6, 10, 10)
  const pageShape = node('rectangle', 300, 0, 10, 10)
  frame.children = [nested.id, shape.id]
  doc.nodes = Object.fromEntries([frame, turned, sibling, nested, section, group, shape, pageShape].map(n => [n.id, n]))
  doc.pages[0].children = [frame.id, turned.id, sibling.id, section.id, group.id, pageShape.id]
  const editor = new Editor(doc); editors.push(editor)
  const place = (id: string) => {
    editor.select([id])
    const before = [...worldMatrix(editor.state.doc, id)]
    editor.duplicate()
    const copy = editor.state.selection[0]
    expect(editor.state.selection).toEqual([copy])
    expect(copy).not.toBe(id)
    const parent = allParents(editor.state.doc).get(copy)
    const page = editor.state.doc.pages.find(item => item.id === parent)
    const list = page ? page.children : editor.state.doc.nodes[parent!].children
    expect(list[list.indexOf(id) + 1]).toBe(copy)
    return { before, copy, after: [...worldMatrix(editor.state.doc, copy)] }
  }
  const ordinary = place(shape.id)
  expect(ordinary.after[4] - ordinary.before[4]).toBeCloseTo(10, 8)
  expect(ordinary.after[5] - ordinary.before[5]).toBeCloseTo(10, 8)
  editor.undo()
  const inner = place(nested.id)
  expect(inner.after[4] - inner.before[4]).toBeCloseTo(10, 8)
  expect(inner.after[5] - inner.before[5]).toBeCloseTo(10, 8)
  expect(allParents(editor.state.doc).get(inner.copy)).toBe(frame.id)
  editor.undo()
  const sectionCopy = place(section.id)
  expect(sectionCopy.after).toEqual([1, 0, 0, 1, 20 + 80 + 40, 30])
  editor.undo()
  const grouped = place(group.id)
  expect(grouped.after[4] - grouped.before[4]).toBeCloseTo(10, 8)
  expect(grouped.after[5] - grouped.before[5]).toBeCloseTo(10, 8)
  editor.undo()
  // Top-level plain shapes duplicate in place on the first ⌘D (#2791).
  const rootPlain = place(pageShape.id)
  expect(rootPlain.after[4] - rootPlain.before[4]).toBeCloseTo(0, 8)
  expect(rootPlain.after[5] - rootPlain.before[5]).toBeCloseTo(0, 8)
  editor.undo()
  const first = place(frame.id)
  expect(first.after).toEqual([1, 0, 0, 1, 100 + 300 + 40, 50])
  expect(editor.state.doc.nodes[frame.id].transform).toEqual(first.before)
  editor.duplicate()
  const again = worldMatrix(editor.state.doc, editor.state.selection[0])
  expect(again[4] - first.after[4]).toBeCloseTo(340, 8)
  expect(again[5] - first.after[5]).toBeCloseTo(0, 8)
  const duplicated = editor.state.doc
  editor.undo(); editor.undo()
  expect(editor.state.doc.nodes[first.copy]).toBeUndefined()
  expect(worldMatrix(editor.state.doc, frame.id)).toEqual(first.before)
  editor.redo(); editor.redo(); expect(editor.state.doc).toEqual(duplicated)
  editor.undo(); editor.undo()
  const rotated = place(turned.id)
  expect(rotated.after.slice(0, 4)).toEqual([0, 1, -1, 0])
  expect(rotated.after[4]).toBeCloseTo(180, 8)
  expect(rotated.after[5]).toBeCloseTo(50, 8)
  editor.undo()
  editor.select([frame.id, sibling.id])
  const left = worldMatrix(editor.state.doc, frame.id), right = worldMatrix(editor.state.doc, sibling.id)
  editor.duplicate()
  const [copyLeft, copyRight] = editor.state.selection
  expect(editor.state.selection).toEqual([copyLeft, copyRight])
  expect(copyLeft).not.toBe(frame.id)
  expect(copyRight).not.toBe(sibling.id)
  expect(worldMatrix(editor.state.doc, copyLeft)[4] - left[4]).toBeCloseTo(440 + 40, 8)
  expect(worldMatrix(editor.state.doc, copyLeft)[5]).toBeCloseTo(left[5], 8)
  expect(worldMatrix(editor.state.doc, copyRight)[4] - right[4]).toBeCloseTo(440 + 40, 8)
  expect(worldMatrix(editor.state.doc, copyRight)[5]).toBeCloseTo(right[5], 8)
  editor.undo()
  editor.select([frame.id, pageShape.id]); editor.duplicate()
  const mixed = editor.state.selection.map(id => worldMatrix(editor.state.doc, id))
  expect(mixed[0][4] - left[4]).toBeCloseTo(10, 8)
  expect(mixed[0][5] - left[5]).toBeCloseTo(10, 8)
  expect(mixed[1][4]).toBeCloseTo(310, 8)
  expect(mixed[1][5]).toBeCloseTo(10, 8)
})

test('Sketch layout and an explicit offset do not use the Figma top-level frame landing', () => {
  const doc = blank('sketch duplicate'), frame = node('frame', 10, 20, 100, 80), section = node('section', 40, 50, 90, 70)
  doc.nodes[frame.id] = frame; doc.nodes[section.id] = section; doc.pages[0].children = [frame.id, section.id]
  interfacePreference.set({ uiMode: 'sketch' })
  const editor = new Editor(doc); editors.push(editor)
  editor.select([frame.id]); editor.duplicate()
  expect(worldMatrix(editor.state.doc, editor.state.selection[0])).toEqual([1, 0, 0, 1, 20, 30])
  editor.undo()
  editor.select([section.id]); editor.duplicate()
  expect(editor.state.selection).toHaveLength(1)
  expect(worldMatrix(editor.state.doc, editor.state.selection[0])).toEqual([1, 0, 0, 1, 50, 60])
  editor.undo()
  const sketchApi = createDesignAutomation(editor)
  const sketchCopy = sketchApi.execute({ method: 'node.duplicate', params: { ids: [frame.id] },
    documentId: editor.state.doc.id, session: editor.sessionGeneration, expectedRevision: editor.state.version })
  expect(sketchCopy.ok, JSON.stringify(sketchCopy)).toBe(true)
  if (!sketchCopy.ok) throw Error(sketchCopy.error.message)
  const sketchId = (sketchCopy.result as { operations: { result: { ids: string[] } }[] }).operations[0].result.ids[0]
  expect(worldMatrix(editor.state.doc, sketchId)).toEqual([1, 0, 0, 1, 20, 30])
  editor.undo()
  interfacePreference.set({ uiMode: 'figma' })
  const api = createDesignAutomation(editor)
  const response = api.execute({ method: 'node.duplicate', params: { ids: [frame.id], offsetX: 7, offsetY: -3 },
    documentId: editor.state.doc.id, session: editor.sessionGeneration, expectedRevision: editor.state.version })
  expect(response.ok, JSON.stringify(response)).toBe(true)
  if (!response.ok) throw Error(response.error.message)
  const copy = (response.result as { operations: { result: { ids: string[] } }[] }).operations[0].result.ids[0]
  expect(worldMatrix(editor.state.doc, copy)).toEqual([1, 0, 0, 1, 17, 17])
  editor.undo()
  editor.select([frame.id]); editor.createComponent(); editor.duplicate()
  const instance = editor.state.doc.nodes[editor.state.selection[0]]
  expect(instance.instance?.componentId).toBe(frame.id)
  expect(instance.transform).toEqual([1, 0, 0, 1, 10 + 100 + 40, 20])
})

test('Figma duplicates an aligned top-level frame after the last visible frame in its row', () => {
  interfacePreference.set({ uiMode: 'figma' })
  const doc = blank('Aligned frame row')
  const alpha = node('frame', 24, 24, 178, 136)
  alpha.name = 'Board Alpha'
  const beta = node('frame', 240, 24, 130, 180)
  beta.locked = true
  const otherRow = node('frame', 840, 26, 130, 180)
  const hidden = node('frame', 940, 24, 130, 180)
  hidden.visible = false
  const shape = node('rectangle', 1_040, 24, 50, 50)
  const otherPage = node('frame', 1_140, 24, 130, 180)
  doc.nodes = Object.fromEntries([alpha, beta, otherRow, hidden, shape, otherPage].map(layer => [layer.id, layer]))
  doc.pages[0].children = [alpha.id, beta.id, otherRow.id, hidden.id, shape.id]
  doc.pages.push({ id: uid(), name: 'Secondary', background: '#ffffff', children: [otherPage.id] })
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([alpha.id])
  const original = editor.authoredDocument
  expect(editor.duplicate()).toMatchObject({ status: 'committed' })
  const [id] = editor.state.selection
  const copy = editor.authoredDocument.nodes[id]
  expect(id).not.toBe(alpha.id)
  expect(copy).toMatchObject({ name: 'Board Alpha', width: 178, height: 136, transform: [1, 0, 0, 1, 410, 24] })
  expect(editor.authoredDocument.nodes[beta.id]).toEqual(original.nodes[beta.id])
  editor.undo()
  expect(editor.authoredDocument).toEqual(original)
  expect(editor.state.selection).toEqual([alpha.id])
  expect(editor.canUndo).toBe(false)
})

test('Figma ⌘D places a frame or nested section to the right and grows only the sections that must contain it', () => {
  interfacePreference.set({ uiMode: 'figma' })
  const doc = blank('section duplicate')
  doc.schemaVersion = 11
  const fitted = node('section', 0, 0, 400, 200)
  const inside = node('frame', 10, 20, 100, 80)
  const neighbour = node('frame', 300, 20, 40, 40)
  fitted.children = [inside.id, neighbour.id]
  const tight = node('section', 100, 100, 100, 100)
  tight.guides = [{ id: 'guide-y', axis: 'y', position: 12 }]
  const hanging = node('frame', 0, -30, 50, 40)
  hanging.constraints = { horizontal: 'end', vertical: 'start', referenceWidth: 100, referenceHeight: 100 }
  const parked = node('rectangle', 5, 5, 10, 10)
  tight.children = [hanging.id, parked.id]
  const outer = node('section', 0, 400, 250, 200)
  const inner = node('section', 10, 10, 150, 120)
  const nested = node('frame', 20, 20, 100, 40)
  inner.children = [nested.id]
  outer.children = [inner.id]
  const holder = node('section', 0, 700, 300, 200)
  const group = node('group', 10, 10, 40, 40)
  const grouped = node('frame', 0, 0, 100, 80)
  group.children = [grouped.id]
  holder.children = [group.id]
  doc.nodes = Object.fromEntries([fitted, inside, neighbour, tight, hanging, parked, outer, inner, nested, holder, group, grouped].map(n => [n.id, n]))
  doc.pages[0].children = [fitted.id, tight.id, outer.id, holder.id]
  const editor = new Editor(doc); editors.push(editor)
  const world = (id: string) => [...worldMatrix(editor.state.doc, id)]
  editor.select([inside.id])
  const insideWorld = world(inside.id), neighbourWorld = world(neighbour.id)
  editor.duplicate()
  const fittedCopy = editor.state.selection[0]
  expect(editor.state.selection).toEqual([fittedCopy])
  expect(editor.state.doc.nodes[fitted.id].children).toEqual([inside.id, fittedCopy, neighbour.id])
  expect(editor.state.doc.nodes[fitted.id].width).toBe(400)
  expect(editor.state.doc.nodes[fitted.id].height).toBe(200)
  expect(world(inside.id)).toEqual(insideWorld)
  expect(world(neighbour.id)).toEqual(neighbourWorld)
  expect(world(fittedCopy)).toEqual([1, 0, 0, 1, 150, 20])
  editor.undo()

  editor.select([hanging.id])
  const hangingWorld = world(hanging.id), parkedWorld = world(parked.id)
  editor.duplicate()
  const hangingCopy = editor.state.selection[0]
  expect(editor.state.selection).toEqual([hangingCopy])
  expect(world(hanging.id)).toEqual(hangingWorld)
  expect(world(parked.id)).toEqual(parkedWorld)
  expect(world(hangingCopy)[4] - hangingWorld[4]).toBeCloseTo(90, 8)
  expect(world(hangingCopy)[5]).toBeCloseTo(hangingWorld[5], 8)
  const grown = editor.state.doc.nodes[tight.id]
  expect(grown.width).toBe(140)
  expect(grown.height).toBe(130)
  expect(grown.transform).toEqual([1, 0, 0, 1, 100, 70])
  expect(grown.guides).toEqual([{ id: 'guide-y', axis: 'y', position: 42 }])
  expect(editor.state.doc.nodes[hanging.id].constraints).toEqual({ horizontal: 'end', vertical: 'start', referenceWidth: 140, referenceHeight: 130 })
  expect(editor.state.doc.nodes[hanging.id].transform[4]).toBe(0)
  editor.duplicate()
  const hangingAgain = editor.state.selection[0]
  expect(editor.state.selection).toEqual([hangingAgain])
  expect(world(hangingAgain)[4] - world(hangingCopy)[4]).toBeCloseTo(90, 8)
  expect(editor.state.doc.nodes[tight.id].width).toBe(230)
  expect(world(hanging.id)).toEqual(hangingWorld)
  editor.undo(); editor.undo()
  expect(editor.state.doc.nodes[tight.id].width).toBe(100)
  expect(editor.state.doc.nodes[tight.id].transform).toEqual([1, 0, 0, 1, 100, 100])
  expect(editor.state.doc.nodes[hangingCopy]).toBeUndefined()

  editor.select([nested.id])
  const nestedWorld = world(nested.id), innerWorld = world(inner.id)
  editor.duplicate()
  const nestedCopy = editor.state.selection[0]
  expect(editor.state.selection).toEqual([nestedCopy])
  expect(editor.state.doc.nodes[inner.id].children).toEqual([nested.id, nestedCopy])
  expect(editor.state.doc.nodes[inner.id].width).toBe(260)
  expect(editor.state.doc.nodes[inner.id].transform.slice(4)).toEqual([10, 10])
  expect(editor.state.doc.nodes[outer.id].width).toBe(270)
  expect(editor.state.doc.nodes[outer.id].transform.slice(4)).toEqual([0, 400])
  expect(world(nested.id)).toEqual(nestedWorld)
  expect(world(inner.id)).toEqual(innerWorld)
  expect(editor.state.doc.nodes[nestedCopy].transform.slice(4)).toEqual([160, 20])
  editor.duplicate()
  expect(editor.state.selection).toHaveLength(1)
  expect(editor.state.doc.nodes[inner.id].width).toBe(400)
  expect(editor.state.doc.nodes[outer.id].width).toBe(410)
  expect(world(nested.id)).toEqual(nestedWorld)
  editor.undo(); editor.undo()

  editor.select([inner.id])
  editor.duplicate()
  const innerCopy = editor.state.selection[0]
  expect(editor.state.selection).toEqual([innerCopy])
  expect(editor.state.doc.nodes[innerCopy].kind).toBe('section')
  expect(editor.state.doc.nodes[outer.id].children).toEqual([inner.id, innerCopy])
  expect(editor.state.doc.nodes[inner.id].transform).toEqual([1, 0, 0, 1, 10, 10])
  expect(world(innerCopy).slice(4)).toEqual([10 + 150 + 40, 410])
  expect(editor.state.doc.nodes[outer.id].width).toBe(10 + 150 + 40 + 150)
  editor.undo()

  editor.select([grouped.id])
  const groupedWorld = world(grouped.id)
  editor.duplicate()
  const groupedCopy = editor.state.selection[0]
  expect(allParents(editor.state.doc).get(groupedCopy)).toBe(group.id)
  expect(world(groupedCopy)[4] - groupedWorld[4]).toBeCloseTo(10, 8)
  expect(world(groupedCopy)[5] - groupedWorld[5]).toBeCloseTo(10, 8)
  expect(editor.state.doc.nodes[holder.id].width).toBe(300)
  expect(editor.state.doc.nodes[holder.id].height).toBe(200)
})

test('Ctrl+D and Command+D select only the copy of a top-level frame and park it one gap to the right', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  const doc = blank('shortcut frame'), frame = node('frame', 40, 70, 120, 90)
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  const editor = new Editor(doc); editors.push(editor)
  const press = (mod: 'ctrl' | 'meta', platform: 'linux' | 'mac') => dispatchEditorShortcut(editor, {
    key: 'd', code: 'KeyD', ctrlKey: mod === 'ctrl', metaKey: mod === 'meta', altKey: false, shiftKey: false,
    repeat: false, isComposing: false, defaultPrevented: false, target: null, preventDefault() {},
  }, { profile: 'figma-like', platform })
  editor.select([frame.id])
  expect(await press('ctrl', 'linux')).toBe(true)
  const copy = editor.state.selection[0]
  expect(editor.state.selection).toEqual([copy])
  expect(editor.state.doc.pages[0].children).toEqual([frame.id, copy])
  expect(worldMatrix(editor.state.doc, copy)).toEqual([1, 0, 0, 1, 40 + 120 + 40, 70])
  expect(editor.state.doc.nodes[frame.id].transform).toEqual([1, 0, 0, 1, 40, 70])
  editor.undo()
  editor.select([frame.id])
  expect(await press('meta', 'mac')).toBe(true)
  expect(editor.state.selection).toHaveLength(1)
  expect(editor.state.selection[0]).not.toBe(frame.id)
  expect(worldMatrix(editor.state.doc, editor.state.selection[0])).toEqual([1, 0, 0, 1, 40 + 120 + 40, 70])
})

test('Sketch ⌘D keeps +10,+10 for top-level frames while first ⌘D on top-level plain rectangles duplicates in place in both layouts', async () => {
  const doc = blank('layout shortcut'), frame = node('frame', 40, 70, 120, 90), shape = node('rectangle', 10, 20, 30, 40)
  doc.nodes[frame.id] = frame; doc.nodes[shape.id] = shape
  doc.pages[0].children = [frame.id, shape.id]
  interfacePreference.set({ uiMode: 'sketch' })
  const editor = new Editor(doc); editors.push(editor)
  const press = (uiMode: 'figma' | 'sketch') => dispatchEditorShortcut(editor, {
    key: 'd', code: 'KeyD', ctrlKey: false, metaKey: true, altKey: false, shiftKey: false,
    repeat: false, isComposing: false, defaultPrevented: false, target: null, preventDefault() {},
  }, { profile: uiMode === 'sketch' ? 'sketch-like' : 'figma-like', platform: 'mac', uiMode })
  editor.select([frame.id])
  expect(await press('sketch')).toBe(true)
  expect(worldMatrix(editor.state.doc, editor.state.selection[0])).toEqual([1, 0, 0, 1, 40 + 10, 70 + 10])
  editor.undo()
  editor.select([shape.id])
  expect(await press('sketch')).toBe(true)
  expect(worldMatrix(editor.state.doc, editor.state.selection[0])).toEqual([1, 0, 0, 1, 10, 20])
  editor.undo()
  interfacePreference.set({ uiMode: 'figma' })
  editor.select([shape.id])
  expect(await press('figma')).toBe(true)
  expect(worldMatrix(editor.state.doc, editor.state.selection[0])).toEqual([1, 0, 0, 1, 10, 20])
  editor.undo()
  expect(editor.state.doc).toEqual(doc)
})

test('Figma duplicate of an auto-layout child uses the flow gap, while an absolute child keeps +10,+10', () => {
  interfacePreference.set({ uiMode: 'figma' })
  const doc = blank('flow duplicate')
  const frame = node('frame', 0, 0, 400, 200)
  frame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 20, padding: [0, 0, 0, 0] }
  const flow = node('frame', 0, 0, 80, 30)
  const absolute = node('rectangle', 50, 60, 20, 20)
  absolute.sizing = { ...defaultSizing(), absolute: true }
  frame.children = [flow.id, absolute.id]
  doc.nodes = Object.fromEntries([frame, flow, absolute].map(n => [n.id, n]))
  doc.pages[0].children = [frame.id]
  const editor = new Editor(doc); editors.push(editor)
  const source = editor.state.doc.nodes[flow.id]
  editor.select([flow.id]); editor.duplicate()
  const copy = editor.state.selection[0]
  expect(editor.state.selection).toEqual([copy])
  expect(editor.state.doc.nodes[frame.id].children[0]).toBe(flow.id)
  expect(editor.state.doc.nodes[frame.id].children[1]).toBe(copy)
  expect(editor.state.doc.nodes[flow.id].transform).toEqual(source.transform)
  expect(editor.state.doc.nodes[copy].transform[4] - source.transform[4]).toBeCloseTo(source.width + 20, 6)
  expect(source.width + 20).not.toBeCloseTo(10, 6)
  editor.undo()
  const parked = editor.state.doc.nodes[absolute.id].transform
  editor.select([absolute.id]); editor.duplicate()
  const stepped = editor.state.doc.nodes[editor.state.selection[0]]
  expect(editor.state.selection).toHaveLength(1)
  expect(stepped.transform[4] - parked[4]).toBeCloseTo(10, 8)
  expect(stepped.transform[5] - parked[5]).toBeCloseTo(10, 8)
  editor.undo()
  editor.select([frame.id]); editor.duplicate()
  expect(worldMatrix(editor.state.doc, editor.state.selection[0]).slice(4)).toEqual([400 + 40, 0])
})

test('Option-copy in auto layout leaves source flow stationary, restores sizing at drop, and undoes once', () => {
  const {editor,frame,a,b}=fixture()
  editor.select([frame.id]);editor.autoLayout('horizontal')
  const before=editor.state.doc;editor.select([a.id]);editor.begin('Flow copy')
  const [copy]=editor.moveDuplication(true,[a.id])
  expect(editor.state.doc.nodes[a.id]).toEqual(before.nodes[a.id]);expect(editor.state.doc.nodes[b.id]).toEqual(before.nodes[b.id])
  expect(editor.state.doc.nodes[copy].sizing?.absolute).toBe(true)
  editor.finishMoveDuplication({x:1e5,y:1e5});editor.commit()
  expect(editor.state.doc.nodes[frame.id].children.at(-1)).toBe(copy)
  expect(editor.state.doc.nodes[copy].sizing).toEqual(before.nodes[a.id].sizing)
  editor.undo();expect(editor.state.doc).toEqual(before)

  // Real canvas release (finishCanvasMove) with Option-copy past the trailing edge also lands at end and preserves flow sizing.
  editor.select([a.id]);editor.begin('Flow canvas copy')
  const [canvasCopy]=editor.moveDuplication(true,[a.id])
  editor.finishCanvasMove({x:1e5,y:1e5},false,false,true);editor.commit()
  expect(editor.state.doc.nodes[frame.id].children.at(-1)).toBe(canvasCopy)
  expect(editor.state.doc.nodes[canvasCopy].sizing).toEqual(before.nodes[a.id].sizing)
  editor.undo();expect(editor.state.doc).toEqual(before)
})

test('Figma ⌘D shifts a section that starts above its parent and keeps world positions', () => {
  interfacePreference.set({ uiMode: 'figma' })
  const doc = blank('section origin'), section = node('section', 100, 200, 180, 90), frame = node('frame', 10, -20, 50, 40)
  section.children = [frame.id]
  doc.nodes = { [section.id]: section, [frame.id]: frame }; doc.pages[0].children = [section.id]
  const editor = new Editor(doc); editors.push(editor)
  const source = worldMatrix(editor.state.doc, frame.id)
  editor.select([frame.id]); editor.duplicate()
  const copy = worldMatrix(editor.state.doc, editor.state.selection[0])
  expect(copy[4] - source[4]).toBeCloseTo(90, 8)
  expect(copy[5]).toBeCloseTo(source[5], 8)
  expect(worldMatrix(editor.state.doc, frame.id)).toEqual(source)
  expect(editor.state.doc.nodes[section.id].transform.slice(4)).toEqual([100, 180])
  expect(editor.state.doc.nodes[section.id].width).toBe(180)
  expect(editor.state.doc.nodes[section.id].height).toBe(110)
})
