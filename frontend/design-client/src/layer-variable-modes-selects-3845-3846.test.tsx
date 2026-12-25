// @vitest-environment jsdom
// Regression contracts for #3845 #3846: the inspector's Apply Variable Mode per-collection
// mode menu is the app-owned AppSelect listbox in both Figma and Sketch layouts,
// never a native <select> popup that Linux Electron draws as an OS list. jsdom
// DOM contracts only: no real Linux Electron window or pixel/visual run.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { LayerVariableModes } from './LayerVariableModes'
import { blank, node } from './model'
import { layerModeLabel } from './professional-dialog-messages'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  host?.remove()
  host = undefined
  editor?.dispose()
  editor = undefined
  interfacePreference.reset()
  localStorage.clear()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

function fixture() {
  const doc = blank('Layer variable modes')
  doc.schemaVersion = 6
  const system = doc.designSystem = emptySystem()
  system.collections.colors = { name: 'Colors', modes: ['Default', 'Dark'], defaultMode: 'Default' }
  system.activeModes.colors = 'Default'
  const frame = node('frame', 0, 0, 80, 40)
  frame.name = 'Buttons'
  const other = node('frame', 100, 0, 80, 40)
  other.name = 'Other'
  doc.nodes[frame.id] = frame
  doc.nodes[other.id] = other
  doc.pages[0].children = [frame.id, other.id]
  return { doc, frame, other }
}

test('#3845 #3846 LayerVariableModes source uses AppSelect instead of a native select', () => {
  const source = readFileSync(new FileURL('./LayerVariableModes.tsx', import.meta.url), 'utf8')
  expect(source).toContain('<AppSelect')
  expect(source).not.toContain('<select')
})

for (const uiMode of ['figma', 'sketch'] as const) {
  test(`#3845 #3846 ${uiMode} layer variable mode is an app listbox and commits the mode change`, async () => {
    interfacePreference.set({ locale: 'zh-CN', uiMode })
    const { doc, frame, other } = fixture()
    editor = new Editor(doc)
    await act(async () => {
      root!.render(<LayerVariableModes editor={editor!} ids={[frame.id]} />)
    })
    const container = host!.querySelector<HTMLElement>('.layer-variable-modes')!
    expect(container).not.toBeNull()
    expect(container.querySelectorAll('select')).toHaveLength(0)
    const label = layerModeLabel('Colors', 'zh-CN')
    const trigger = () => container.querySelector<HTMLButtonElement>('button[role="combobox"]')!
    expect(trigger().getAttribute('aria-label')).toBe(label)
    expect(trigger().getAttribute('aria-haspopup')).toBe('listbox')
    expect(trigger().querySelector('.app-select-label')!.textContent).toBe('自动（跟随文档）')

    await act(async () => { trigger().click() })
    const menu = document.body.querySelector<HTMLElement>(`[role="listbox"][aria-label="${label}"]`)!
    expect(menu).not.toBeNull()
    expect(menu.className).toContain('app-select-menu')
    expect([...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(option => [
      option.dataset.value,
      option.textContent,
      option.disabled,
      option.getAttribute('aria-selected'),
    ])).toEqual([
      ['inherit', '自动（跟随文档）', false, 'true'],
      ['mode:Default', 'Default', false, 'false'],
      ['mode:Dark', 'Dark', false, 'false'],
    ])
    await act(async () => { menu.querySelector<HTMLButtonElement>('[data-value="mode:Dark"]')!.click() })
    expect(document.body.querySelector(`[role="listbox"][aria-label="${label}"]`)).toBeNull()
    expect(editor.state.message).toBe('设置图层局部模式')
    expect(editor.state.doc.nodes[frame.id].variableModes).toEqual({ colors: 'Dark' })

    await act(async () => {
      root!.render(<LayerVariableModes editor={editor!} ids={[frame.id]} />)
    })
    expect(trigger().querySelector('.app-select-label')!.textContent).toBe('Dark')

    await act(async () => {
      root!.render(<LayerVariableModes editor={editor!} ids={[frame.id, other.id]} />)
    })
    expect(trigger().querySelector('.app-select-label')!.textContent).toBe('多种模式')
    await act(async () => { trigger().click() })
    const mixedMenu = document.body.querySelector<HTMLElement>(`[role="listbox"][aria-label="${label}"]`)!
    expect([...mixedMenu.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(option => [
      option.dataset.value,
      option.textContent,
      option.disabled,
      option.getAttribute('aria-selected'),
    ])).toEqual([
      ['inherit', '自动（跟随文档）', false, 'false'],
      ['mixed', '多种模式', true, 'true'],
      ['mode:Default', 'Default', false, 'false'],
      ['mode:Dark', 'Dark', false, 'false'],
    ])
    await act(async () => { mixedMenu.querySelector<HTMLButtonElement>('[data-value="mode:Default"]')!.click() })
    expect(editor.state.doc.nodes[frame.id].variableModes).toEqual({ colors: 'Default' })
    expect(editor.state.doc.nodes[other.id].variableModes).toEqual({ colors: 'Default' })

    await act(async () => {
      root!.render(<LayerVariableModes editor={editor!} ids={[frame.id]} />)
    })
    expect(trigger().querySelector('.app-select-label')!.textContent).toBe('Default')
  })
}
