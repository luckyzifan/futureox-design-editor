// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { DesignTools } from './DesignTools'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import { addPrototypeFlow, prototypeFlowsOnPage } from './prototype-flows'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement, root: Root, editor: Editor | undefined
beforeEach(() => {
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  editor?.dispose(); editor = undefined; host.remove(); interfacePreference.reset(); document.body.replaceChildren()
})
function fixture(kind: 'section' | 'frame') {
  const doc = blank('Prototype component flow isolation'); doc.schemaVersion = 35
  const set = node(kind, 0, 0, 260, 160); set.name = 'ToggleChip component set'; set.componentSet = true; set.fills = []
  const off = node('frame', 20, 20, 100, 40); off.name = 'State=Off'; off.component = { variants: { State: 'Off' }, properties: {} }
  const on = node('frame', 140, 20, 100, 40); on.name = 'State=On'; on.component = { variants: { State: 'On' }, properties: {} }
  const label = node('rectangle', 10, 10, 60, 20); off.children = [label.id]; set.children = [off.id, on.id]
  const screen = node('frame', 400, 0, 320, 640), button = node('rectangle', 10, 10, 80, 40); screen.children = [button.id]
  const destination = node('frame', 800, 0, 320, 640)
  for (const item of [set, off, on, label, screen, button, destination]) doc.nodes[item.id] = item
  doc.pages[0].children = [set.id, screen.id, destination.id]
  return { doc, off, on, label, screen, button, destination }
}
async function addInteraction(selected: string[]) {
  editor!.select(selected)
  await act(async () => root.render(<DesignTools editor={editor!} initialTab="prototype" onClose={() => {}} />))
  const add = [...host.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('添加交互'))
  expect(add).toBeTruthy(); await act(async () => add!.click())
}
for (const kind of ['section', 'frame'] as const) {
  test.each(['variant', 'nested child', 'multiple variants'] as const)(`component set ${kind}: %s adds interactions without a new flow`, async (what) => {
    const { doc, off, on, label } = fixture(kind)
    const ids = what === 'variant' ? [off.id] : what === 'nested child' ? [label.id] : [off.id, on.id]
    editor = new Editor(doc); await addInteraction(ids)
    for (const id of ids) expect(editor.state.doc.prototype?.interactions[id]).toHaveLength(1)
    expect(prototypeFlowsOnPage(editor.state.doc, doc.pages[0].id)).toEqual([])
    await act(async () => editor!.undo())
    for (const id of ids) expect(editor.state.doc.prototype?.interactions[id]).toBeUndefined()
    await act(async () => editor!.redo())
    for (const id of ids) expect(editor.state.doc.prototype?.interactions[id]).toHaveLength(1)
    expect(prototypeFlowsOnPage(editor.state.doc, doc.pages[0].id)).toEqual([])
  })
}
test('ordinary screen child retains automatic flow and destination, plus undo/redo', async () => {
  const { doc, screen, button, destination } = fixture('section')
  editor = new Editor(doc); await addInteraction([button.id])
  expect(prototypeFlowsOnPage(editor.state.doc, doc.pages[0].id)).toMatchObject([{ startNode: screen.id }])
  expect(editor.state.doc.prototype?.interactions[button.id][0].actions[0]).toMatchObject({ kind: 'navigate', target: destination.id })
  await act(async () => editor!.undo()); expect(prototypeFlowsOnPage(editor.state.doc, doc.pages[0].id)).toEqual([])
  await act(async () => editor!.redo()); expect(prototypeFlowsOnPage(editor.state.doc, doc.pages[0].id)).toMatchObject([{ startNode: screen.id }])
})
test('an existing valid flow remains unchanged when adding a variant interaction', async () => {
  const { doc, screen, off } = fixture('section'); addPrototypeFlow(doc, doc.pages[0].id, screen.id)
  const before = structuredClone(prototypeFlowsOnPage(doc, doc.pages[0].id)); editor = new Editor(doc); await addInteraction([off.id])
  expect(editor.state.doc.prototype?.interactions[off.id]).toHaveLength(1)
  expect(prototypeFlowsOnPage(editor.state.doc, doc.pages[0].id)).toEqual(before)
})
