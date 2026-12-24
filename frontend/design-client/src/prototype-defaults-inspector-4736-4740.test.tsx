// @vitest-environment jsdom
// Regression contracts for #4736 (Figma Navigate to defaults) and #4740
// (Sketch empty-selection inspector and long auto-link target label).
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { DesignTools } from './DesignTools'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, uid } from './model'
import { setSketchNavigation } from './sketch-prototype-actions'
import { SketchInteractionPanel } from './SketchInteractionPanel'
import { PropertiesWorkspace } from './WorkspaceLayoutHosts'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
let editor: Editor | undefined

beforeEach(() => {
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor?.dispose()
  editor = undefined
  host.remove()
  interfacePreference.reset()
  document.body.replaceChildren()
})

test('#4736 Figma Add interaction chooses another top-level frame, never an earlier Mask group', async () => {
  const doc = blank('Navigate defaults UI')
  const mask = node('group', 20, 20, 120, 80); mask.name = 'Mask group'
  const home = node('frame', 200, 0, 320, 640); home.name = 'ProtoHome'
  const nested = node('frame', 24, 100, 120, 80); nested.name = 'Nested frame'
  const button = node('rectangle', 24, 24, 100, 44); button.name = 'GoDetailBtn'
  const detail = node('frame', 560, 0, 320, 640); detail.name = 'ProtoDetail'
  const otherPageFrame = node('frame', 0, 0, 320, 640); otherPageFrame.name = 'Other page frame'
  home.children = [nested.id, button.id]
  for (const item of [mask, home, nested, button, detail, otherPageFrame]) doc.nodes[item.id] = item
  doc.pages[0].children = [mask.id, home.id, detail.id]
  doc.pages.push({ id: uid(), name: 'Page 2', background: '#ffffff', children: [otherPageFrame.id] })
  editor = new Editor(doc)
  editor.select([button.id])
  await act(async () => {
    root.render(<DesignTools editor={editor!} initialTab="prototype" onClose={() => {}} />)
  })
  const addButton = [...host.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => button.textContent?.includes('添加交互'))!
  expect(addButton).toBeTruthy()
  await act(async () => addButton.click())
  expect(editor.state.doc.prototype?.interactions[button.id][0]).toMatchObject({
    trigger: 'click',
    actions: [{ kind: 'navigate', target: detail.id }],
  })
  const targetSelect = host.querySelector<HTMLButtonElement>('.interaction-card button[role="combobox"][aria-label="动作目标"]')!
  expect(targetSelect.dataset.value).toBe(detail.id)
  await act(async () => targetSelect.click())
  const values = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')].map(option => option.dataset.value!)
  await act(async () => targetSelect.click())
  expect(values).toEqual([home.id, detail.id])
  expect(values).not.toContain(mask.id)
  expect(values).not.toContain(button.id)
  expect(values).not.toContain(nested.id)
  expect(values).not.toContain(otherPageFrame.id)
})

test('#4736 Figma Add interaction keeps an empty target when the current page has no other top-level frame', async () => {
  const doc = blank('Navigate empty fallback')
  const mask = node('group', 20, 20, 120, 80); mask.name = 'Mask group'
  const home = node('frame', 200, 0, 320, 640); home.name = 'ProtoHome'
  const button = node('rectangle', 24, 24, 100, 44); button.name = 'GoDetailBtn'
  const otherPageFrame = node('frame', 0, 0, 320, 640); otherPageFrame.name = 'Other page frame'
  home.children = [button.id]
  for (const item of [mask, home, button, otherPageFrame]) doc.nodes[item.id] = item
  doc.pages[0].children = [mask.id, home.id]
  doc.pages.push({ id: uid(), name: 'Page 2', background: '#ffffff', children: [otherPageFrame.id] })
  editor = new Editor(doc)
  editor.select([button.id])
  await act(async () => {
    root.render(<DesignTools editor={editor!} initialTab="prototype" onClose={() => {}} />)
  })
  const addButton = [...host.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => button.textContent?.includes('添加交互'))!
  await act(async () => addButton.click())
  expect(editor.state.doc.prototype?.interactions[button.id][0]).toEqual({
    trigger: 'click',
    actions: [{ kind: 'navigate', durationMs: 300, easingCurve: 'ease-out' }],
  })
  const targetSelect = host.querySelector<HTMLButtonElement>('.interaction-card button[role="combobox"][aria-label="动作目标"]')!
  expect(targetSelect).not.toBeNull()
  expect(targetSelect.dataset.value).toBe('')
  expect(editor.state.doc.prototype?.interactions[button.id][0].actions.some(action => action.target)).toBe(false)
})

test('#4740 Sketch auto-link target exposes its full label and tooltip instead of a squeezed select', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const doc = blank('Auto link label')
  const source = node('frame', 0, 0, 320, 480); source.name = 'Source'
  const target = node('frame', 360, 0, 320, 480); target.name = 'Target'
  const button = node('rectangle', 24, 24, 100, 44); button.name = 'Button'
  source.children = [button.id]
  for (const item of [source, target, button]) doc.nodes[item.id] = item
  doc.pages[0].children = [source.id, target.id]
  editor = new Editor(doc)
  editor.select([button.id])
  await act(async () => {
    editor!.change('自动链接', draft => setSketchNavigation(draft, [button.id], null, true))
  })
  await act(async () => {
    root.render(<SketchInteractionPanel editor={editor!} doc={editor!.state.doc}
      selection={editor!.state.selection} armed={false} floating />)
  })
  const label = host.querySelector<HTMLElement>('label.sketch-prototype-target')!
  expect(label).not.toBeNull()
  const select = label.querySelector<HTMLButtonElement>('button[aria-label="链接到"]')!
  expect(select.querySelector('.app-select-label')?.textContent).toBe('自动链接到右侧的画框')
  expect(select.title).toBe('自动链接到右侧的画框')
  const css = readFileSync(new FileURL('./sketch-prototyping.css', import.meta.url), 'utf8')
  expect(css).toMatch(
    /\.editor-shell \.properties-content \.sketch-prototype-popup \.sketch-interaction-panel > label\.sketch-prototype-target\s*\{[^}]*grid-template-columns:\s*auto minmax\(0, 1fr\)/,
  )
})

test('#4740 document view stays visible and tabless instead of being replaced by a prototype slot', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  await act(async () => {
    root.render(<PropertiesWorkspace panelRef={null} label="属性" resize={null} agent={null}
      titles={{ design: '设计', prototype: '原型' }} tab="prototype" onTab={() => {}} documentView
      prototype={<div data-testid="prototype-slot" />}>
      <div data-testid="document-slot" />
    </PropertiesWorkspace>)
  })
  expect(host.querySelector('[data-testid="document-slot"]')).not.toBeNull()
  expect(host.querySelector('[data-testid="prototype-slot"]')).toBeNull()
  expect(host.querySelector('[role="tablist"]')).toBeNull()
})
