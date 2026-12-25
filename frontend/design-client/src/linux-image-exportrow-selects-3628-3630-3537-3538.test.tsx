// @vitest-environment jsdom
// Focused regression coverage for the Linux native-list reports:
// #3628 / #3630 inspector image fill "Fit mode", #3537 Figma export row
// options "Color profile", #3538 Sketch export row "Affix mode".
// These are mounted jsdom DOM contracts plus real Editor transactions; they do
// not claim Linux Electron visual acceptance.
import React, { act, useState, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { NodeExportPanel } from './NodeExportPanel'
import { PaintEditor } from './PaintEditor'
import { Editor } from './engine'
import { readLayerExportOptions, readSketchExportAffixMode, setSketchExportAffixMode } from './export-metadata'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, uid, type Matrix, type Paint } from './model'
import { translateProperty } from './property-interface-messages'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

beforeEach(() => {
  interfacePreference.reset()
  localStorage.clear()
  host = document.createElement('div')
  host.className = 'editor-shell'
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
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

async function render(element: React.ReactNode, uiMode: 'figma' | 'sketch' = 'figma') {
  host!.dataset.uiMode = uiMode
  await act(async () => { root!.render(element) })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

function listbox(label: string) {
  return document.querySelector<HTMLElement>(`[role="listbox"][aria-label="${label}"]`)
}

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

function trigger(label: string, scope: ParentNode = host!) {
  const button = scope.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  expect(button, `${label} trigger`).not.toBeNull()
  expect(button!.getAttribute('role')).toBe('combobox')
  expect(scope.querySelector(`select[aria-label="${label}"]`), `${label} native select`).toBeNull()
  return button!
}

async function openListbox(button: HTMLButtonElement, label: string) {
  await act(async () => { button.click() })
  const menu = listbox(label)
  expect(menu, `${label} listbox`).not.toBeNull()
  expect(menu!.className).toContain('app-select-menu')
  return menu!
}

async function dismissWithEscape(button: HTMLButtonElement, label: string) {
  await act(async () => {
    button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(listbox(label)).toBeNull()
}

async function dismissWithRepeatTrigger(button: HTMLButtonElement, label: string) {
  await act(async () => { button.click() })
  expect(listbox(label)).toBeNull()
}

function ImageFillHarness({ initial, onValue }: { initial: Paint; onValue: (value: Paint) => void }) {
  const [value, setValue] = useState(initial)
  return <PaintEditor
    value={value}
    maxImagePixels={4_000_000}
    onChange={next => { onValue(next); setValue(next) }}
  />
}

function ExportRowHarness({ current, id, figmaMode }: { current: Editor; id: string; figmaMode: boolean }) {
  const state = useSyncExternalStore(current.subscribe, current.panelSnapshot)
  return <NodeExportPanel editor={current} node={state.doc.nodes[id]} figmaMode={figmaMode} />
}

function exportDoc() {
  const doc = blank('Export row selects')
  doc.schemaVersion = 10
  const board = node('frame', 0, 0, 300, 200)
  board.name = '01_Dashboard'
  board.exportSettings = [{ id: uid(), format: 'png', scale: 1, suffix: '' }]
  doc.nodes[board.id] = board
  doc.pages[0].children = [board.id]
  return { doc, board }
}

test('#3628 #3630 image fit is an app listbox in both layouts with preserved options, copy and selection', async () => {
  for (const uiMode of ['figma', 'sketch'] as const) {
    await act(async () => { interfacePreference.set({ uiMode, locale: 'zh-CN' }) })
    const initial: Paint = { ...paint('#ff0000'), kind: 'image' }
    let latest = initial
    await render(<ImageFillHarness key={uiMode} initial={initial} onValue={next => { latest = next }} />, uiMode)

    const fit = trigger('图片适应方式')
    expect(fit.getAttribute('aria-haspopup')).toBe('listbox')
    expect(fit.disabled).toBe(false)
    expect(fit.querySelector('.app-select-label')?.textContent).toBe('填充')

    let menu = await openListbox(fit, '图片适应方式')
    expect(optionValues(menu)).toEqual(['cover', 'contain', 'stretch'])
    expect(optionLabels(menu)).toEqual(['填充', '适应', '拉伸'])
    expect(option(menu, 'cover').getAttribute('aria-selected')).toBe('true')

    await dismissWithEscape(fit, '图片适应方式')
    expect(latest).toBe(initial)
    expect(fit.querySelector('.app-select-label')?.textContent).toBe('填充')

    menu = await openListbox(fit, '图片适应方式')
    await dismissWithRepeatTrigger(fit, '图片适应方式')
    expect(latest).toBe(initial)

    menu = await openListbox(fit, '图片适应方式')
    await act(async () => { option(menu, 'contain').click() })
    expect(listbox('图片适应方式')).toBeNull()
    expect(latest.fit).toBe('contain')
    expect(fit.querySelector('.app-select-label')?.textContent).toBe('适应')

    menu = await openListbox(fit, '图片适应方式')
    expect(option(menu, 'contain').getAttribute('aria-selected')).toBe('true')
    await act(async () => { option(menu, 'stretch').click() })
    expect(latest.fit).toBe('stretch')
    expect(latest.tile).toBeUndefined()
    expect(latest.transform).toBeUndefined()
    expect(fit.querySelector('.app-select-label')?.textContent).toBe('拉伸')
  }
})

test('#3628 image fit keeps English copy and the transform/tile disabled state', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const initial: Paint = { ...paint('#ff0000'), kind: 'image' }
  await render(<ImageFillHarness key="en-basic" initial={initial} onValue={() => {}} />, 'figma')
  const fit = trigger('Image fit')
  expect(fit.querySelector('.app-select-label')?.textContent).toBe('Fill')
  const menu = await openListbox(fit, 'Image fit')
  expect(optionValues(menu)).toEqual(['cover', 'contain', 'stretch'])
  expect(optionLabels(menu)).toEqual(['Fill', 'Fit', 'Stretch'])
  await dismissWithEscape(fit, 'Image fit')

  const locked: Paint = { ...paint('#ff0000'), kind: 'image', transform: [1, 0.25, 0, 1, 0, 0] as Matrix }
  await render(<ImageFillHarness key="en-locked" initial={locked} onValue={() => {}} />, 'figma')
  const disabled = trigger('Image fit')
  expect(disabled.disabled).toBe(true)
  await act(async () => { disabled.click() })
  expect(listbox('Image fit')).toBeNull()

  // A pure rotation keeps the fit selector usable; only a skewed crop
  // transform (or active tiling) still disables it.
  const rotated: Paint = { ...paint('#ff0000'), kind: 'image', transform: [0, 1, -1, 0, 1, 0] as Matrix }
  await render(<ImageFillHarness key="en-rotated" initial={rotated} onValue={() => {}} />, 'figma')
  expect(trigger('Image fit').disabled).toBe(false)
})

test('#3538 Sketch export row affix mode is an app listbox that updates and dismisses safely', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  const { doc, board } = exportDoc()
  editor = new Editor(doc)
  const current = editor
  await render(<ExportRowHarness current={current} id={board.id} figmaMode={false} />, 'sketch')

  const affix = trigger('前后缀模式 1')
  expect(affix.closest('.node-export-affix-mode')).not.toBeNull()
  expect(affix.querySelector('.app-select-label')?.textContent).toBe('后缀')

  let menu = await openListbox(affix, '前后缀模式 1')
  expect(optionValues(menu)).toEqual(['suffix', 'prefix'])
  expect(optionLabels(menu)).toEqual(['后缀', '前缀'])
  expect(option(menu, 'suffix').getAttribute('aria-selected')).toBe('true')

  const before = current.state.doc
  await dismissWithEscape(affix, '前后缀模式 1')
  expect(current.state.doc).toBe(before)
  expect(readSketchExportAffixMode(current.state.doc, current.state.doc.nodes[board.id], 0)).toBe('suffix')
  expect(affix.querySelector('.app-select-label')?.textContent).toBe('后缀')

  menu = await openListbox(affix, '前后缀模式 1')
  await dismissWithRepeatTrigger(affix, '前后缀模式 1')
  expect(current.state.doc).toBe(before)
  expect(affix.querySelector('.app-select-label')?.textContent).toBe('后缀')

  menu = await openListbox(affix, '前后缀模式 1')
  await act(async () => { option(menu, 'prefix').click() })
  expect(listbox('前后缀模式 1')).toBeNull()
  expect(readSketchExportAffixMode(current.state.doc, current.state.doc.nodes[board.id], 0)).toBe('prefix')
  expect(affix.querySelector('.app-select-label')?.textContent).toBe('前缀')
})

test('#3538 Figma affix mode only renders for prefix and uses the app listbox', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const { doc, board } = exportDoc()
  editor = new Editor(doc)
  let current = editor
  await render(<ExportRowHarness current={current} id={board.id} figmaMode />, 'figma')
  expect(host!.querySelector('select[aria-label="前后缀模式 1"]')).toBeNull()
  expect(host!.querySelector('button[aria-label="前后缀模式 1"]')).toBeNull()

  // Prefix rows keep the mode control in Figma, now as an app listbox.
  setSketchExportAffixMode(doc, board, 0, 'prefix')
  editor.dispose()
  editor = new Editor(doc)
  current = editor
  await render(<ExportRowHarness current={current} id={board.id} figmaMode />, 'figma')
  const affix = trigger('前后缀模式 1')
  expect(affix.querySelector('.app-select-label')?.textContent).toBe('前缀')
  const menu = await openListbox(affix, '前后缀模式 1')
  expect(optionValues(menu)).toEqual(['suffix', 'prefix'])
  expect(optionLabels(menu)).toEqual(['后缀', '前缀'])
  expect(option(menu, 'prefix').getAttribute('aria-selected')).toBe('true')
  await act(async () => { option(menu, 'suffix').click() })
  expect(readSketchExportAffixMode(current.state.doc, current.state.doc.nodes[board.id], 0)).toBe('suffix')
  expect(host!.querySelector('button[aria-label="前后缀模式 1"]')).toBeNull()
})

test('#3537 Figma export row color profile is an app listbox that updates and dismisses safely', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const { doc, board } = exportDoc()
  editor = new Editor(doc)
  const current = editor
  await render(<ExportRowHarness current={current} id={board.id} figmaMode />, 'figma')

  const optionsButton = host!.querySelector<HTMLButtonElement>('button[aria-label="导出选项 1"]')!
  await act(async () => { optionsButton.click() })
  const popover = host!.querySelector<HTMLElement>('[aria-label="导出选项面板 1"]')!
  expect(popover).not.toBeNull()
  expect(popover.textContent).toContain('色彩配置')

  const profile = trigger('色彩配置 1', popover)
  expect(profile.querySelector('.app-select-label')?.textContent).toBe('与文档一致')
  const profileOf = () => readLayerExportOptions(current.state.doc, current.state.doc.nodes[board.id], 0).colorProfile

  let menu = await openListbox(profile, '色彩配置 1')
  expect(optionValues(menu)).toEqual(['DOCUMENT', 'SRGB', 'DISPLAY_P3'])
  expect(optionLabels(menu)).toEqual(['与文档一致', 'sRGB', 'Display P3'])
  expect(option(menu, 'DOCUMENT').getAttribute('aria-selected')).toBe('true')

  const before = current.state.doc
  await dismissWithEscape(profile, '色彩配置 1')
  expect(current.state.doc).toBe(before)
  expect(profileOf()).toBe('DOCUMENT')
  expect(profile.querySelector('.app-select-label')?.textContent).toBe('与文档一致')

  menu = await openListbox(profile, '色彩配置 1')
  await dismissWithRepeatTrigger(profile, '色彩配置 1')
  expect(current.state.doc).toBe(before)
  expect(profileOf()).toBe('DOCUMENT')

  menu = await openListbox(profile, '色彩配置 1')
  await act(async () => { option(menu, 'SRGB').click() })
  expect(listbox('色彩配置 1')).toBeNull()
  expect(profileOf()).toBe('SRGB')
  expect(profile.querySelector('.app-select-label')?.textContent).toBe('sRGB')

  menu = await openListbox(profile, '色彩配置 1')
  expect(option(menu, 'SRGB').getAttribute('aria-selected')).toBe('true')
  await act(async () => { option(menu, 'DISPLAY_P3').click() })
  expect(profileOf()).toBe('DISPLAY_P3')
  expect(profile.querySelector('.app-select-label')?.textContent).toBe('Display P3')
})

test('#3537 color profile keeps English copy', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  const { doc, board } = exportDoc()
  editor = new Editor(doc)
  const current = editor
  await render(<ExportRowHarness current={current} id={board.id} figmaMode />, 'figma')
  const optionsButton = host!.querySelector<HTMLButtonElement>('button[aria-label="Export options 1"]')!
  await act(async () => { optionsButton.click() })
  const popover = host!.querySelector<HTMLElement>('[aria-label="Export options panel 1"]')!
  expect(popover.textContent).toContain('Color profile')
  const profile = trigger('Color profile 1', popover)
  expect(profile.querySelector('.app-select-label')?.textContent).toBe('Same as current (Document)')
  const menu = await openListbox(profile, 'Color profile 1')
  expect(optionLabels(menu)).toEqual(['Same as current (Document)', 'sRGB', 'Display P3'])
  await dismissWithEscape(profile, 'Color profile 1')
})

test('#4486 image Tile mode exposes scale and rotation controls for kernel fields', async () => {
  const initial: Paint = {
    ...paint('#ff0000'), kind: 'image', image: 'data:image/png;base64,AA==',
    tile: { mode: 'grid', size: [0, 0], offset: [0, 0], scale: 1.25, rotation: 15 },
  }
  let latest = initial
  await render(<ImageFillHarness initial={initial} onValue={next => { latest = next }} />, 'figma')
  const section = host!.querySelector<HTMLElement>('[data-testid="pattern-tile-controls"]')!
  expect(section).not.toBeNull()
  const scale = section.querySelector<HTMLInputElement>('input[aria-label="缩放 %"]')!
  const rotation = section.querySelector<HTMLInputElement>('input[aria-label="旋转 °"]')!
  expect(scale.value).toBe('125')
  expect(rotation.value).toBe('15')
  const setValue = (input: HTMLInputElement, value: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }
  await act(async () => setValue(scale, '250'))
  await act(async () => scale.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
  expect(latest.tile?.scale).toBeCloseTo(2.5, 6)
  await act(async () => setValue(rotation, '45'))
  await act(async () => rotation.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
  expect(latest.tile?.rotation).toBe(45)
})

test('#4418 image fill renders one fit control, supports non-crop quarter-turn rotation, and localizes crop notice', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const doc = blank('Image rotate')
  doc.schemaVersion = 14
  const rect = node('rectangle', 0, 0, 200, 120)
  const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  const imagePaint: Paint = { ...paint('#ffffff'), kind: 'image', image, fit: 'cover' }
  rect.fills = [imagePaint]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  editor = new Editor(doc)
  editor.select([rect.id])
  let latest: Paint = imagePaint
  await render(<PaintEditor editor={editor} nodeId={rect.id} value={imagePaint} maxImagePixels={4_000_000} onChange={next => { latest = next }} />, 'figma')
  expect(host!.querySelector('[data-testid="image-fill-mode"]')).toBeNull()
  expect(trigger('图片适应方式').querySelector('.app-select-label')?.textContent).toBe('填充')
  const rotateRight = host!.querySelector<HTMLButtonElement>('[data-testid="image-rotate-right"]')!
  expect(rotateRight.disabled).toBe(false)
  await act(async () => rotateRight.click())
  expect(latest.transform).toBeTruthy()
  expect(Math.abs(latest.transform?.[0] ?? 1)).toBeLessThan(1e-6)
  expect(Math.abs(latest.transform?.[3] ?? 1)).toBeLessThan(1e-6)
  expect(Math.abs(latest.transform?.[1] ?? 0)).toBeGreaterThan(0)
  expect(translateProperty('请选中可裁剪的图片图层', 'en')).toBe('Select an image layer that can be cropped')
})
