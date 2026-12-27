// Focused jsdom regression contracts for the Linux in-app listboxes in the
// color picker: #3532 fill blend mode, #3533 gamut, #3534 bit depth, in both
// Sketch and Figma layouts. Synthetic DOM checks only; no Linux Electron
// visual acceptance is claimed here.
// @ts-expect-error jsdom runtime dependency
import { JSDOM } from 'jsdom'
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { SolidFillColorInput } from './ColorPickerPopover'
import { defaultColorSettings } from './color'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, type Blend } from './model'
import { PendingEditContext } from './pending-edit-context'

const bootstrap = await vi.hoisted(async () => {
  // @ts-expect-error jsdom runtime dependency
  const { JSDOM } = await import('jsdom')
  const d = new JSDOM('<!doctype html><html><body></body></html>')
  for (const key of ['window', 'document', 'navigator']) vi.stubGlobal(key, key === 'window' ? d.window : d.window[key])
  return d
})
bootstrap.window.close()

const blendValues = [
  'normal', 'darken', 'multiply', 'linear-burn', 'color-burn', 'plus-darker',
  'lighten', 'screen', 'linear-dodge', 'color-dodge', 'plus-lighter',
  'overlay', 'soft-light', 'hard-light',
  'difference', 'exclusion',
  'hue', 'saturation', 'color', 'luminosity',
]
const blendLabelsZh = [
  '正常', '变暗', '正片叠底', '线性加深', '颜色加深', '线性加深（添加）',
  '变亮', '滤色', '线性减淡', '颜色减淡', '线性减淡（添加）',
  '叠加', '柔光', '强光',
  '差值', '排除',
  '色相', '饱和度', '颜色', '明度',
]
const blendLabelsEn = [
  'Normal', 'Darken', 'Multiply', 'Linear burn', 'Color burn', 'Plus darker',
  'Lighten', 'Screen', 'Linear dodge', 'Color dodge', 'Plus lighter',
  'Overlay', 'Soft light', 'Hard light',
  'Difference', 'Exclusion',
  'Hue', 'Saturation', 'Color', 'Luminosity',
]

let dom: any, root: Root, mount: HTMLDivElement, editor: Editor, id: string

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'Node', 'Element', 'Event', 'MouseEvent', 'KeyboardEvent', 'CompositionEvent']) {
    vi.stubGlobal(key, key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key])
  }
  vi.stubGlobal('PointerEvent', dom.window.MouseEvent)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  interfacePreference.reset()
  const doc = blank('Color picker selects')
  doc.schemaVersion = 3
  doc.rasterProfile = 'figma'
  doc.colorManagement = defaultColorSettings()
  const rect = node('rectangle', 0, 0, 120, 80)
  id = rect.id
  rect.fills = [paint('#4f46e5')]
  rect.fills[0].blend = 'normal'
  doc.nodes[id] = rect
  doc.pages[0].children = [id]
  editor = new Editor(doc)
  editor.select([id])
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  interfacePreference.reset()
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const dialog = () => document.querySelector<HTMLElement>('.property-color-popover')
const triggerOf = (testId: string) => dialog()!.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)
const menuOf = (testId: string) => dialog()!.querySelector<HTMLElement>(`[data-testid="${testId}-menu"]`)

async function openPicker(uiMode: 'sketch' | 'figma', locale: 'zh-CN' | 'en' = 'zh-CN') {
  interfacePreference.set({ uiMode, locale })
  const calls: Blend[] = []
  function Fixture() {
    const [blend, setBlend] = useState<Blend>('normal')
    return <PendingEditContext.Provider value={editor}>
      <SolidFillColorInput
        target={{ kind: 'solid-fill', nodeId: id, fillId: editor.state.doc.nodes[id].fills[0].id, fillIndex: 0 }}
        value={editor.state.doc.nodes[id].fills[0].color}
        label="颜色"
        kind="solid"
        blend={blend}
        onBlend={next => { calls.push(next); setBlend(next) }}
      />
    </PendingEditContext.Provider>
  }
  await act(async () => root.render(<Fixture />))
  await act(async () => mount.querySelector<HTMLButtonElement>('.color-swatch-trigger')!.click())
  expect(dialog()).not.toBeNull()
  return { calls }
}

async function openMenu(testId: string) {
  const trigger = triggerOf(testId)!
  expect(trigger).not.toBeNull()
  await act(async () => trigger.click())
  const menu = menuOf(testId)!
  expect(menu).not.toBeNull()
  expect(menu.getAttribute('role')).toBe('listbox')
  return { trigger, menu }
}

for (const uiMode of ['sketch', 'figma'] as const) {
  test(`#3532/#3533/#3534 ${uiMode}: blend (Figma), gamut and depth are app listbox triggers, never native selects`, async () => {
    await openPicker(uiMode)
    const controls = uiMode === 'figma'
      ? ([
        ['color-picker-blend', '填充混合模式'],
        ['color-picker-gamut', '色域'],
        ['color-picker-depth', '色深'],
      ] as const)
      : ([
        ['color-picker-gamut', '色域'],
        ['color-picker-depth', '色深'],
      ] as const)
    if (uiMode === 'sketch') expect(triggerOf('color-picker-blend')).toBeNull()
    for (const [testId, label] of controls) {
      expect(dialog()!.querySelector(`select[aria-label="${label}"]`)).toBeNull()
      const trigger = triggerOf(testId)!
      expect(trigger).not.toBeNull()
      expect(trigger.tagName).toBe('BUTTON')
      expect(trigger.getAttribute('role')).toBe('combobox')
      expect(trigger.getAttribute('aria-haspopup')).toBe('listbox')
      expect(trigger.getAttribute('aria-label')).toBe(label)
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
    }
    expect(dialog()!.querySelectorAll('select')).toHaveLength(0)
  })

  test(`#3532 ${uiMode}: blend listbox keeps option values/order and localized labels in Figma and stays absent in Sketch`, async () => {
    const { calls } = await openPicker(uiMode, 'zh-CN')
    if (uiMode === 'sketch') {
      expect(triggerOf('color-picker-blend')).toBeNull()
      return
    }
    const { trigger, menu } = await openMenu('color-picker-blend')
    expect(menu.getAttribute('aria-label')).toBe('填充混合模式')
    expect(trigger.textContent).toContain('正常')
    const zhOptions = [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    expect(zhOptions.map(option => option.dataset.value)).toEqual(blendValues)
    expect(zhOptions.map(option => option.textContent)).toEqual(blendLabelsZh)
    expect(zhOptions[0].getAttribute('aria-selected')).toBe('true')
    await act(async () => zhOptions[2].click())
    expect(calls).toEqual(['multiply'])
    expect(menuOf('color-picker-blend')).toBeNull()
    expect(triggerOf('color-picker-blend')!.textContent).toContain('正片叠底')
    expect(triggerOf('color-picker-blend')!.getAttribute('aria-expanded')).toBe('false')

    await act(async () => { interfacePreference.set({ locale: 'en' }) })
    const enOpen = await openMenu('color-picker-blend')
    expect(enOpen.menu.getAttribute('aria-label')).toBe('Fill blend mode')
    expect(triggerOf('color-picker-gamut')!.getAttribute('aria-label')).toBe('Gamut')
    expect(triggerOf('color-picker-depth')!.getAttribute('aria-label')).toBe('Bit depth')
    const enOptions = [...enOpen.menu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    expect(enOptions.map(option => option.dataset.value)).toEqual(blendValues)
    expect(enOptions.map(option => option.textContent)).toEqual(blendLabelsEn)
    expect(enOptions[2].getAttribute('aria-selected')).toBe('true')
    await act(async () => enOptions[blendValues.indexOf('screen')].click())
    expect(calls).toEqual(['multiply', 'screen'])
    expect(triggerOf('color-picker-blend')!.textContent).toContain('Screen')
    // The two added modes must be actionable and remain distinguishable from linear burn/dodge.
    for (const mode of ['plus-darker', 'plus-lighter'] as const) {
      const { menu: nextMenu } = await openMenu('color-picker-blend')
      const option = nextMenu.querySelector<HTMLButtonElement>(`[role="option"][data-value="${mode}"]`)
      expect(option).toBeTruthy()
      if (!option) throw new Error(`Missing blend option ${mode}`)
      await act(async () => option.click())
      expect(calls.at(-1)).toBe(mode)
      expect(triggerOf('color-picker-blend')?.textContent).toContain(blendLabelsEn[blendValues.indexOf(mode)])
    }

  })

  test(`#3533 ${uiMode}: gamut listbox keeps sRGB/Display P3 order and selection updates the fill color`, async () => {
    editor.change('P3 fixture', d => {
      d.colorManagement = { ...defaultColorSettings(), documentSpace: 'display-p3' }
      d.nodes[id].fills[0].color = 'color(srgb 0.31 0.274 0.898)'
    })
    await openPicker(uiMode)
    const trigger = triggerOf('color-picker-gamut')!
    expect(trigger.textContent).toContain('sRGB')
    const { menu } = await openMenu('color-picker-gamut')
    expect(menu.getAttribute('aria-label')).toBe('色域')
    expect(dialog()!.querySelector('[data-testid="color-picker-gamut-note"]')).toBeNull()
    const options = [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    expect(options.map(option => option.dataset.value)).toEqual(['srgb', 'display-p3'])
    expect(options.map(option => option.textContent)).toEqual(['sRGB', 'Display P3'])
    expect(options[1].disabled).toBe(false)
    expect(options[0].getAttribute('aria-selected')).toBe('true')
    await act(async () => options[1].click())
    expect(menuOf('color-picker-gamut')).toBeNull()
    expect(triggerOf('color-picker-gamut')!.textContent).toContain('Display P3')
    expect(editor.state.doc.nodes[id].fills[0].color).toMatch(/^color\(display-p3 /)

    const reopened = await openMenu('color-picker-gamut')
    const p3Options = [...reopened.menu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    expect(p3Options[1].getAttribute('aria-selected')).toBe('true')
    await act(async () => p3Options[0].click())
    expect(triggerOf('color-picker-gamut')!.textContent).toContain('sRGB')
    expect(editor.state.doc.nodes[id].fills[0].color).not.toMatch(/display-p3/)
  })

  test(`#3534 ${uiMode}: bit depth listbox keeps 8/16-bit labels and selection updates channel depth and color`, async () => {
    await openPicker(uiMode)
    const trigger = triggerOf('color-picker-depth')!
    expect(trigger.textContent).toContain('8-bit (0–255)')
    expect(dialog()!.dataset.channelDepth).toBe('8')
    const { menu } = await openMenu('color-picker-depth')
    expect(menu.getAttribute('aria-label')).toBe('色深')
    const options = [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    expect(options.map(option => option.dataset.value)).toEqual(['8', '16'])
    expect(options.map(option => option.textContent)).toEqual(['8-bit (0–255)', '16-bit (0–1)'])
    expect(options[0].getAttribute('aria-selected')).toBe('true')
    await act(async () => options[1].click())
    expect(menuOf('color-picker-depth')).toBeNull()
    expect(dialog()!.dataset.channelDepth).toBe('16')
    expect(triggerOf('color-picker-depth')!.textContent).toContain('16-bit (0–1)')
    expect(editor.state.doc.nodes[id].fills[0].color).toMatch(/^color\(srgb /)

    const reopened = await openMenu('color-picker-depth')
    const depthOptions = [...reopened.menu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    expect(depthOptions[1].getAttribute('aria-selected')).toBe('true')
    await act(async () => depthOptions[0].click())
    expect(dialog()!.dataset.channelDepth).toBe('8')
    expect(triggerOf('color-picker-depth')!.textContent).toContain('8-bit (0–255)')
    expect(editor.state.doc.nodes[id].fills[0].color).toMatch(/^#[0-9a-f]{6}$/i)
  })

  test(`#3532/#3533/#3534 ${uiMode}: Escape and repeat-trigger dismissal close the listbox without changing values`, async () => {
    const { calls } = await openPicker(uiMode)
    const beforeColor = editor.state.doc.nodes[id].fills[0].color
    const testIds = uiMode === 'figma'
      ? ['color-picker-blend', 'color-picker-gamut', 'color-picker-depth']
      : ['color-picker-gamut', 'color-picker-depth']
    for (const testId of testIds) {
      const trigger = triggerOf(testId)!
      const beforeText = trigger.textContent
      await act(async () => trigger.click())
      expect(menuOf(testId)).not.toBeNull()
      trigger.focus()
      await act(async () => {
        trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      })
      expect(menuOf(testId)).toBeNull()
      expect(dialog()).not.toBeNull()
      expect(trigger.textContent).toBe(beforeText)

      await act(async () => trigger.click())
      expect(menuOf(testId)).not.toBeNull()
      await act(async () => trigger.click())
      expect(menuOf(testId)).toBeNull()
      expect(trigger.textContent).toBe(beforeText)
    }
    expect(calls).toEqual([])
    expect(editor.state.doc.nodes[id].fills[0].color).toBe(beforeColor)
    expect(dialog()!.dataset.channelDepth).toBe('8')
    expect(triggerOf('color-picker-gamut')!.textContent).toContain('sRGB')
    if (uiMode === 'figma') expect(triggerOf('color-picker-blend')!.textContent).toContain('正常')
  })
}
