// @vitest-environment jsdom
// Regression contracts for #4809: Sketch template catalogue/filtering/copy,
// mode-gated Accessibility settings and single Appearance control, plus Sketch
// prototype top-level fixed constraint and overlay target alignment entry.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { FramePresetPanel } from './FramePresetPanel'
import { Inspector } from './Inspector'
import { PendingEditContext } from './pending-edit-context'
import { SketchFrameTemplates } from './SketchTemplateBrowser'
import { SettingsDialog } from './SettingsDialog'
import { SketchInteractionPanel } from './SketchInteractionPanel'
import { SketchPrototypePopup } from './SketchPrototypePopup'
import { filterFramePresets, sketchFrameCategories } from './frame-presets'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import { sketchOverlay } from './sketch-overlay'
import { sketchFrameAdjustsContent } from './sketch-frame-resize'
import { readSketchNodeBinding } from './sketch-node-bindings'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement
let editor: Editor | undefined

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host.remove()
  interfacePreference.reset()
  document.body.replaceChildren()
})

async function render(element: React.ReactNode) {
  await act(async () => root?.render(element))
}

async function setInput(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function chooseOption(label: string, value: string) {
  const trigger = host.querySelector<HTMLButtonElement>(`button[role="combobox"][aria-label="${label}"]`)
  expect(trigger).not.toBeNull()
  await act(async () => trigger!.click())
  const option = document.querySelector<HTMLButtonElement>(`[role="listbox"][aria-label="${label}"] [role="option"][data-value="${value}"]`)
  expect(option).not.toBeNull()
  await act(async () => option!.click())
}

async function setSelect(select: HTMLSelectElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, value)
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

test('Sketch frame catalogue fills every category and search hides empty category headers', async () => {
  for (const category of Object.keys(sketchFrameCategories)) {
    expect(filterFramePresets('', category as keyof typeof sketchFrameCategories, 'sketch').length, category).toBeGreaterThan(0)
  }
  expect(filterFramePresets('', 'presentation', 'sketch').map(preset => preset.name)).toEqual(['Slide 16:9', 'Slide 4:3'])
  expect(filterFramePresets('A4', 'paper', 'sketch')).toMatchObject([{ name: 'A4', width: 595, height: 842 }])

  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  editor = new Editor(blank('Sketch templates 4809'))
  await render(<SketchFrameTemplates editor={editor} />)
  const headings = () => [...host.querySelectorAll('.sketch-frame-template-list h3')].map(item => item.textContent)
  expect(headings()).toContain('演示文稿')
  expect(headings()).toContain('纸张')
  const search = host.querySelector<HTMLInputElement>('input[aria-label="搜索画框预设"]')!
  expect(search).not.toBeNull()
  await setInput(search, 'iPhone 17')
  expect(headings()).toEqual(['手机'])
  expect(host.querySelectorAll('.sketch-frame-template-list').length).toBe(1)
  for (const section of host.querySelectorAll('.sketch-frame-template-list')) {
    expect(section.querySelectorAll('button').length).toBeGreaterThan(0)
  }
})

test('Sketch frame preset copy uses frame and stack terminology in both locales', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  editor = new Editor(blank('Sketch preset copy'))
  await render(<FramePresetPanel editor={editor} onClose={() => {}} />)
  const createDialog = () => document.querySelector<HTMLElement>('.frame-preset-panel')!
  expect(createDialog().querySelector('strong')?.textContent).toBe('设备与尺寸画框')
  expect(createDialog().querySelector<HTMLInputElement>('[aria-label="搜索画框预设"]')).not.toBeNull()
  expect(createDialog().querySelector<HTMLInputElement>('[aria-label="自定义画框名称"]')).not.toBeNull()
  expect(createDialog().textContent).not.toContain('画板')
  expect(createDialog().textContent).not.toContain('自动布局')

  await act(async () => interfacePreference.set({ locale: 'en' }))
  expect(createDialog().querySelector('strong')?.textContent).toBe('Device and size frames')
  expect(createDialog().textContent).not.toContain('Auto layout')
  expect(createDialog().querySelector<HTMLInputElement>('[aria-label="Custom frame name"]')).not.toBeNull()

  const doc = blank('Sketch apply preset')
  const frame = node('frame', 0, 0, 390, 844)
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  editor.dispose()
  editor = new Editor(doc)
  editor.select([frame.id])
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  await render(<FramePresetPanel editor={editor} onClose={() => {}} intent="apply" />)
  expect(createDialog().querySelector('strong')?.textContent).toBe('选择模板')
  expect(createDialog().textContent).toContain('层叠')
  expect(createDialog().textContent).not.toContain('画板')
  expect(createDialog().textContent).not.toContain('自动布局')
  expect(createDialog().querySelector('form')).toBeNull()
})

test('Sketch Settings gates Figma-only accessibility copy and keeps one Appearance control', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  editor = new Editor(blank('Sketch settings'))
  await render(<SettingsDialog editor={editor} initialSection="accessibility" onClose={() => {}} />)
  const panel = () => document.querySelector<HTMLElement>('[data-testid="accessibility-settings-panel"]')!
  expect(panel().textContent).not.toContain('Figma')
  expect(panel().querySelector('[data-testid="a11y-ignore-text-shortcuts"]')).toBeNull()
  expect(panel().querySelector('[data-testid="a11y-enhanced-contrast"]')).not.toBeNull()
  expect(panel().textContent).toContain('为界面启用增强对比度')
  expect(document.body.querySelectorAll('[data-testid="settings-general-appearance"]')).toHaveLength(1)
  expect(document.body.querySelector('[data-testid="sketchAppearance"]')).toBeNull()
  expect(document.body.querySelectorAll('.interface-settings [data-testid="sketchCanvas"]')).toHaveLength(1)

  await act(async () => interfacePreference.set({ locale: 'en' }))
  expect(panel().textContent).not.toContain('Figma')
  expect(panel().textContent).toContain('Enhanced contrast')
  expect(panel().querySelector('[data-testid="a11y-ignore-text-shortcuts"]')).toBeNull()
  const canvasTab = [...document.querySelectorAll<HTMLButtonElement>('.settings-dialog [role="tab"]')]
    .find(tab => tab.textContent === 'Canvas aids')!
  await act(async () => canvasTab.click())
  expect(document.body.querySelector('[data-testid="sketchAppearance"]')).toBeNull()
  expect(document.body.querySelectorAll('[data-testid="settings-general-appearance"]')).toHaveLength(1)
  expect(document.querySelector('.interface-settings')?.textContent).not.toContain('Appearance')
})

test('Sketch top-level frames hide Fix position when scrolling while child layers keep it', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Sketch fixed constraint')
  const frame = node('frame', 0, 0, 320, 640)
  const child = node('rectangle', 20, 20, 80, 40)
  frame.children = [child.id]
  doc.nodes[frame.id] = frame
  doc.nodes[child.id] = child
  doc.pages[0].children = [frame.id]
  editor = new Editor(doc)
  const renderPanel = () => render(<SketchInteractionPanel editor={editor!} doc={editor!.state.doc}
    selection={editor!.state.selection} armed={false} floating />)
  await act(async () => editor!.select([frame.id]))
  await renderPanel()
  expect(host.querySelector('input[aria-label="Fix position when scrolling"]')).toBeNull()

  await act(async () => editor!.select([child.id]))
  await renderPanel()
  const fixed = host.querySelector<HTMLInputElement>('input[aria-label="Fix position when scrolling"]')!
  expect(fixed).not.toBeNull()
  await act(async () => fixed.click())
  expect(editor.state.doc.nodes[child.id].fixedToViewport).toBe(true)
  expect(editor.state.doc.nodes[frame.id].fixedToViewport).toBeUndefined()
})

test('Sketch switching a navigate target to overlay marks the target and exposes overlay alignment options', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Sketch overlay alignment')
  doc.schemaVersion = 38
  const home = node('frame', 0, 0, 320, 480)
  const source = node('rectangle', 20, 20, 80, 40)
  const target = node('frame', 360, 0, 320, 480)
  home.children = [source.id]
  doc.nodes[home.id] = home
  doc.nodes[source.id] = source
  doc.nodes[target.id] = target
  doc.pages[0].children = [home.id, target.id]
  doc.prototype = { interactions: { [source.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: target.id, transitionStyle: 'none' }] }] } }
  editor = new Editor(doc)
  editor.select([source.id])
  const renderPopup = () => render(<SketchPrototypePopup editor={editor!} armed={false} english close={() => {}} />)
  await renderPopup()

  const openAs = host.querySelector<HTMLSelectElement>('select[aria-label="Open as"]')!
  expect(openAs).not.toBeNull()
  await setSelect(openAs, 'overlay')
  await renderPopup()
  expect(editor.state.doc.prototype?.interactions[source.id][0].actions[0]).toMatchObject({ kind: 'overlay', target: target.id })
  expect(sketchOverlay(editor.state.doc, editor.state.doc.nodes[target.id])).toBeDefined()
  expect([...host.querySelectorAll('h3')].some(item => item.textContent === 'Target Overlay')).toBe(true)
  const optionsButton = host.querySelector<HTMLButtonElement>('[data-testid="overlay-link-options"]')
  expect(optionsButton).not.toBeNull()
  await act(async () => optionsButton?.click())
  expect(host.querySelector('.sketch-overlay-options')).not.toBeNull()
  expect(host.querySelector('[role="radiogroup"][aria-label="Align to"]')).not.toBeNull()
  expect(host.querySelector('.sketch-overlay-origin')).not.toBeNull()

  await act(async () => editor!.undo())
  expect(editor.state.doc.prototype?.interactions[source.id][0].actions[0]).toMatchObject({ kind: 'navigate', target: target.id })
  expect(sketchOverlay(editor.state.doc, editor.state.doc.nodes[target.id])).toBeUndefined()
})

test('Sketch frame inspector exposes Adjust content on resize and keeps child geometry when disabled', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Sketch adjust content')
  doc.schemaVersion = 31
  const frame = node('frame', 0, 0, 200, 100)
  const child = node('rectangle', 20, 30, 40, 50)
  child.constraints = { horizontal: 'scale', vertical: 'scale', referenceWidth: 200, referenceHeight: 100 }
  frame.children = [child.id]
  doc.nodes[frame.id] = frame
  doc.nodes[child.id] = child
  doc.pages[0].children = [frame.id]
  editor = new Editor(doc)
  editor.select([frame.id])
  await render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>)
  const checkbox = () => host.querySelector<HTMLInputElement>('input[aria-label="Adjust content on resize"]')!
  expect(checkbox()).not.toBeNull()
  expect(checkbox().checked).toBe(true)
  expect(sketchFrameAdjustsContent(editor.state.doc, editor.state.doc.nodes[frame.id])).toBe(true)
  await act(async () => checkbox().click())
  expect(checkbox().checked).toBe(false)
  expect(sketchFrameAdjustsContent(editor.state.doc, editor.state.doc.nodes[frame.id])).toBe(false)
  expect(JSON.parse(readSketchNodeBinding(editor.state.doc, editor.state.doc.nodes[frame.id], 'sketchLayerFlags') ?? '{}').resizesContent).toBe(false)

  const before = editor.state.doc
  const width = host.querySelector<HTMLInputElement>('input[aria-label="W"]')!
  await act(async () => {
    width.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(width, '300')
    width.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => width.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
  expect(editor.state.doc.nodes[frame.id].width).toBe(300)
  expect(editor.state.doc.nodes[child.id]).toMatchObject({
    width: 40, height: 50, transform: before.nodes[child.id].transform,
  })
  expect(editor.state.doc.nodes[child.id].constraints).toEqual({ horizontal: 'scale', vertical: 'scale', referenceWidth: 300, referenceHeight: 100 })
  await act(async () => editor!.undo())
  expect(editor.state.doc.nodes[frame.id].width).toBe(200)
  expect(editor.state.doc.nodes[child.id].width).toBe(40)
})

test('Sketch spring easing exposes mass, stiffness and damping controls with undo', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Sketch spring easing')
  doc.schemaVersion = 38
  const home = node('frame', 0, 0, 320, 480)
  const button = node('rectangle', 20, 20, 80, 40)
  const target = node('frame', 360, 0, 320, 480)
  home.children = [button.id]
  doc.nodes[home.id] = home
  doc.nodes[button.id] = button
  doc.nodes[target.id] = target
  doc.pages[0].children = [home.id, target.id]
  doc.prototype = { interactions: { [button.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: target.id, transitionStyle: 'dissolve' }] }] } }
  editor = new Editor(doc)
  editor.select([button.id])
  const renderPanel = () => render(<SketchInteractionPanel editor={editor!} doc={editor!.state.doc}
    selection={editor!.state.selection} armed={false} floating />)
  await renderPanel()
  await chooseOption('Easing', 'spring')
  await renderPanel()
  expect(editor.state.doc.prototype?.interactions[button.id][0].actions[0]).toMatchObject({
    easingCurve: 'spring', springPreset: 'custom', springParams: { mass: 1, stiffness: 170, damping: 18 },
  })
  expect(host.querySelector('[data-testid="sketch-spring-editor"]')).not.toBeNull()
  const mass = host.querySelector<HTMLInputElement>('input[aria-label="Mass"]')!
  expect(host.querySelector('input[aria-label="Stiffness"]')).not.toBeNull()
  expect(host.querySelector('input[aria-label="Damping"]')).not.toBeNull()
  await act(async () => {
    mass.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(mass, '2.5')
    mass.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => mass.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
  expect(editor.state.doc.prototype?.interactions[button.id][0].actions[0].springParams).toEqual({ mass: 2.5, stiffness: 170, damping: 18 })
  await act(async () => editor!.undo())
  expect(editor.state.doc.prototype?.interactions[button.id][0].actions[0]).toMatchObject({ easingCurve: 'spring', springParams: { mass: 1, stiffness: 170, damping: 18 } })
})
