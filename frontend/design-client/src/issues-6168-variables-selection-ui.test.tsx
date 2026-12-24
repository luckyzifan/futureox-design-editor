// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { PendingEditContext } from './pending-edit-context'
import { SelectionColorsPanel } from './SelectionColorsPanel'
import { VariablesPanel } from './VariablesPanel'
import { interfacePreference } from './interface-preference'
import { blank, node, paint } from './model'

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  interfacePreference.reset()
  document.body.replaceChildren()
})

async function render(element: React.ReactElement) {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root?.render(element))
  return host
}

test('#6168 Figma Selection Colors omits hidden layers and their descendants while Sketch keeps hidden uses', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const doc = blank('Selection colors UI 6168')
  const frame = node('frame', 0, 0, 320, 200)
  frame.name = 'Frame'
  frame.fills = [paint('#FFFFFF')]
  const red = node('rectangle', 10, 10, 40, 40)
  red.fills = [paint('#E53935')]
  const green = node('rectangle', 60, 10, 40, 40)
  green.fills = [paint('#43A047')]
  green.visible = false
  const hiddenGroup = node('group', 110, 10, 80, 80)
  hiddenGroup.visible = false
  const blue = node('rectangle', 0, 0, 40, 40)
  blue.fills = [paint('#1E88E5')]
  hiddenGroup.children = [blue.id]
  frame.children = [red.id, green.id, hiddenGroup.id]
  doc.nodes = Object.fromEntries([frame, red, green, hiddenGroup, blue].map(item => [item.id, item]))
  doc.pages[0].children = [frame.id]
  const current = new Editor(doc)
  editor = current
  current.select([frame.id])

  const view = await render(
    <PendingEditContext.Provider value={current}><SelectionColorsPanel editor={current} /></PendingEditContext.Provider>,
  )
  const rows = () => [...view.querySelectorAll<HTMLElement>('.selection-color-row')]
    .map(row => row.dataset.selectionColor)
  expect(view.querySelector('.selection-colors-count')?.textContent).toBe('2')
  expect(rows().sort()).toEqual(['#E53935', '#FFFFFF'])
  expect(rows()).not.toContain('#43A047')
  expect(rows()).not.toContain('#1E88E5')

  await act(async () => { interfacePreference.set({ uiMode: 'sketch' }) })
  expect(rows().sort()).toEqual(['#1E88E5', '#43A047', '#E53935', '#FFFFFF'])
})

test('#6168 variables bindings stay a direct panel sibling after the scrollable variable layout', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const doc = blank('Variables layout 6168')
  const rect = node('rectangle', 40, 40, 80, 60)
  rect.name = '矩形'
  rect.fills = [paint('#FFFFFF')]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const current = new Editor(doc)
  editor = current
  current.select([rect.id])
  const view = await render(<VariablesPanel editor={current} onReturnToCanvas={() => {}} />)
  const panel = view.querySelector<HTMLElement>('.variables-panel')!
  const variableLayout = panel.querySelector<HTMLElement>(':scope > .variables-layout')!
  const bindingSection = panel.querySelector<HTMLElement>(':scope > .variables-bindings')!
  expect(variableLayout).not.toBeNull()
  expect(bindingSection).not.toBeNull()
  expect(bindingSection.textContent).toContain('矩形 · 局部模式与绑定')
  expect(variableLayout.nextElementSibling).toBe(bindingSection)
})
