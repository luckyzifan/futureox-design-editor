import { expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, node, uid, validateDocument } from './model'
import { initialPrototype } from './prototype'
import {
  addPrototypeFlow, defaultPrototypeNavigateTarget, presentationFrame, prototypeFlowsOnPage,
  removePrototypeFlow, topLevelPrototypeTargets, updatePrototypeFlow,
} from './prototype-flows'

function fixture() {
  const doc = blank()
  const [first, second, third] = [node('frame'), node('frame'), node('frame')]
  doc.nodes = { [first.id]: first, [second.id]: second, [third.id]: third }
  doc.pages[0].children = [first.id, second.id, third.id]
  return { doc, page: doc.pages[0].id, first: first.id, second: second.id, third: third.id }
}

test('named flows preserve the legacy default, support rename and move, and play at the chosen frame', () => {
  const { doc, page, first, second, third } = fixture()
  doc.schemaVersion = 4
  doc.prototype = { startNode: first, interactions: {} }
  const editor = new Editor(doc)
  editor.change('Add a second start', draft => addPrototypeFlow(draft, page, second))
  expect(editor.state.doc.schemaVersion).toBe(35)
  const flows = () => prototypeFlowsOnPage(editor.state.doc, page)
  expect(flows().map(flow => flow.startNode)).toEqual([first, second])
  expect(initialPrototype(editor.state.doc, second, page).current).toBe(second)
  editor.change('Rename the old start', draft => updatePrototypeFlow(draft, page, '', { name: 'Browse' }))
  expect(initialPrototype(editor.state.doc).current).toBe(first)
  expect(flows()[0]).toMatchObject({ name: 'Browse', startNode: first })
  const id = flows()[1].id
  editor.change('Move the second start', draft => updatePrototypeFlow(draft, page, id, { startNode: third }))
  expect(flows()[1]).toMatchObject({ id, startNode: third })
  editor.change('Delete the flow', draft => removePrototypeFlow(draft, page, id))
  expect(flows()).toHaveLength(1)
  editor.undo()
  expect(flows()[1].startNode).toBe(third)
  editor.dispose()
})

test('duplicate remaps flow identities and frame deletion prunes only the affected start', () => {
  const { doc, page, first, second } = fixture()
  const editor = new Editor(doc)
  editor.change('Two starts', draft => {
    addPrototypeFlow(draft, page, first)
    addPrototypeFlow(draft, page, second)
  })
  editor.select([first])
  editor.duplicate()
  const duplicate = editor.state.selection[0]
  expect(duplicate).not.toBe(first)
  const flows = () => prototypeFlowsOnPage(editor.state.doc, page)
  expect(flows().map(flow => flow.startNode)).toEqual([first, second, duplicate])
  expect(new Set(flows().map(flow => flow.id)).size).toBe(3)
  editor.remove()
  expect(flows().map(flow => flow.startNode)).toEqual([first, second])
  editor.undo()
  expect(flows().map(flow => flow.startNode)).toEqual([first, second, duplicate])
  editor.dispose()
})

test('navigate defaults choose another top-level frame on the current page', () => {
  const doc = blank('Navigate defaults')
  const mask = node('group', 10, 10, 100, 80); mask.name = 'Mask group'
  const home = node('frame', 0, 0, 240, 480); home.name = 'ProtoHome'
  const nested = node('frame', 20, 20, 100, 80); nested.name = 'Nested frame'
  const button = node('rectangle', 24, 24, 80, 40); button.name = 'GoDetailBtn'
  const detail = node('frame', 300, 0, 240, 480); detail.name = 'ProtoDetail'
  const section = node('section', 600, 0, 260, 520)
  const sectionFrame = node('frame', 24, 24, 200, 300); sectionFrame.name = 'Section frame'
  section.children = [sectionFrame.id]
  const loose = node('rectangle', 900, 0, 80, 40); loose.name = 'Loose shape'
  home.children = [nested.id, button.id]
  for (const item of [mask, home, nested, button, detail, section, sectionFrame, loose]) doc.nodes[item.id] = item
  doc.pages[0].children = [mask.id, home.id, detail.id, section.id, loose.id]
  const page = doc.pages[0].id
  const otherPage = { id: uid(), name: 'Other page', background: '#ffffff', children: [] as string[] }
  const otherFrame = node('frame', 0, 0, 200, 200); otherFrame.name = 'Other page frame'
  otherPage.children = [otherFrame.id]
  doc.nodes[otherFrame.id] = otherFrame
  doc.pages.push(otherPage)

  expect(topLevelPrototypeTargets(doc, page).map(node => node.id)).toEqual([
    home.id, detail.id, section.id, sectionFrame.id,
  ])
  expect(defaultPrototypeNavigateTarget(doc, page, button.id)).toBe(detail.id)
  expect(defaultPrototypeNavigateTarget(doc, page, home.id)).toBe(detail.id)
  // A loose top-level layer deterministically falls back to the first top-level frame.
  expect(defaultPrototypeNavigateTarget(doc, page, loose.id)).toBe(home.id)
  // Frames on other pages are never a Navigate to fallback.
  expect(defaultPrototypeNavigateTarget(doc, page, button.id)).not.toBe(otherFrame.id)

  const onlySource = blank('Only source frame')
  const sourceFrame = node('frame', 0, 0, 200, 200)
  const sourceChild = node('rectangle', 10, 10, 40, 40)
  const onlyMask = node('group', 220, 0, 80, 80)
  sourceFrame.children = [sourceChild.id]
  onlySource.nodes = {
    [onlyMask.id]: onlyMask, [sourceFrame.id]: sourceFrame, [sourceChild.id]: sourceChild, [otherFrame.id]: otherFrame,
  }
  onlySource.pages[0].children = [onlyMask.id, sourceFrame.id]
  onlySource.pages.push({ ...otherPage, id: uid(), children: [otherFrame.id] })
  expect(defaultPrototypeNavigateTarget(onlySource, onlySource.pages[0].id, sourceChild.id)).toBeUndefined()
  expect(defaultPrototypeNavigateTarget(onlySource, onlySource.pages[0].id, onlyMask.id)).toBe(sourceFrame.id)
})

test('document admission rejects older schemas and duplicate or missing flow starts', () => {
  const { doc, page, first, second } = fixture()
  addPrototypeFlow(doc, page, first)
  addPrototypeFlow(doc, page, second)
  expect(() => validateDocument(doc)).toThrow(/35/)
  doc.schemaVersion = 35
  expect(validateDocument(doc).prototype?.flows).toHaveLength(2)
  doc.prototype!.flows![1].startNode = first
  expect(() => validateDocument(doc)).toThrow(/原型流程/)
  doc.prototype!.flows![1].startNode = 'missing'
  expect(() => validateDocument(doc)).toThrow(/原型流程/)
})

test('presentation starts on the first variant frame inside a component set', () => {
  const doc = blank('组件集')
  const set = node('section', 0, 0, 280, 160)
  const variant = node('frame', 24, 48, 80, 50)
  const shape = node('rectangle', 0, 0, 80, 50)
  set.componentSet = true
  set.fills = []
  set.name = '矩形 组件集'
  set.children = [variant.id]
  variant.children = [shape.id]
  variant.component = { variants: { 状态: '默认' }, properties: {} }
  doc.nodes = { [set.id]: set, [variant.id]: variant, [shape.id]: shape }
  doc.pages[0].children = [set.id]
  expect(presentationFrame(doc, doc.pages[0].id)).toBe(variant.id)
  expect(presentationFrame(doc, doc.pages[0].id, variant.id)).toBe(variant.id)
})
