// Real Editor candidate/commit paths for the Sketch hotspot conversion menu; no Electron or GPU claim.
import { expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, node, paint, validateDocument } from './model'
import { canConvertToHotspot, convertSelectionToHotspot } from './sketch-prototype-actions'
import { isSketchHotspot } from './sketch-hotspot'

/** Wave 23D fixture: a `Btn` master frame with a visible `BtnBg` rectangle,
 * and one instance whose content the kernel materializes with `instanceOrigin`.
 * Returns the live projected document ids to select. */
function instanceFixture() {
  const doc = blank('5835 instance')
  const master = node('frame', 0, 0, 120, 60)
  master.name = 'Btn'
  master.fills = [paint('#ffffff')]
  master.component = { variants: {}, properties: {} }
  const masterBg = node('rectangle', 0, 0, 120, 60)
  masterBg.name = 'BtnBg'
  masterBg.fills = [paint('#3366ff')]
  master.children = [masterBg.id]
  const instance = node('frame', 200, 0, 120, 60)
  instance.name = 'Btn 实例'
  instance.fills = [paint('#ffffff')]
  instance.instance = { componentId: master.id, overrides: {}, propertyValues: {} }
  const plain = node('rectangle', 400, 0, 40, 40)
  plain.name = 'Plain'
  plain.fills = [paint('#00aa00')]
  doc.nodes[masterBg.id] = masterBg
  doc.nodes[instance.id] = instance
  doc.nodes[plain.id] = plain
  doc.nodes[master.id] = master
  doc.pages[0].children = [master.id, instance.id, plain.id]
  const editor = new Editor(doc)
  const live = editor.state.doc
  const bg = Object.values(live.nodes).find(candidate => candidate.name === 'BtnBg' && !!candidate.instanceOrigin)
  return { editor, live, bg }
}

/** A plain group wrapping the referenced master frame. */
function masterGroupFixture() {
  const doc = blank('5835 master group')
  const master = node('frame', 0, 0, 120, 60)
  master.name = 'Btn'
  master.component = { variants: {}, properties: {} }
  const group = node('group', 0, 0, 120, 60)
  group.name = '按钮组'
  group.children = [master.id]
  doc.nodes[master.id] = master
  doc.nodes[group.id] = group
  doc.pages[0].children = [group.id]
  const editor = new Editor(doc)
  return { editor, master, group }
}

test('#5835 组件实例内部的可见子层不能转换为热区', () => {
  const { editor, bg } = instanceFixture()
  try {
    expect(bg, '内核物化的 BtnBg 应带 instanceOrigin').toBeTruthy()
    editor.select([bg!.id])
    expect(canConvertToHotspot(editor)).toBe(false)
    expect(convertSelectionToHotspot(editor)).toBe(false)
    // The visible instance layer keeps its paint; no hotspot metadata lands.
    const after = editor.state.doc.nodes[bg!.id]
    expect(after.fills.map(fill => fill.color)).toEqual(['#3366ff'])
    expect(isSketchHotspot(editor.state.doc, after)).toBe(false)
    expect(editor.state.doc.prototype?.interactions[bg!.id]).toBeUndefined()
    validateDocument(structuredClone(editor.state.doc))
  } finally { editor.dispose() }
})

test('#5835 平常图层仍可转换热区，实例根与其余选择不受影响', () => {
  const { editor, live } = instanceFixture()
  try {
    const plain = Object.values(live.nodes).find(candidate => candidate.name === 'Plain')!
    editor.select([plain.id])
    expect(canConvertToHotspot(editor)).toBe(true)
    expect(convertSelectionToHotspot(editor)).toBe(true)
    expect(isSketchHotspot(editor.state.doc, editor.state.doc.nodes[plain.id])).toBe(true)
    editor.undo()
    // The instance root itself keeps its authored placement-only semantics.
    const instanceRoot = Object.values(editor.state.doc.nodes).find(candidate => !!candidate.instance)!
    editor.select([instanceRoot.id])
    expect(canConvertToHotspot(editor)).toBe(false)
  } finally { editor.dispose() }
})

test('#5835 包含被引用组件主源的编组不能转换为热区', () => {
  const { editor, master, group } = masterGroupFixture()
  try {
    editor.select([group.id])
    expect(canConvertToHotspot(editor)).toBe(false)
    expect(convertSelectionToHotspot(editor)).toBe(false)
    // The referenced master survives with its definition intact.
    expect(editor.state.doc.nodes[master.id]).toBeDefined()
    expect(editor.state.doc.nodes[master.id].component).toEqual({ variants: {}, properties: {} })
    expect(isSketchHotspot(editor.state.doc, editor.state.doc.nodes[group.id])).toBe(false)
    validateDocument(structuredClone(editor.state.doc))
  } finally { editor.dispose() }
})
