// @vitest-environment jsdom
// Focused regression contracts for the Linux blend-mode dropdowns that still
// rendered OS-native <select> popups: #3518 Figma single-selection appearance,
// #3550/#3555 multi-selection appearance (Figma/Sketch share the panel), and
// #3552 multi-selection fill-row blend in both layouts. jsdom DOM contracts
// only: no Linux Electron visual acceptance is claimed here.
import React, { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Inspector } from './Inspector'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { MultiStylePanel } from './MultiStylePanel'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, blendModes, type DesignNode } from './model'
import { PAINT_BLENDS } from './PaintEditor'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const zhLabels = [
  '正常', '正片叠底', '滤色', '叠加', '变暗', '变亮', '颜色减淡', '颜色加深', '强光', '柔光',
  '差值', '排除', '色相', '饱和度', '颜色', '明度', '线性加深', '线性减淡',
  '线性减淡（添加）', '线性加深（添加）',
]
const enLabels = [
  'Normal', 'Multiply', 'Screen', 'Overlay', 'Darken', 'Lighten', 'Color dodge', 'Color burn', 'Hard light', 'Soft light',
  'Difference', 'Exclusion', 'Hue', 'Saturation', 'Color', 'Luminosity', 'Linear burn', 'Linear dodge',
  'Plus lighter', 'Plus darker',
]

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
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
})

async function render(element: React.ReactElement) {
  await act(async () => {
    root!.render(<React.Fragment>{element}</React.Fragment>)
  })
}

function LiveMultiSelectionInspector({ editor }: { editor: Editor }) {
  const { doc, selection } = useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
  const nodes = selection.map(id => doc.nodes[id]).filter((node): node is DesignNode => !!node)
  return <MultiSelectionInspector editor={editor} nodes={nodes} />
}

function LiveMultiStylePanel({ editor, field }: { editor: Editor; field: 'fills' | 'strokes' | 'effects' }) {
  const { doc, selection } = useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
  const nodes = selection.map(id => doc.nodes[id]).filter((node): node is DesignNode => !!node)
  return <MultiStylePanel editor={editor} nodes={nodes} field={field} />
}

function menuByLabel(label: string) {
  return document.body.querySelector<HTMLElement>(`[role="listbox"][aria-label="${label}"]`)
}

function optionRows(menu: HTMLElement) {
  return [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(option => ({
    value: option.dataset.value,
    label: option.textContent,
    selected: option.getAttribute('aria-selected'),
    disabled: option.disabled,
  }))
}

async function dismissChecks(trigger: HTMLButtonElement, menuLabel: string, currentLabel: string, currentValue: () => unknown) {
  const before = currentValue()
  // Repeated trigger click closes without changing the value.
  await act(async () => { trigger.click() })
  expect(menuByLabel(menuLabel)).not.toBeNull()
  await act(async () => { trigger.click() })
  expect(menuByLabel(menuLabel)).toBeNull()
  expect(currentValue()).toEqual(before)
  expect(trigger.querySelector('.app-select-label')?.textContent).toBe(currentLabel)

  // Escape closes only the listbox and keeps the value.
  await act(async () => { trigger.click() })
  expect(menuByLabel(menuLabel)).not.toBeNull()
  await act(async () => {
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(menuByLabel(menuLabel)).toBeNull()
  expect(currentValue()).toEqual(before)
  expect(trigger.querySelector('.app-select-label')?.textContent).toBe(currentLabel)
}

test('#3518 Figma single-selection appearance blend is an AppSelect listbox with localized options and state updates', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const doc = blank('3518 Figma blend')
  const line = node('line', 0, 0, 80, 1)
  line.blend = 'normal'
  doc.nodes[line.id] = line
  doc.pages[0].children = [line.id]
  editor = new Editor(doc)
  editor.select([line.id])
  const container = host!
  await render(<Inspector editor={editor} />)

  expect(container.querySelector('select[aria-label="混合模式"]')).toBeNull()
  // #8128: default normal blend hides the inline blend select until the Appearance droplet button is clicked.
  expect(container.querySelector('button[aria-label="混合模式"]')).toBeNull()
  const droplet = container.querySelector<HTMLButtonElement>('[data-testid="appearance-blend-toggle"]')!
  expect(droplet).not.toBeNull()
  await act(async () => { droplet.click() })
  const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="混合模式"]')!
  expect(trigger).not.toBeNull()
  expect(trigger.classList.contains('app-select-trigger')).toBe(true)
  expect(trigger.getAttribute('role')).toBe('combobox')
  expect(trigger.getAttribute('aria-haspopup')).toBe('listbox')
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  expect(trigger.querySelector('.app-select-label')!.textContent).toBe('正常')

  await act(async () => { trigger.click() })
  const menu = menuByLabel('混合模式')!
  expect(menu).not.toBeNull()
  expect(menu.className).toContain('app-select-menu')
  const zhOptions = optionRows(menu)
  expect(zhOptions.map(option => option.value)).toEqual(['pass-through', ...PAINT_BLENDS])
  expect(zhOptions[0]).toMatchObject({ value: 'pass-through', label: '穿透', selected: 'false', disabled: false })
  expect(zhOptions[1]).toMatchObject({ value: 'normal', label: '正常', selected: 'true' })
  expect(zhOptions[2]).toMatchObject({ value: 'multiply', label: '正片叠底' })
  expect(zhOptions.find(row => row.value === 'linear-dodge')?.label).toBe('线性减淡')
  expect(zhOptions.at(-1)).toMatchObject({ value: 'plus-lighter', label: '线性减淡（添加）' })

  await act(async () => {
    menu.querySelector<HTMLButtonElement>('[role="option"][data-value="multiply"]')!.click()
  })
  expect(menuByLabel('混合模式')).toBeNull()
  expect(editor.state.doc.nodes[line.id].blend).toBe('multiply')
  expect(trigger.querySelector('.app-select-label')!.textContent).toBe('正片叠底')

  await dismissChecks(trigger, '混合模式', '正片叠底', () => editor!.state.doc.nodes[line.id].blend)

  // English locale keeps the same values/order and uses English labels.
  await act(async () => { interfacePreference.set({ locale: 'en', uiMode: 'figma' }) })
  const enTrigger = container.querySelector<HTMLButtonElement>('button[aria-label="Blend mode"]')!
  expect(enTrigger).not.toBeNull()
  expect(container.querySelector('select[aria-label="Blend mode"]')).toBeNull()
  await act(async () => { enTrigger.click() })
  const enMenu = menuByLabel('Blend mode')!
  const enOptions = optionRows(enMenu)
  expect(enOptions.map(option => option.value)).toEqual(['pass-through', ...PAINT_BLENDS])
  expect(enOptions[1]).toMatchObject({ value: 'normal', label: 'Normal', selected: 'false' })
  expect(enOptions[2]).toMatchObject({ value: 'multiply', label: 'Multiply', selected: 'true' })
  expect(enOptions.find(row => row.value === 'linear-dodge')?.label).toBe('Linear dodge')
  expect(enOptions.at(-1)).toMatchObject({ value: 'plus-lighter', label: 'Plus lighter' })
})

test('#3518 Sketch single-selection appearance blend stays app-owned (no native select) with matching options and state updates', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  const doc = blank('3518 Sketch blend')
  const line = node('line', 0, 0, 80, 1)
  line.blend = 'normal'
  doc.nodes[line.id] = line
  doc.pages[0].children = [line.id]
  editor = new Editor(doc)
  editor.select([line.id])
  const container = host!
  await render(<Inspector editor={editor} />)

  expect(container.querySelector('select[aria-label="混合模式"]')).toBeNull()
  const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="混合模式"]')!
  expect(trigger).not.toBeNull()
  expect(trigger.classList.contains('menu-select-trigger')).toBe(true)
  expect(trigger.getAttribute('aria-haspopup')).toBe('listbox')
  expect(trigger.textContent).toContain('正常')

  await act(async () => { trigger.click() })
  const menu = menuByLabel('混合模式')!
  expect(menu).not.toBeNull()
  const options = optionRows(menu)
  expect(options.map(option => option.value)).toEqual(['pass-through', ...PAINT_BLENDS])
  expect(options[0]).toMatchObject({ value: 'pass-through', label: '穿透' })
  expect(options[1]).toMatchObject({ value: 'normal', label: '正常' })
  await act(async () => {
    menu.querySelector<HTMLButtonElement>('[role="option"][data-value="screen"]')!.click()
  })
  expect(menuByLabel('混合模式')).toBeNull()
  expect(editor.state.doc.nodes[line.id].blend).toBe('screen')
  expect(trigger.textContent).toContain('滤色')

  // Repeated trigger click dismisses without a value change.
  await act(async () => { trigger.click() })
  expect(menuByLabel('混合模式')).not.toBeNull()
  await act(async () => { trigger.click() })
  expect(menuByLabel('混合模式')).toBeNull()
  expect(editor.state.doc.nodes[line.id].blend).toBe('screen')

  // Escape on the focused option closes the listbox without a value change.
  await act(async () => { trigger.click() })
  const openMenu = menuByLabel('混合模式')!
  const activeOption = openMenu.querySelector<HTMLButtonElement>('[role="option"]')!
  await act(async () => {
    activeOption.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(menuByLabel('混合模式')).toBeNull()
  expect(editor.state.doc.nodes[line.id].blend).toBe('screen')
})

test.each(['figma', 'sketch'] as const)('#3550/#3555 %s multi-selection appearance blend is an AppSelect listbox with mixed state and updates', async uiMode => {
  interfacePreference.set({ locale: 'zh-CN', uiMode })
  const doc = blank(`multi blend ${uiMode}`)
  const a = node('rectangle', 0, 0, 40, 40)
  const b = node('rectangle', 60, 0, 40, 40)
  a.blend = 'normal'
  b.blend = 'multiply'
  doc.nodes[a.id] = a
  doc.nodes[b.id] = b
  doc.pages[0].children = [a.id, b.id]
  editor = new Editor(doc)
  editor.select([a.id, b.id])
  const container = host!
  await render(<LiveMultiSelectionInspector editor={editor} />)

  expect(container.querySelector('select[aria-label="混合模式"]')).toBeNull()
  const trigger = container.querySelector<HTMLButtonElement>('label.labeled-select button[aria-label="混合模式"]')!
  expect(trigger).not.toBeNull()
  expect(trigger.classList.contains('app-select-trigger')).toBe(true)
  expect(trigger.getAttribute('role')).toBe('combobox')
  expect(trigger.getAttribute('aria-haspopup')).toBe('listbox')
  expect(trigger.querySelector('.app-select-label')!.textContent).toBe('混合')

  await act(async () => { trigger.click() })
  const menu = menuByLabel('混合模式')!
  expect(menu).not.toBeNull()
  const mixedOptions = optionRows(menu)
  expect(mixedOptions.map(option => option.value)).toEqual(['mixed', 'pass-through', ...blendModes])
  expect(mixedOptions[0]).toMatchObject({ value: 'mixed', label: '混合', selected: 'true', disabled: true })
  expect(mixedOptions[1]).toMatchObject({ value: 'pass-through', label: '穿透', selected: 'false', disabled: false })
  expect(mixedOptions[2]).toMatchObject({ value: 'normal', label: '正常', selected: 'false' })
  expect(mixedOptions[3]).toMatchObject({ value: 'multiply', label: '正片叠底', selected: 'false' })
  expect(mixedOptions.slice(2).map(option => option.label)).toEqual(zhLabels)
  expect(mixedOptions.at(-1)).toMatchObject({ value: 'plus-darker', label: '线性加深（添加）' })

  await act(async () => {
    menu.querySelector<HTMLButtonElement>('[role="option"][data-value="screen"]')!.click()
  })
  expect(menuByLabel('混合模式')).toBeNull()
  expect(editor.state.doc.nodes[a.id].blend).toBe('screen')
  expect(editor.state.doc.nodes[b.id].blend).toBe('screen')
  expect(trigger.querySelector('.app-select-label')!.textContent).toBe('滤色')

  // Uniform selection drops the disabled mixed row and starts at pass-through.
  await act(async () => { trigger.click() })
  const uniformMenu = menuByLabel('混合模式')!
  const uniformOptions = optionRows(uniformMenu)
  expect(uniformOptions.map(option => option.value)).toEqual(['pass-through', ...blendModes])
  expect(uniformOptions[0]).toMatchObject({ value: 'pass-through', selected: 'false' })
  expect(uniformOptions[3]).toMatchObject({ value: 'screen', selected: 'true' })
  await act(async () => { trigger.click() })
  expect(menuByLabel('混合模式')).toBeNull()

  await dismissChecks(trigger, '混合模式', '滤色', () => [editor!.state.doc.nodes[a.id].blend, editor!.state.doc.nodes[b.id].blend])

  // English locale copy.
  await act(async () => { interfacePreference.set({ locale: 'en', uiMode }) })
  const enTrigger = container.querySelector<HTMLButtonElement>('button[aria-label="Blend mode"]')!
  expect(enTrigger).not.toBeNull()
  expect(container.querySelector('select[aria-label="Blend mode"]')).toBeNull()
  await act(async () => { enTrigger.click() })
  const enOptions = optionRows(menuByLabel('Blend mode')!)
  expect(enOptions.map(option => option.value)).toEqual(['pass-through', ...blendModes])
  expect(enOptions.slice(1).map(option => option.label)).toEqual(enLabels)
})

test.each(['figma', 'sketch'] as const)('#3552 %s multi-selection fill-row blend is an AppSelect listbox with mixed state and updates', async uiMode => {
  interfacePreference.set({ locale: 'zh-CN', uiMode })
  const doc = blank(`multi fill blend ${uiMode}`)
  const a = node('rectangle', 0, 0, 40, 40)
  const b = node('rectangle', 60, 0, 40, 40)
  a.fills = [{ ...paint('#ff0000'), blend: 'normal' }]
  b.fills = [{ ...paint('#0000ff'), blend: 'multiply' }]
  doc.nodes[a.id] = a
  doc.nodes[b.id] = b
  doc.pages[0].children = [a.id, b.id]
  editor = new Editor(doc)
  editor.select([a.id, b.id])
  const container = host!
  await render(<LiveMultiStylePanel editor={editor} field="fills" />)

  expect(container.querySelector('select[aria-label="填充 1 混合模式"]')).toBeNull()
  const trigger = [...container.querySelectorAll<HTMLButtonElement>('label.labeled-select button')]
    .find(button => button.getAttribute('aria-label') === '填充 1 混合模式')!
  expect(trigger).not.toBeNull()
  expect(trigger.classList.contains('app-select-trigger')).toBe(true)
  expect(trigger.getAttribute('role')).toBe('combobox')
  expect(trigger.getAttribute('aria-haspopup')).toBe('listbox')
  expect(trigger.closest('label')!.querySelector('span')!.textContent).toBe('填充 1 混合模式')
  expect(trigger.querySelector('.app-select-label')!.textContent).toBe('混合')

  await act(async () => { trigger.click() })
  const menu = menuByLabel('填充 1 混合模式')!
  expect(menu).not.toBeNull()
  const mixedOptions = optionRows(menu)
  expect(mixedOptions.map(option => option.value)).toEqual(['', ...blendModes])
  expect(mixedOptions[0]).toMatchObject({ value: '', label: '混合', selected: 'true', disabled: true })
  expect(mixedOptions.slice(1).map(option => option.label)).toEqual(zhLabels)

  await act(async () => {
    menu.querySelector<HTMLButtonElement>('[role="option"][data-value="multiply"]')!.click()
  })
  expect(menuByLabel('填充 1 混合模式')).toBeNull()
  expect(editor.state.doc.nodes[a.id].fills[0].blend).toBe('multiply')
  expect(editor.state.doc.nodes[b.id].fills[0].blend).toBe('multiply')
  expect(trigger.querySelector('.app-select-label')!.textContent).toBe('正片叠底')

  await dismissChecks(trigger, '填充 1 混合模式', '正片叠底', () => [editor!.state.doc.nodes[a.id].fills[0].blend, editor!.state.doc.nodes[b.id].fills[0].blend])

  // English locale keeps localized label copy and option labels.
  await act(async () => { interfacePreference.set({ locale: 'en', uiMode }) })
  const enTrigger = [...container.querySelectorAll<HTMLButtonElement>('label.labeled-select button')]
    .find(button => button.getAttribute('aria-label') === 'Fill 1 blend mode')!
  expect(enTrigger).not.toBeNull()
  expect(container.querySelector('select[aria-label="Fill 1 blend mode"]')).toBeNull()
  await act(async () => { enTrigger.click() })
  const enMenu = menuByLabel('Fill 1 blend mode')!
  const enOptions = optionRows(enMenu)
  expect(enOptions.map(option => option.value)).toEqual(['', ...blendModes])
  expect(enOptions[0]).toMatchObject({ value: '', label: 'Mixed', selected: 'false', disabled: true })
  expect(enOptions.slice(1).map(option => option.label)).toEqual(enLabels)
})
