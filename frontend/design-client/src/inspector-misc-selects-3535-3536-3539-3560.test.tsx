// @vitest-environment jsdom
// Regression contracts for the Linux inspector native-select reports:
// #3535 vector brush source/mode/direction, #3536 frame preset category,
// #3539 component instance replacement, and #3560 Sketch corner style.
// These are mounted jsdom DOM contracts plus real Editor transactions; they do
// not claim Linux Electron visual acceptance.
import React, { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { ComponentPanel } from './ComponentPanel'
import { Editor } from './engine'
import { FramePresetPanel } from './FramePresetPanel'
import { interfacePreference } from './interface-preference'
import { blank, node, paint } from './model'
import { pathNetwork } from './path-network'
import { SketchCornerControls } from './SketchCornerControls'
import { VectorBrushPanel } from './VectorBrushPanel'
import { defaultVectorBrush } from './vector-brush'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
const editors: Editor[] = []

beforeEach(() => {
  interfacePreference.reset()
  localStorage.clear()
  Element.prototype.scrollTo = () => {}
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as typeof ResizeObserver
  }
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  host?.remove()
  host = undefined
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

async function mountView(element: React.ReactElement) {
  if (!root) {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  }
  await act(async () => { root!.render(element) })
}

async function unmountView() {
  if (root) await act(async () => root!.unmount())
  root = undefined
  host?.remove()
  host = undefined
}

function newEditor(doc = blank('Inspector selects')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function ButtonHarness({ editor, id }: { editor: Editor; id: string }) {
  const snap = useSyncExternalStore(editor.subscribe, editor.snapshot)
  return <VectorBrushPanel editor={editor} node={snap.doc.nodes[id]} />
}

function ComponentHarness({ editor, id }: { editor: Editor; id: string }) {
  const snap = useSyncExternalStore(editor.subscribe, editor.snapshot)
  return <ComponentPanel editor={editor} node={snap.doc.nodes[id]} ids={[id]} />
}

function CornerHarness({ editor, id }: { editor: Editor; id: string }) {
  const snap = useSyncExternalStore(editor.subscribe, editor.snapshot)
  const target = snap.doc.nodes[id]
  return <SketchCornerControls node={target} unitScale={1}
    update={(fn, label) => { editor.updateProperties([id], fn, label) }} />
}

const listbox = (label: string) =>
  document.querySelector<HTMLElement>(`[role="listbox"][aria-label="${label}"]`)

function optionValues(menu: HTMLElement) {
  return [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(option => option.dataset.value)
}

function optionLabels(menu: HTMLElement) {
  return [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(option => option.textContent)
}

function option(menu: HTMLElement, value: string) {
  const target = menu.querySelector<HTMLButtonElement>(`[role="option"][data-value="${value}"]`)
  expect(target, `option ${value}`).not.toBeNull()
  return target!
}

async function openListbox(trigger: HTMLButtonElement, label: string) {
  expect(trigger.tagName).toBe('BUTTON')
  expect(trigger.getAttribute('role')).toBe('combobox')
  await act(async () => { trigger.click() })
  const menu = listbox(label)
  expect(menu, `${label} listbox`).not.toBeNull()
  expect(menu!.className).toContain('app-select-menu')
  return menu!
}

async function dismissWithEscape(trigger: HTMLButtonElement, label: string) {
  await act(async () => {
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(listbox(label)).toBeNull()
}

async function dismissWithRepeatTrigger(trigger: HTMLButtonElement, label: string) {
  await act(async () => { trigger.click() })
  expect(listbox(label)).toBeNull()
}

function buttonByLabel(scope: ParentNode, label: string) {
  const button = scope.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  expect(button, `${label} trigger`).not.toBeNull()
  return button!
}

test('#3535 vector brush source, mode and direction are app listboxes in both layouts without native selects', async () => {
  for (const uiMode of ['sketch', 'figma'] as const) {
    interfacePreference.set({ uiMode, locale: 'zh-CN' })
    const doc = blank('Brush selects')
    const target = node('vector', 0, 0, 40, 20)
    target.name = 'Line'
    target.network = pathNetwork('M0 0L40 0L40 20L0 20Z')
    target.fills = [paint()]
    const source = node('vector', 0, 0, 4, 2)
    source.name = 'Source shape'
    source.network = pathNetwork('M0 0L4 0L4 2L0 2Z')
    source.fills = [paint()]
    target.vectorBrush = { ...defaultVectorBrush(source.network), mode: 'scatter' }
    const group = node('group', 100, 0, 20, 20)
    group.name = 'Compound'
    group.children = [source.id]
    doc.nodes[target.id] = target
    doc.nodes[source.id] = source
    doc.nodes[group.id] = group
    doc.pages[0].children = [target.id, group.id]
    const editor = newEditor(doc)
    await mountView(<ButtonHarness editor={editor} id={target.id} />)

    const details = host!.querySelector('details')!
    await act(async () => { details.open = true; details.dispatchEvent(new Event('toggle')) })
    expect(host!.querySelectorAll('select')).toHaveLength(0)

    const sourceTrigger = host!.querySelector<HTMLButtonElement>('button[aria-label="笔刷源图形"]')!
    expect(sourceTrigger).not.toBeNull()
    expect(sourceTrigger.querySelector('.app-select-label')?.textContent).toBe('选择闭合矢量或多色编组源')
    const applyButton = [...host!.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '替换源快照')!
    expect(applyButton.disabled).toBe(true)

    let menu = await openListbox(sourceTrigger, '笔刷源图形')
    expect(menu.closest('details')).toBeNull()
    expect(optionValues(menu)).toEqual(['', source.id, group.id])
    expect(optionLabels(menu)).toEqual(['选择闭合矢量或多色编组源', 'Source shape', 'Compound (复合源)'])
    expect(option(menu, '')!.getAttribute('aria-selected')).toBe('true')

    await dismissWithEscape(sourceTrigger, '笔刷源图形')
    expect(sourceTrigger.querySelector('.app-select-label')?.textContent).toBe('选择闭合矢量或多色编组源')
    expect(applyButton.disabled).toBe(true)
    expect(editor.canUndo).toBe(false)

    await openListbox(sourceTrigger, '笔刷源图形')
    await dismissWithRepeatTrigger(sourceTrigger, '笔刷源图形')
    expect(sourceTrigger.querySelector('.app-select-label')?.textContent).toBe('选择闭合矢量或多色编组源')
    expect(applyButton.disabled).toBe(true)
    expect(editor.canUndo).toBe(false)

    menu = await openListbox(sourceTrigger, '笔刷源图形')
    await act(async () => { option(menu, group.id).click() })
    expect(listbox('笔刷源图形')).toBeNull()
    expect(sourceTrigger.querySelector('.app-select-label')?.textContent).toBe('Compound (复合源)')
    expect(applyButton.disabled).toBe(false)
    expect(editor.canUndo).toBe(false)

    const modeTrigger = host!.querySelector<HTMLButtonElement>('button[aria-label="矢量笔刷模式"]')!
    expect(modeTrigger).not.toBeNull()
    menu = await openListbox(modeTrigger, '矢量笔刷模式')
    expect(optionValues(menu)).toEqual(['scatter', 'stretch'])
    expect(optionLabels(menu)).toEqual(['Scatter 散布', 'Stretch 拉伸'])
    expect(option(menu, 'scatter')!.getAttribute('aria-selected')).toBe('true')
    await dismissWithEscape(modeTrigger, '矢量笔刷模式')
    expect(editor.state.doc.nodes[target.id].vectorBrush?.mode).toBe('scatter')
    await openListbox(modeTrigger, '矢量笔刷模式')
    await dismissWithRepeatTrigger(modeTrigger, '矢量笔刷模式')
    expect(editor.state.doc.nodes[target.id].vectorBrush?.mode).toBe('scatter')
    menu = await openListbox(modeTrigger, '矢量笔刷模式')
    await act(async () => { option(menu, 'stretch').click() })
    expect(editor.state.doc.nodes[target.id].vectorBrush?.mode).toBe('stretch')
    expect(modeTrigger.querySelector('.app-select-label')?.textContent).toBe('Stretch 拉伸')

    const directionTrigger = host!.querySelector<HTMLButtonElement>('button[aria-label="笔刷方向"]')!
    expect(directionTrigger).not.toBeNull()
    menu = await openListbox(directionTrigger, '笔刷方向')
    expect(optionValues(menu)).toEqual(['forward', 'backward'])
    expect(optionLabels(menu)).toEqual(['正向 Forward', '反向 Backward'])
    await dismissWithEscape(directionTrigger, '笔刷方向')
    expect(editor.state.doc.nodes[target.id].vectorBrush?.direction).toBeUndefined()
    await openListbox(directionTrigger, '笔刷方向')
    await dismissWithRepeatTrigger(directionTrigger, '笔刷方向')
    expect(editor.state.doc.nodes[target.id].vectorBrush?.direction).toBeUndefined()
    menu = await openListbox(directionTrigger, '笔刷方向')
    await act(async () => { option(menu, 'backward').click() })
    expect(editor.state.doc.nodes[target.id].vectorBrush?.direction).toBe('backward')
    expect(directionTrigger.querySelector('.app-select-label')?.textContent).toBe('反向 Backward')
    menu = await openListbox(directionTrigger, '笔刷方向')
    await act(async () => { option(menu, 'forward').click() })
    expect(editor.state.doc.nodes[target.id].vectorBrush?.direction).toBeUndefined()

    await unmountView()
  }
})

test('#3536 frame preset category is an app listbox inside the dialog in both layouts and keeps Escape local', async () => {
  for (const uiMode of ['sketch', 'figma'] as const) {
    interfacePreference.set({ uiMode, locale: 'zh-CN' })
    const doc = blank('Preset selects')
    const frame = node('frame', 80, 90, 1440, 1640)
    frame.name = '01_Dashboard'
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
    const editor = newEditor(doc)
    editor.select([frame.id])
    const closed = vi.fn()
    await mountView(<FramePresetPanel editor={editor} onClose={closed} intent="apply" />)

    const dialog = document.querySelector<HTMLElement>('.frame-preset-panel')!
    expect(dialog).not.toBeNull()
    expect(dialog.querySelectorAll('select')).toHaveLength(0)
    const trigger = dialog.querySelector<HTMLButtonElement>('.frame-preset-toolbar .app-select-trigger')!
    expect(trigger).not.toBeNull()
    expect(trigger.getAttribute('aria-label')).toBe('预设分类')
    expect(trigger.querySelector('.app-select-label')?.textContent).toBe('全部分类')
    const values = uiMode === 'sketch'
      ? ['all', 'phone', 'tablet', 'desktop', 'presentation', 'watch', 'paper', 'social', 'plugin']
      : ['all', 'phone', 'tablet', 'desktop', 'presentation', 'watch', 'paper', 'social', 'plugin', 'archive']
    const zhLabels = uiMode === 'sketch'
      ? ['全部分类', '手机', '平板', '桌面', '演示文稿', '手表', '纸张', '社交媒体', '插件']
      : ['全部分类', '手机', '平板', '桌面', '演示文稿', '手表', '纸张', '社交媒体', 'Figma 社区', '归档']
    const enLabels = uiMode === 'sketch'
      ? ['All categories', 'Phone', 'Tablet', 'Desktop', 'Presentation', 'Watch', 'Paper', 'Social media', 'Plugin']
      : ['All categories', 'Phone', 'Tablet', 'Desktop', 'Presentation', 'Watch', 'Paper', 'Social media', 'Figma Community', 'Archive']

    let menu = await openListbox(trigger, '预设分类')
    expect(menu.closest('[role="dialog"]')).toBe(dialog)
    expect(optionValues(menu)).toEqual(values)
    expect(optionLabels(menu)).toEqual(zhLabels)
    expect(option(menu, 'all')!.getAttribute('aria-selected')).toBe('true')

    await dismissWithEscape(trigger, '预设分类')
    expect(document.querySelector('.frame-preset-panel')).toBe(dialog)
    expect(closed).not.toHaveBeenCalled()
    expect(trigger.querySelector('.app-select-label')?.textContent).toBe('全部分类')

    await openListbox(trigger, '预设分类')
    await dismissWithRepeatTrigger(trigger, '预设分类')
    expect(document.querySelector('.frame-preset-panel')).toBe(dialog)
    expect(closed).not.toHaveBeenCalled()
    expect(trigger.querySelector('.app-select-label')?.textContent).toBe('全部分类')

    const allCount = dialog.querySelectorAll('.frame-preset-list button').length
    menu = await openListbox(trigger, '预设分类')
    await act(async () => { option(menu, 'tablet').click() })
    expect(listbox('预设分类')).toBeNull()
    expect(trigger.querySelector('.app-select-label')?.textContent).toBe('平板')
    const filteredCount = dialog.querySelectorAll('.frame-preset-list button').length
    expect(filteredCount).toBeGreaterThan(0)
    expect(filteredCount).toBeLessThan(allCount)

    await act(async () => { interfacePreference.set({ uiMode, locale: 'en' }) })
    expect(trigger.getAttribute('aria-label')).toBe('Preset category')
    expect(trigger.querySelector('.app-select-label')?.textContent).toBe('Tablet')
    menu = await openListbox(trigger, 'Preset category')
    expect(optionValues(menu)).toEqual(values)
    expect(optionLabels(menu)).toEqual(enLabels)
    expect(option(menu, 'tablet')!.getAttribute('aria-selected')).toBe('true')
    await dismissWithEscape(trigger, 'Preset category')
    expect(document.querySelector('.frame-preset-panel')).toBe(dialog)
    expect(closed).not.toHaveBeenCalled()

    await unmountView()
  }
})

test('#3539 component replacement select is an app listbox in both layouts and swaps the instance', async () => {
  for (const uiMode of ['sketch', 'figma'] as const) {
    interfacePreference.set({ uiMode, locale: 'zh-CN' })
    const doc = blank('Component selects')
    const pagination = node('frame', 0, 0, 80, 40)
    pagination.name = 'Pagination'
    pagination.component = { variants: {}, properties: {} }
    const createButton = node('frame', 100, 0, 80, 40)
    createButton.name = 'Create button'
    createButton.component = { variants: {}, properties: {} }
    const instance = node('frame', 0, 100, 80, 40)
    instance.name = 'Pagination instance'
    instance.instance = { componentId: pagination.id, overrides: {}, propertyValues: {} }
    doc.nodes[pagination.id] = pagination
    doc.nodes[createButton.id] = createButton
    doc.nodes[instance.id] = instance
    doc.pages[0].children = [pagination.id, createButton.id, instance.id]
    const editor = newEditor(doc)
    await mountView(<ComponentHarness editor={editor} id={instance.id} />)

    expect(host!.querySelectorAll('select')).toHaveLength(0)
    const trigger = buttonByLabel(host!, '替换组件')
    expect(trigger.querySelector('.app-select-label')?.textContent).toBe('Pagination')
    if (uiMode === 'sketch') {
      expect(host!.querySelector('.sketch-instance-choice .component-source')?.textContent).toBe('Pagination')
    }
    expect(trigger.disabled).toBe(false)

    let menu = await openListbox(trigger, '替换组件')
    expect(optionValues(menu)).toEqual([pagination.id, createButton.id])
    expect(optionLabels(menu)).toEqual(['Pagination', 'Create button'])
    expect(option(menu, pagination.id)!.getAttribute('aria-selected')).toBe('true')

    await dismissWithEscape(trigger, '替换组件')
    expect(editor.state.doc.nodes[instance.id].instance?.componentId).toBe(pagination.id)
    expect(trigger.querySelector('.app-select-label')?.textContent).toBe('Pagination')
    expect(editor.canUndo).toBe(false)

    await openListbox(trigger, '替换组件')
    await dismissWithRepeatTrigger(trigger, '替换组件')
    expect(editor.state.doc.nodes[instance.id].instance?.componentId).toBe(pagination.id)
    expect(editor.canUndo).toBe(false)

    menu = await openListbox(trigger, '替换组件')
    await act(async () => { option(menu, createButton.id).click() })
    expect(listbox('替换组件')).toBeNull()
    expect(editor.state.doc.nodes[instance.id].instance?.componentId).toBe(createButton.id)
    expect(trigger.querySelector('.app-select-label')?.textContent).toBe('Create button')
    if (uiMode === 'sketch') {
      expect(host!.querySelector('.sketch-instance-choice .component-source')?.textContent).toBe('Create button')
    }

    await act(async () => { editor.updateProperties([instance.id], target => { target.locked = true }, '锁定实例') })
    expect(trigger.disabled).toBe(uiMode === 'sketch')
    if (uiMode === 'sketch') {
      await act(async () => { trigger.click() })
      expect(listbox('替换组件')).toBeNull()
    }

    await unmountView()
  }
})

test('#3560 Sketch corner style is an app listbox with localized options, disabled mixed state and local Escape', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const doc = blank('Corner selects')
  const rect = node('rectangle', 8, 8, 48, 48)
  rect.radii = [8, 8, 8, 8]
  rect.fills = [paint()]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = newEditor(doc)
  await mountView(<CornerHarness editor={editor} id={rect.id} />)

  expect(host!.querySelectorAll('select')).toHaveLength(0)
  const trigger = buttonByLabel(host!, '圆角样式')
  expect(trigger.querySelector('.app-select-label')?.textContent).toBe('圆角')
  let menu = await openListbox(trigger, '圆角样式')
  expect(optionValues(menu)).toEqual(['auto', 'rounded', 'smooth', 'angled', 'inside-square', 'inside-arc'])
  expect(optionLabels(menu)).toEqual(['自动', '圆角', '平滑', '成角度的', '内直角', '内弧'])
  expect(option(menu, 'rounded')!.getAttribute('aria-selected')).toBe('true')

  const version = editor.state.version
  await dismissWithEscape(trigger, '圆角样式')
  expect(editor.state.version).toBe(version)
  expect(trigger.querySelector('.app-select-label')?.textContent).toBe('圆角')

  await openListbox(trigger, '圆角样式')
  await dismissWithRepeatTrigger(trigger, '圆角样式')
  expect(editor.state.version).toBe(version)
  expect(trigger.querySelector('.app-select-label')?.textContent).toBe('圆角')

  menu = await openListbox(trigger, '圆角样式')
  await act(async () => { option(menu, 'smooth').click() })
  expect(listbox('圆角样式')).toBeNull()
  expect(editor.state.doc.nodes[rect.id].smoothing).toBe(0.6)
  expect(trigger.querySelector('.app-select-label')?.textContent).toBe('平滑')

  menu = await openListbox(trigger, '圆角样式')
  await act(async () => { option(menu, 'angled').click() })
  expect(editor.state.doc.nodes[rect.id].cornerStyle).toBe('angled')
  expect(editor.state.doc.nodes[rect.id].smoothing).toBe(0)
  expect(trigger.querySelector('.app-select-label')?.textContent).toBe('成角度的')

  await act(async () => { interfacePreference.set({ uiMode: 'sketch', locale: 'en' }) })
  const englishTrigger = buttonByLabel(host!, 'Corner style')
  expect(englishTrigger.querySelector('.app-select-label')?.textContent).toBe('Angled')
  menu = await openListbox(englishTrigger, 'Corner style')
  expect(optionValues(menu)).toEqual(['auto', 'rounded', 'smooth', 'angled', 'inside-square', 'inside-arc'])
  expect(optionLabels(menu)).toEqual(['Auto', 'Rounded', 'Smooth', 'Angled', 'Inside Square', 'Inside Arc'])
  expect(option(menu, 'angled')!.getAttribute('aria-selected')).toBe('true')
  await dismissWithEscape(englishTrigger, 'Corner style')

  await act(async () => {
    editor.updateProperties([rect.id], target => { target.cornerStyles = ['angled', null, null, null] }, '混合圆角')
  })
  const mixedTrigger = buttonByLabel(host!, 'Corner style')
  expect(mixedTrigger.querySelector('.app-select-label')?.textContent).toBe('Mixed')
  menu = await openListbox(mixedTrigger, 'Corner style')
  expect(optionValues(menu)).toEqual(['mixed', 'auto', 'rounded', 'smooth', 'angled', 'inside-square', 'inside-arc'])
  expect(optionLabels(menu)).toEqual(['Mixed', 'Auto', 'Rounded', 'Smooth', 'Angled', 'Inside Square', 'Inside Arc'])
  const mixedOption = option(menu, 'mixed')
  expect(mixedOption.disabled).toBe(true)
  expect(mixedOption.getAttribute('aria-disabled')).toBe('true')
  expect(mixedOption.getAttribute('aria-selected')).toBe('true')
})
