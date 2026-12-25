import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, defaultLayout, node, validateDocument, type DesignDocument, type Matrix } from './model'
import { allParents, apply, bounds, boxPoints, inverse, multiply, translate, worldMatrix } from './geometry'
import { interfacePreference } from './interface-preference'
import { createClip } from './animation'
import { initialPrototype, prototypeEvent } from './prototype'
import { dispatchEditorCommand } from './editor-commands'
import { componentFixture } from './component-fixtures'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})
function editor(doc: DesignDocument) {
  const instance = new Editor(doc)
  editors.push(instance)
  return instance
}
function closeMatrix(actual: Matrix, expected: Matrix) {
  actual.forEach((value, index) => expect(value).toBeCloseTo(expected[index], 8))
}

function autoLayoutFixture() {
  interfacePreference.set({ uiMode: 'figma' })
  const doc = blank('auto layout ops')
  const frame = node('frame', 0, 0, 400, 200)
  frame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 10, padding: [10, 10, 10, 10] }
  const a = node('rectangle', 20, 20, 60, 40)
  const b = node('ellipse', 100, 20, 50, 30)
  const c = node('rectangle', 180, 20, 30, 30)
  frame.children = [a.id, b.id, c.id]
  doc.nodes = Object.fromEntries([frame, a, b, c].map(item => [item.id, item]))
  doc.pages[0].children = [frame.id]
  return { doc, frame, a, b, c }
}

test('auto-layout grouping, framing, masking and ungrouping mutate atomically with valid structure', () => {
  {
    const { doc, frame, a, b } = autoLayoutFixture(), e = editor(doc), before = e.authoredDocument
    e.select([a.id, b.id])
    expect(e.group()).toMatchObject({ status: 'committed' })
    const groupId = e.state.selection[0]
    expect(e.state.doc.nodes[groupId]).toMatchObject({ kind: 'group', children: [a.id, b.id] })
    expect(allParents(e.state.doc).get(groupId)).toBe(frame.id)
    expect(e.state.doc.nodes[frame.id].layout?.mode).toBe('horizontal')
    expect(() => validateDocument(e.authoredDocument)).not.toThrow()
    e.undo(); expect(e.authoredDocument).toEqual(before)
  }
  {
    const { doc, frame, a, b } = autoLayoutFixture(), e = editor(doc), before = e.authoredDocument
    e.select([a.id, b.id])
    expect(e.group(false, undefined, 'frame')).toMatchObject({ status: 'committed' })
    const wrapId = e.state.selection[0]
    expect(e.state.doc.nodes[wrapId]).toMatchObject({ kind: 'frame', children: [a.id, b.id] })
    expect(allParents(e.state.doc).get(wrapId)).toBe(frame.id)
    expect(e.state.doc.nodes[wrapId].layout).toBeUndefined()
    expect(() => validateDocument(e.authoredDocument)).not.toThrow()
    e.undo(); expect(e.authoredDocument).toEqual(before)
  }
  {
    const { doc, frame, a, b } = autoLayoutFixture(), e = editor(doc), before = e.authoredDocument
    e.select([a.id, b.id])
    expect(e.group(true)).toMatchObject({ status: 'committed' })
    const wrapId = e.state.selection[0]
    expect(e.state.doc.nodes[wrapId].children).toEqual([a.id, b.id])
    expect(e.state.doc.nodes[e.state.doc.nodes[wrapId].children[0]].mask).toBe(true)
    expect(allParents(e.state.doc).get(wrapId)).toBe(frame.id)
    expect(() => validateDocument(e.authoredDocument)).not.toThrow()
    e.undo(); expect(e.authoredDocument).toEqual(before)
  }
  {
    const { doc, frame, a, b } = autoLayoutFixture(), e = editor(doc), before = e.authoredDocument
    e.select([a.id, b.id]); e.group()
    const groupId = e.state.selection[0]
    e.select([groupId])
    expect(e.ungroup()).toMatchObject({ status: 'committed' })
    expect(e.state.doc.nodes[groupId]).toBeUndefined()
    expect(e.state.doc.nodes[frame.id].children).toEqual([a.id, b.id, e.state.doc.nodes[frame.id].children[2]])
    expect(() => validateDocument(e.authoredDocument)).not.toThrow()
    e.undo(); expect(e.authoredDocument.nodes[groupId]).toBeDefined()
    e.undo(); expect(e.authoredDocument).toEqual(before)
  }
  {
    const { doc, frame, a, b, c } = autoLayoutFixture(), e = editor(doc), before = e.authoredDocument
    e.select([frame.id])
    expect(e.ungroup()).toMatchObject({ status: 'committed' })
    expect(e.state.doc.nodes[frame.id]).toBeUndefined()
    expect(e.state.doc.pages[0].children).toEqual([a.id, b.id, c.id])
    expect(() => validateDocument(e.authoredDocument)).not.toThrow()
    e.undo(); expect(e.authoredDocument).toEqual(before)
  }
})

test('auto-layout grouping of an instance root and ordinary sibling composes with merged #4412 structural guards', () => {
  interfacePreference.set({ uiMode: 'figma' })
  const { doc, ids } = componentFixture()
  const frame = node('frame', 0, 0, 600, 300)
  frame.layout = { ...defaultLayout(), mode: 'horizontal' }
  const shape = node('rectangle', 0, 0, 40, 40)
  doc.nodes[frame.id] = frame; doc.nodes[shape.id] = shape
  doc.pages[0].children = doc.pages[0].children.filter(id => id !== ids.a)
  frame.children = [ids.a, shape.id]
  doc.pages[0].children.push(frame.id)
  const e = editor(doc)
  e.select([ids.a, shape.id])
  expect(e.group()).toMatchObject({ status: 'committed' })
  const groupId = e.state.selection[0]
  expect(allParents(e.state.doc).get(groupId)).toBe(frame.id)
  expect(e.state.doc.nodes[groupId].children).toEqual([ids.a, shape.id])
  expect(() => validateDocument(e.authoredDocument)).not.toThrow()
  e.select([groupId])
  expect(e.ungroup()).toMatchObject({ status: 'committed' })
  expect(e.state.doc.nodes[groupId]).toBeUndefined()
  expect(() => validateDocument(e.authoredDocument)).not.toThrow()
})

test('cross-parent grouping that moves a layer out of an auto-layout parent still fails closed', () => {
  interfacePreference.set({ uiMode: 'figma' })
  const { doc, frame, a } = autoLayoutFixture()
  const outside = node('rectangle', 500, 500, 30, 30)
  doc.nodes[outside.id] = outside; doc.pages[0].children.push(outside.id)
  const e = editor(doc), before = e.authoredDocument
  e.select([outside.id, a.id])
  expect(e.group()).toMatchObject({ status: 'rejected', code: 'unsupported_layout_topology' })
  expect(e.authoredDocument).toBe(before)
  expect(e.canUndo).toBe(false)
})

test('Sections cannot be wrapped by group, frame or mask in Figma and Figma section-selection wraps valid layers', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  const doc = blank('section guards')
  const section = node('section', 0, 0, 200, 120)
  const rect = node('rectangle', 300, 0, 40, 40)
  doc.nodes = { [section.id]: section, [rect.id]: rect }
  doc.pages[0].children = [section.id, rect.id]
  const e = editor(doc), before = e.authoredDocument
  e.select([section.id])
  expect(e.group()).toMatchObject({ status: 'rejected', code: 'invalid_parent' })
  expect(e.group(false, undefined, 'frame')).toMatchObject({ status: 'rejected', code: 'invalid_parent' })
  e.select([section.id, rect.id])
  expect(e.group(true)).toMatchObject({ status: 'rejected', code: 'invalid_parent' })
  expect(e.authoredDocument).toBe(before)
  expect(e.canUndo).toBe(false)

  e.select([rect.id])
  await dispatchEditorCommand(e, 'section-selection')
  const wrapperId = e.state.selection[0]
  expect(wrapperId).not.toBe(rect.id)
  expect(e.state.doc.nodes[wrapperId]).toMatchObject({ kind: 'section', children: [rect.id] })
  expect(e.state.doc.nodes[wrapperId].width).toBeCloseTo(rect.width, 8)
  expect(e.state.doc.nodes[wrapperId].height).toBeCloseTo(rect.height, 8)
  const beforeWorld = worldMatrix(before, rect.id), afterWorld = worldMatrix(e.state.doc, rect.id)
  closeMatrix(afterWorld, beforeWorld)
  expect(() => validateDocument(e.authoredDocument)).not.toThrow()
  e.undo()
  expect(e.authoredDocument).toEqual(before)
})

test('convert-section drops frame-only 3D metadata and remains reversible', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  const doc = blank('convert 3d section'); doc.schemaVersion = 24
  const frame = node('frame', 100, 100, 200, 160), child = node('rectangle', 20, 30, 40, 50)
  frame.children = [child.id]
  frame.spatial = { pose: { rotateX: 22, rotateY: 18, rotateZ: 0, depth: 60, origin: [0.5, 0.5], visible: true, backfaceVisible: true } }
  doc.nodes = { [frame.id]: frame, [child.id]: child }; doc.pages[0].children = [frame.id]
  const e = editor(doc), before = e.authoredDocument, childWorld = worldMatrix(before, child.id)
  e.select([frame.id])
  await dispatchEditorCommand(e, 'convert-section')
  expect(e.state.doc.nodes[frame.id].kind).toBe('section')
  expect(e.state.doc.nodes[frame.id].spatial).toBeUndefined()
  closeMatrix(worldMatrix(e.state.doc, child.id), childWorld)
  expect(() => validateDocument(e.authoredDocument)).not.toThrow()
  e.undo()
  expect(e.authoredDocument).toEqual(before)
})

test('nested section prototype navigation resolves inner frames and retains per-section history', () => {
  const doc = blank('nested sections'); doc.schemaVersion = 20
  const outer = node('section', 0, 0, 500, 400), inner = node('section', 20, 20, 400, 300)
  const a = node('frame', 30, 30, 100, 80), b = node('frame', 180, 30, 100, 80), external = node('frame', 600, 0, 100, 80)
  inner.children = [a.id, b.id]; outer.children = [inner.id]; doc.nodes = Object.fromEntries([outer, inner, a, b, external].map(item => [item.id, item]))
  doc.pages[0].children = [outer.id, external.id]
  const go = (state: ReturnType<typeof initialPrototype>, source: string, target: string) =>
    prototypeEvent(doc, state, source, 'click', { trigger: 'click', actions: [{ kind: 'navigate', target, transitionStyle: 'none' }] })
  let state = initialPrototype(doc, a.id)
  state = go(state, a.id, b.id)
  expect(state.current).toBe(b.id)
  state = go(state, b.id, external.id)
  expect(state.current).toBe(external.id)
  expect(state.sectionHistory).toMatchObject({ [outer.id]: b.id, [inner.id]: b.id })
  expect(go(state, external.id, outer.id).current).toBe(b.id)
  expect(go(state, external.id, inner.id).current).toBe(b.id)
  const innerOnly = { ...state, current: external.id, sectionHistory: { [inner.id]: b.id } }
  expect(go(innerOnly, external.id, outer.id).current).toBe(b.id)
  const fresh = { ...initialPrototype(doc, a.id), current: external.id, sectionHistory: {} }
  expect(go(fresh, external.id, outer.id).current).toBe(a.id)
})

function swapFixture() {
  const doc = blank('swap clipboard'); doc.schemaVersion = 38
  const a = node('frame', 0, 0, 100, 80), b = node('frame', 200, 0, 100, 80)
  a.name = 'A'; b.name = 'B'
  doc.nodes = { [a.id]: a, [b.id]: b }; doc.pages[0].children = [a.id, b.id]
  doc.prototype = { interactions: { [a.id]: [{ trigger: 'click', actions: [{ kind: 'swap-with', target: b.id, transitionStyle: 'dissolve', durationMs: 100 }] }] } }
  return { doc, a, b }
}

test('copy/paste and page duplication remap swap-with targets inside the copied graph', () => {
  const f = swapFixture(), source = editor(f.doc)
  source.select([f.a.id, f.b.id])
  const packet = source.exportClipboard()
  expect(packet).toBeTruthy()
  const destination = editor(blank('swap target'))
  destination.importClipboard(packet ?? '')
  destination.paste(true)
  const [ca, cb] = destination.state.selection
  expect(ca).not.toBe(f.a.id); expect(cb).not.toBe(f.b.id)
  expect(destination.state.doc.prototype?.interactions[ca]?.[0]?.actions[0]).toMatchObject({ kind: 'swap-with', target: cb })
  expect(source.authoredDocument.prototype?.interactions[f.a.id]?.[0]?.actions[0]).toMatchObject({ target: f.b.id })
})

test('copying one swap-with source without its destination drops the link while Cut rejects it', () => {
  const f = swapFixture(), source = editor(f.doc)
  source.select([f.a.id])
  const packet = source.exportClipboard()
  expect(packet).toBeTruthy()
  expect(packet).not.toContain(f.b.id)
  expect(source.authoredDocument).toEqual(f.doc)
  expect(() => source.exportClipboard(true)).toThrow('选区外目标')
})

function animatedPrototypeFixture() {
  const doc = blank('clip remap'); doc.schemaVersion = 38
  const page = doc.pages[0]
  const frame = node('frame', 0, 0, 300, 200)
  const button = node('rectangle', 10, 10, 50, 30), orb = node('ellipse', 100, 50, 40, 40)
  button.name = 'Play button'; orb.name = 'Orb'
  frame.children = [button.id, orb.id]
  doc.nodes = { [frame.id]: frame, [button.id]: button, [orb.id]: orb }
  page.children = [frame.id]
  const clip = createClip(doc, page.id, [orb.id])
  doc.animations = [clip]
  doc.prototype = { interactions: { [button.id]: [{ trigger: 'click', actions: [
    { kind: 'play-animation', clipId: clip.id },
    { kind: 'if', expression: { kind: 'literal', value: true },
      thenActions: [{ kind: 'pause-animation', clipId: clip.id }],
      elseActions: [{ kind: 'stop-animation', clipId: clip.id }] },
  ] }] } }
  return { doc, page, frame, button, orb, clip }
}

test('copy/paste remaps animation clip ids in play, pause and stop actions including nested branches', () => {
  const f = animatedPrototypeFixture(), source = editor(f.doc)
  source.select([f.button.id, f.orb.id])
  const packet = source.exportClipboard()
  expect(packet).toBeTruthy()
  const destination = editor(blank('animated paste'))
  destination.importClipboard(packet ?? '')
  destination.paste(true)
  const newClip = destination.state.doc.animations?.[0]
  expect(newClip).toBeDefined()
  expect(newClip?.id).not.toBe(f.clip.id)
  const buttonCopy = destination.state.selection.find(id => destination.state.doc.nodes[id].kind === 'rectangle')
  const actions = buttonCopy ? destination.state.doc.prototype?.interactions[buttonCopy]?.[0]?.actions : undefined
  expect(actions?.[0]).toMatchObject({ kind: 'play-animation', clipId: newClip?.id })
  expect(actions?.[1]?.thenActions?.[0]).toMatchObject({ kind: 'pause-animation', clipId: newClip?.id })
  expect(actions?.[1]?.elseActions?.[0]).toMatchObject({ kind: 'stop-animation', clipId: newClip?.id })
})

test('duplicating a page remaps animation clip ids on copied play actions without touching the source page', () => {
  const f = animatedPrototypeFixture(), source = editor(f.doc)
  const originalPage = f.page.id
  source.duplicatePage(originalPage)
  const newPage = source.state.doc.pages.find(page => page.id !== originalPage)
  expect(newPage).toBeDefined()
  const newClip = source.state.doc.animations?.find(clip => clip.id !== f.clip.id)
  expect(newClip).toBeDefined()
  expect(newClip?.pageId).toBe(newPage?.id)
  const copiedButton = source.state.doc.nodes[newPage?.children[0] ?? '']
  const descendants: string[] = []
  const visit = (id: string) => { const n = source.state.doc.nodes[id]; if (!n) return; descendants.push(id); n.children.forEach(visit) }
  visit(copiedButton?.id ?? '')
  const copyButtonId = descendants.find(id => source.state.doc.nodes[id].kind === 'rectangle')
  const actions = copyButtonId ? source.state.doc.prototype?.interactions[copyButtonId]?.[0]?.actions : undefined
  expect(actions?.[0]).toMatchObject({ kind: 'play-animation', clipId: newClip?.id })
  expect(actions?.[1]?.thenActions?.[0]).toMatchObject({ kind: 'pause-animation', clipId: newClip?.id })
  expect(actions?.[1]?.elseActions?.[0]).toMatchObject({ kind: 'stop-animation', clipId: newClip?.id })
  expect(source.state.doc.prototype?.interactions[f.button.id]?.[0]?.actions[0]).toMatchObject({ clipId: f.clip.id })
})

test('pasting an animated root into a transformed container selects the outer animation wrapper', () => {
  interfacePreference.set({ uiMode: 'figma' })
  const doc = blank('wrapper selection'); doc.schemaVersion = 38
  const page = doc.pages[0]
  const target = node('frame', 100, 50, 300, 200)
  target.transform = [0, 1, -1, 0, 100, 50]
  const orb = node('ellipse', 10, 10, 40, 40); orb.name = 'Orb'
  doc.nodes = { [target.id]: target, [orb.id]: orb }; page.children = [target.id, orb.id]
  const clip = createClip(doc, page.id, [orb.id]); doc.animations = [clip]
  const e = editor(doc)
  e.select([orb.id]); e.copy()
  e.select([target.id]); e.paste(true)
  expect(e.state.selection).toHaveLength(1)
  const wrapperId = e.state.selection[0]
  const wrapper = e.state.doc.nodes[wrapperId]
  expect(wrapper).toMatchObject({ kind: 'group' })
  expect(wrapper.children).toHaveLength(1)
  expect(allParents(e.state.doc).get(wrapperId)).toBe(target.id)
  expect(wrapper.children[0]).not.toBe(orb.id)
  expect(e.state.doc.nodes[orb.id]).toEqual(doc.nodes[orb.id])
  const pastedClip = e.state.doc.animations?.find(item => item.id !== clip.id)
  expect(pastedClip?.tracks[0]?.nodeId).toBe(wrapper.children[0])
})

function repeatFixture() {
  interfacePreference.set({ uiMode: 'figma' })
  const doc = blank('repeat resilience'); doc.schemaVersion = 15
  const frame = node('frame', 0, 0, 500, 500)
  const item = node('rectangle', 10, 20, 30, 40); item.name = 'Item'
  frame.children = [item.id]
  doc.nodes = { [frame.id]: frame, [item.id]: item }; doc.pages[0].children = [frame.id]
  return { doc, frame, item }
}

test('Cmd+D smart repeat survives resize, transform scale/mirror and baked scale', () => {
  const { doc, item } = repeatFixture(), e = editor(doc)
  // Step 1: resize progression (#4966 / #6564) carries both displacement and size ratio.
  e.select([item.id]); e.duplicate()
  let current = e.state.selection[0]
  expect(e.duplicationRepeat()).not.toBeNull()
  e.update([current], { width: 60, height: 80 })
  expect(e.duplicationRepeat()).not.toBeNull()
  let world = worldMatrix(e.state.doc, current)
  e.duplicate()
  current = e.state.selection[0]
  expect(e.state.doc.nodes[current]).toMatchObject({ width: 120, height: 160 })
  closeMatrix(worldMatrix(e.state.doc, current), multiply(translate(10, 10), world))

  // Step 2: mirroring composes the similarity delta onto the active repeat chain.
  const box = bounds(boxPoints({ x: 0, y: 0, width: e.state.doc.nodes[current].width, height: e.state.doc.nodes[current].height }).map(point => apply(worldMatrix(e.state.doc, current), point)))
  const mirror: Matrix = [-1, 0, 0, 1, 2 * (box.x + box.width / 2), 0]
  e.transformSelection(mirror)
  let repeat = e.duplicationRepeat()
  expect(repeat).not.toBeNull()
  world = worldMatrix(e.state.doc, current)
  let expectedDelta = multiply(world, inverse(repeat!.reference.get(current)!))
  e.duplicate()
  current = e.state.selection[0]
  expect(e.state.doc.nodes[current]).toMatchObject({ width: 240, height: 320 })
  closeMatrix(worldMatrix(e.state.doc, current), multiply(expectedDelta, world))

  // Step 3: transform scale composes the scaled similarity delta.
  e.transformSelection([2, 0, 0, 2, 0, 0])
  repeat = e.duplicationRepeat()
  expect(repeat).not.toBeNull()
  world = worldMatrix(e.state.doc, current)
  expectedDelta = multiply(world, inverse(repeat!.reference.get(current)!))
  e.duplicate()
  current = e.state.selection[0]
  expect(e.state.doc.nodes[current]).toMatchObject({ width: 480, height: 640 })
  closeMatrix(worldMatrix(e.state.doc, current), multiply(expectedDelta, world))

  // Step 4: baked scaleSelection(2) survives repeat and progresses by the combined size ratio.
  e.select([current])
  expect(e.scaleSelection(2)).toBe(true)
  repeat = e.duplicationRepeat()
  expect(repeat).not.toBeNull()
  const refSize = repeat!.referenceSizes!.get(current)!
  const bakedWidth = e.state.doc.nodes[current].width
  const bakedHeight = e.state.doc.nodes[current].height
  world = worldMatrix(e.state.doc, current)
  expectedDelta = multiply(world, inverse(repeat!.reference.get(current)!))
  e.duplicate()
  const next = e.state.selection[0]
  expect(e.state.doc.nodes[next].width).toBeCloseTo(bakedWidth * (bakedWidth / refSize.width), 8)
  expect(e.state.doc.nodes[next].height).toBeCloseTo(bakedHeight * (bakedHeight / refSize.height), 8)
  closeMatrix(worldMatrix(e.state.doc, next), multiply(expectedDelta, world))
})

test('Cmd+D smart repeat survives Figma section expansion and ancestor section resize', () => {
  interfacePreference.set({ uiMode: 'figma' })
  const doc = blank('section repeat'); doc.schemaVersion = 15
  const section = node('section', 100, 200, 180, 90), frame = node('frame', 10, -20, 50, 40)
  section.children = [frame.id]
  doc.nodes = { [section.id]: section, [frame.id]: frame }; doc.pages[0].children = [section.id]
  const e = editor(doc)
  e.select([frame.id]); e.duplicate()
  const first = e.state.selection[0]
  expect(e.duplicationRepeat()).not.toBeNull()
  const firstWorld = worldMatrix(e.state.doc, first)
  e.duplicate()
  const second = e.state.selection[0]
  expect(e.state.doc.nodes[section.id].width).toBeGreaterThan(180)
  closeMatrix(worldMatrix(e.state.doc, second), multiply(translate(90, 0), firstWorld))
  expect(e.duplicationRepeat()).not.toBeNull()
  e.update([section.id], { width: e.state.doc.nodes[section.id].width + 40 })
  expect(e.duplicationRepeat()).not.toBeNull()
  const currentWorld = worldMatrix(e.state.doc, second)
  e.duplicate()
  const third = e.state.selection[0]
  closeMatrix(worldMatrix(e.state.doc, third), multiply(translate(90, 0), currentWorld))
})

test('non-size edits on a repeated root still clear smart repeat', () => {
  const { doc, item } = repeatFixture(), e = editor(doc)
  e.select([item.id]); e.duplicate()
  const copy = e.state.selection[0]
  e.update([copy], { name: 'Renamed' })
  expect(e.duplicationRepeat()).toBeNull()
  const current = worldMatrix(e.state.doc, copy)
  e.duplicate()
  closeMatrix(worldMatrix(e.state.doc, e.state.selection[0]), multiply(translate(10, 10), current))
})
