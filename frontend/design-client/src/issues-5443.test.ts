import { installTestGlobals } from './test-dom'
import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, defaultLayout, defaultSizing, node } from './model'
import { allParents, worldMatrix } from './geometry'
import { insertInstance, stampKeys } from './components'
import { canvasDropFrame } from './canvas-drop'
import { dispatchEditorCommand } from './editor-commands'
import { interfacePreference } from './interface-preference'
import { kernelLayout } from './kernel/picking'
import { applyPasteOverPlan, planPasteOverSelection } from './paste-over-selection'

const editors: Editor[] = []
function track(editor: Editor) { editors.push(editor); return editor }
afterEach(() => { editors.splice(0).forEach(editor => editor.dispose()); interfacePreference.reset(); vi.unstubAllGlobals() })

function mainComponentFixture() {
  const doc = blank('main component child copy')
  const card = node('frame', 40, 40, 200, 160)
  card.name = 'CardComp'
  const icon = node('rectangle', 10, 10, 40, 40)
  icon.name = 'Icon'
  card.children = [icon.id]
  doc.nodes = { [card.id]: card, [icon.id]: icon }
  doc.pages[0].children = [card.id]
  const editor = track(new Editor(doc))
  editor.select([card.id])
  editor.createComponent()
  return { editor, icon, componentId: editor.state.selection[0] }
}

test('#5443 main component child duplicate/copy-paste/paste-over/alt-drag create valid sibling layers', () => {
  {
    const { editor, icon, componentId } = mainComponentFixture()
    editor.select([icon.id])
    const result = editor.duplicate()
    expect(result?.status).toBe('committed')
    const copy = editor.state.selection[0]
    expect(copy).not.toBe(icon.id)
    expect(allParents(editor.state.doc).get(copy)).toBe(componentId)
    expect(editor.state.doc.nodes[componentId].children).toHaveLength(2)
    expect(() => kernelLayout(editor.state.doc)).not.toThrow()
  }
  {
    const { editor, icon, componentId } = mainComponentFixture()
    editor.select([icon.id])
    editor.copy()
    editor.pasteToSelection()
    const copy = editor.state.selection[0]
    expect(copy).not.toBe(icon.id)
    expect(allParents(editor.state.doc).get(copy)).toBe(componentId)
    expect(editor.state.doc.nodes[componentId].children).toHaveLength(2)
    expect(() => kernelLayout(editor.state.doc)).not.toThrow()
  }
  {
    const { editor, icon, componentId } = mainComponentFixture()
    editor.select([icon.id])
    const packet = editor.exportClipboard()!
    const before = editor.state.doc
    const plan = planPasteOverSelection(before, editor.state.page, [icon.id], packet, 'figma-like')
    const result = editor.change('覆盖粘贴', draft => applyPasteOverPlan(draft, before, plan.document), plan.selection)
    expect(result?.status).toBe('committed')
    expect(editor.state.selection).toHaveLength(1)
    const copy = editor.state.selection[0]
    expect(copy).not.toBe(icon.id)
    expect(allParents(editor.state.doc).get(copy)).toBe(componentId)
    expect(() => kernelLayout(editor.state.doc)).not.toThrow()
  }
  {
    const { editor, icon, componentId } = mainComponentFixture()
    editor.select([icon.id])
    editor.begin('拖动复制')
    const [copy] = editor.moveDuplication(true, [icon.id])
    expect(copy).toBeTruthy()
    expect(copy).not.toBe(icon.id)
    expect(allParents(editor.state.doc).get(copy)).toBe(componentId)
    expect(() => kernelLayout(editor.state.doc)).not.toThrow()
    editor.cancel()
  }
})

function variantSetFixture() {
  const doc = blank('variant paste')
  const set = node('frame', 40, 40, 240, 120)
  set.name = 'ButtonSet'
  set.componentSet = true
  const v1 = node('frame', 16, 16, 80, 40)
  v1.name = 'State=Default'
  v1.component = { variants: { State: 'Default' }, properties: {} }
  const v2 = node('frame', 128, 16, 80, 40)
  v2.name = 'State=Hover'
  v2.component = { variants: { State: 'Hover' }, properties: {} }
  set.children = [v1.id, v2.id]
  const rect = node('rectangle', 360, 40, 40, 30)
  doc.nodes = { [set.id]: set, [v1.id]: v1, [v2.id]: v2, [rect.id]: rect }
  doc.pages[0].children = [set.id, rect.id]
  stampKeys(doc, v1.id)
  stampKeys(doc, v2.id)
  return { editor: track(new Editor(doc)), doc, set, v1, v2, rect }
}

test('#5443 component-set variant paste lands outside the set and rectangle paste skips component set', () => {
  {
    const { editor, set, v1 } = variantSetFixture()
    editor.select([v1.id])
    editor.copy()
    editor.pasteToSelection()
    expect(editor.state.doc.nodes[set.id].children).toEqual([v1.id, set.children[1]])
    const pasted = editor.state.selection[0]
    expect(pasted).not.toBe(v1.id)
    expect(allParents(editor.state.doc).get(pasted)).toBe(editor.state.page)
    expect(editor.state.doc.nodes[pasted].instance?.componentId).toBe(v1.id)
    expect(() => kernelLayout(editor.state.doc)).not.toThrow()
  }
  {
    const { editor, set, rect } = variantSetFixture()
    editor.select([rect.id])
    editor.copy()
    editor.select([set.id])
    editor.pasteToSelection()
    expect(editor.state.doc.nodes[set.id].children).toHaveLength(2)
    const pasted = editor.state.selection[0]
    expect(allParents(editor.state.doc).get(pasted)).toBe(editor.state.page)
    expect(() => kernelLayout(editor.state.doc)).not.toThrow()
  }
})

test('#5443 canvas drop skips cyclic component target and nested main component', () => {
  const doc = blank('cycle drop')
  const main = node('frame', 0, 0, 200, 200)
  main.name = 'Main'
  main.component = { variants: {}, properties: {} }
  const dot = node('rectangle', 10, 10, 30, 30)
  main.children = [dot.id]
  doc.nodes = { [main.id]: main, [dot.id]: dot }
  doc.pages[0].children = [main.id]
  stampKeys(doc, main.id)
  const instance = insertInstance(doc, main.id, doc.pages[0].id, { x: 300, y: 0 })
  const other = node('frame', 520, 0, 200, 200)
  other.name = 'OtherMain'
  other.component = { variants: {}, properties: {} }
  doc.nodes[other.id] = other
  doc.pages[0].children = [main.id, instance, other.id]
  stampKeys(doc, other.id)
  const editor = track(new Editor(doc))
  expect(canvasDropFrame(editor.state.doc, editor.state.page, [instance], { x: 100, y: 100 })).toBeUndefined()
  expect(canvasDropFrame(editor.state.doc, editor.state.page, [main.id], { x: 620, y: 100 })).toBeUndefined()
  editor.select([instance])
  editor.begin('Move instance')
  const preview = editor.preview({ [instance]: { transform: [1, 0, 0, 1, 60, 60] } }, {
    ids: [instance], point: { x: 100, y: 100 }, force: false, preserveParent: false,
  })
  expect(preview).toBe(true)
  editor.cancel()
})

test('#5443 pasting a Section into a plain Frame is redirected outside the Frame', () => {
  const doc = blank('section paste')
  const frame = node('frame', 80, 80, 300, 260)
  const section = node('section', 500, 80, 120, 100)
  doc.nodes = { [frame.id]: frame, [section.id]: section }
  doc.pages[0].children = [frame.id, section.id]
  const editor = track(new Editor(doc))
  editor.select([section.id])
  editor.copy()
  editor.select([frame.id])
  editor.pasteToSelection()
  expect(editor.state.doc.nodes[frame.id].children).toEqual([])
  const pasted = editor.state.selection[0]
  expect(pasted).not.toBe(section.id)
  expect(allParents(editor.state.doc).get(pasted)).toBe(editor.state.page)
  expect(editor.state.doc.nodes[pasted].kind).toBe('section')
  expect(() => kernelLayout(editor.state.doc)).not.toThrow()
})

test('#5443 near-edge in-frame paste keeps the source position instead of jumping backwards', () => {
  const doc = blank('near edge')
  const frame = node('frame', 0, 0, 200, 200)
  const child = node('rectangle', 35, 35, 160, 160)
  frame.children = [child.id]
  doc.nodes = { [frame.id]: frame, [child.id]: child }
  doc.pages[0].children = [frame.id]
  const editor = track(new Editor(doc))
  editor.select([child.id])
  editor.copy()
  editor.pasteToSelection()
  const copy = editor.state.doc.nodes[editor.state.selection[0]]
  expect(allParents(editor.state.doc).get(copy.id)).toBe(frame.id)
  expect(copy.transform[4]).toBeCloseTo(35, 8)
  expect(copy.transform[5]).toBeCloseTo(35, 8)
  // The OS clipboard roundtrip preserves the same in-frame placement.
  const packet = editor.exportClipboard()!
  editor.importClipboard(packet)
  editor.select([frame.id])
  editor.pasteToSelection()
  const round = editor.state.doc.nodes[editor.state.selection[0]]
  expect(allParents(editor.state.doc).get(round.id)).toBe(frame.id)
  expect(round.transform[4]).toBeCloseTo(35, 8)
  expect(round.transform[5]).toBeCloseTo(35, 8)
})

test('#5443 paste clears flow fill/absolute sizing outside an auto-layout container', () => {
  const doc = blank('sizing leak')
  const layoutFrame = node('frame', 0, 0, 300, 200)
  layoutFrame.layout = { ...defaultLayout(), mode: 'horizontal' }
  const child = node('rectangle', 10, 10, 40, 30)
  child.sizing = { ...defaultSizing(), width: 'fill', height: 'fixed', absolute: true }
  layoutFrame.children = [child.id]
  const plainFrame = node('frame', 400, 0, 200, 160)
  doc.nodes = { [layoutFrame.id]: layoutFrame, [child.id]: child, [plainFrame.id]: plainFrame }
  doc.pages[0].children = [layoutFrame.id, plainFrame.id]
  const editor = track(new Editor(doc))
  editor.select([child.id])
  editor.copy()
  editor.select([])
  editor.paste()
  const pageCopy = editor.state.doc.nodes[editor.state.selection[0]]
  expect(pageCopy.sizing?.width).not.toBe('fill')
  expect(pageCopy.sizing?.absolute).toBe(false)
  expect(() => kernelLayout(editor.state.doc)).not.toThrow()

  editor.select([child.id])
  editor.copy()
  editor.select([plainFrame.id])
  editor.pasteToSelection()
  const frameCopy = editor.state.doc.nodes[editor.state.selection[0]]
  expect(allParents(editor.state.doc).get(frameCopy.id)).toBe(plainFrame.id)
  expect(frameCopy.sizing?.width).not.toBe('fill')
  expect(frameCopy.sizing?.absolute).toBe(false)
  expect(() => kernelLayout(editor.state.doc)).not.toThrow()

  editor.select([child.id])
  const packet = editor.exportClipboard()!
  const before = editor.state.doc
  const plan = planPasteOverSelection(before, editor.state.page, [plainFrame.id], packet, 'figma-like')
  const overCopy = plan.document.nodes[plan.selection[0]]
  expect(overCopy.sizing?.width).not.toBe('fill')
  expect(overCopy.sizing?.absolute).toBe(false)
})

test('#5443 offscreen design-layer paste lands at viewport center', async () => {
  const doc = blank('offscreen paste')
  const rect = node('rectangle', 1000, 1000, 60, 40)
  doc.nodes = { [rect.id]: rect }
  doc.pages[0].children = [rect.id]
  const editor = track(new Editor(doc))
  interfacePreference.set({ uiMode: 'figma' })
  editor.select([rect.id])
  const packet = editor.exportClipboard()!
  installTestGlobals({ navigator: {
    clipboard: {
      readText: async () => 'FORMA-NODES-V1\n' + packet,
      writeText: async () => {},
    },
  } })
  editor.set({ view: { x: 0, y: 0, zoom: 1 } })
  await dispatchEditorCommand(editor, 'paste')
  const pasted = editor.state.doc.nodes[editor.state.selection[0]]
  expect(pasted).toBeDefined()
  expect(pasted.id).not.toBe(rect.id)
  expect(pasted.transform[4] + pasted.width / 2).toBeCloseTo(400, 8)
  expect(pasted.transform[5] + pasted.height / 2).toBeCloseTo(300, 8)
  expect(worldMatrix(editor.state.doc, pasted.id)[4]).toBeCloseTo(pasted.transform[4], 8)
})
