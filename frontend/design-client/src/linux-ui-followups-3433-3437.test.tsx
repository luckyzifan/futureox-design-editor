// @vitest-environment jsdom
// Focused regression contracts for Linux UI follow-ups (#3433 #3434 #3435 #3436
// #3437). These are jsdom DOM/CSS contracts only: jsdom has no layout engine
// and no Linux Electron window was run.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import postcss from 'postcss'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { AgentSettings } from './design-ai/AgentSettings'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { blank, node } from './model'
import { interfacePreference } from './interface-preference'
import { layerModeLabel } from './professional-dialog-messages'
import { SettingsDialog } from './SettingsDialog'
import { listSketchDatasets } from './sketch-data'
import { SketchDataDialog } from './SketchDataDialog'
import { sketchLayerPreference } from './sketch-layer-preference'
import { VariablesPanel } from './VariablesPanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
const editors: Editor[] = []
const originalPlatform = Object.getOwnPropertyDescriptor(navigator, 'platform')

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  sketchLayerPreference.reset()
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux x86_64' })
  if (typeof Element.prototype.scrollTo !== 'function') Element.prototype.scrollTo = () => {}
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as typeof ResizeObserver
  }
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  host?.remove()
  host = undefined
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
  sketchLayerPreference.reset()
  localStorage.clear()
  if (originalPlatform) Object.defineProperty(navigator, 'platform', originalPlatform)
  else Reflect.deleteProperty(navigator, 'platform')
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function makeEditor(doc = blank('Linux follow-ups')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

async function flush() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

async function render(element: ReactNode) {
  await act(async () => { root!.render(element) })
  await flush()
}

async function remount(element: ReactNode) {
  if (root) await act(async () => root!.unmount())
  root = createRoot(host!)
  await render(element)
}

function parseCss(file: string) {
  return postcss.parse(readFileSync(new FileURL(file, import.meta.url), 'utf8'))
}

/** Top-level declarations matching `selector`, later rules cascading like the browser. */
function declarations(sheet: postcss.Root, selector: string) {
  const merged: Record<string, string> = {}
  let matches = 0
  sheet.walkRules(rule => {
    if (!rule.selectors?.some(item => item.replace(/\s+/g, ' ').trim() === selector)) return
    matches += 1
    for (const item of rule.nodes) if (item.type === 'decl') merged[item.prop] = item.value
  })
  expect(matches, selector).toBeGreaterThan(0)
  return merged
}

test('#3433 local variables binding selects use the in-app listbox inside the dialog in both layouts', async () => {
  for (const layout of ['figma', 'sketch'] as const) {
    interfacePreference.set({ locale: 'zh-CN', uiMode: layout })
    const doc = blank(`Variables ${layout}`)
    doc.schemaVersion = 6
    const layer = node('rectangle', 0, 0, 20, 20)
    layer.name = 'Header'
    doc.nodes[layer.id] = layer
    doc.pages[0].children = [layer.id]
    const system = doc.designSystem = emptySystem()
    system.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    system.activeModes.theme = 'Light'
    system.variables.width = { name: 'Width', kind: 'number', collection: 'theme', values: { Light: 20, Dark: 40 } }
    const editor = makeEditor(doc)
    editor.select([layer.id])
    await remount(<div role="dialog" aria-label="local variables"><VariablesPanel editor={editor} onReturnToCanvas={layout === 'figma' ? () => {} : undefined} /></div>)
    const dialog = host!.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog.querySelector('.variables-bindings select')).toBeNull()
    const propertyTrigger = dialog.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="绑定属性"]')!
    const bindingTrigger = () => dialog.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="绑定变量"]')!
    const modeTrigger = dialog.querySelector<HTMLButtonElement>(`button[role="combobox"][aria-label="${layerModeLabel('Theme', 'zh-CN')}"]`)!
    expect(propertyTrigger.textContent).toContain('填充颜色')
    expect(bindingTrigger().textContent).toContain('未绑定')
    expect(modeTrigger.textContent).toContain('继承')

    await act(async () => { propertyTrigger.click() })
    const propertyMenu = dialog.querySelector<HTMLElement>('[role="listbox"]')!
    expect(propertyMenu).not.toBeNull()
    expect(propertyMenu.className).toContain('app-select-menu')
    expect(dialog.contains(propertyMenu)).toBe(true)
    expect([...propertyMenu.querySelectorAll('[role="option"]')].map(option => option.textContent)).toContain('填充颜色')
    const widthProperty = [...propertyMenu.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(option => option.dataset.value === 'width')!
    await act(async () => { widthProperty.click() })
    expect(propertyTrigger.textContent).toContain('宽度')

    await act(async () => { bindingTrigger().click() })
    const bindingMenu = dialog.querySelector<HTMLElement>('[role="listbox"]')!
    expect(bindingMenu.className).toContain('app-select-menu')
    expect(dialog.contains(bindingMenu)).toBe(true)
    expect(bindingMenu.querySelector('[role="option"][aria-selected="true"]')?.textContent).toContain('未绑定')
    const widthBinding = [...bindingMenu.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(option => option.dataset.value === 'width')!
    await act(async () => { widthBinding.click() })
    expect(editor.state.doc.nodes[layer.id].bindings?.width).toBe('width')
    expect(bindingTrigger().textContent).toContain('Theme / Width')

    await act(async () => { modeTrigger.click() })
    const modeMenu = dialog.querySelector<HTMLElement>('[role="listbox"]')!
    expect(dialog.contains(modeMenu)).toBe(true)
    expect([...modeMenu.querySelectorAll('[role="option"]')].map(option => option.textContent))
      .toEqual(['继承上级或组件默认模式', 'Light', 'Dark'])
    await act(async () => { modeMenu.querySelector<HTMLButtonElement>('[data-value="mode:Dark"]')!.click() })
    expect(modeTrigger.textContent).toContain('Dark')
  }
})

test('#3434 Sketch data dialog dataset, order and JSON field selects use the in-app listbox inside the dialog', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  const editor = makeEditor(blank('Sketch data'))
  const datasets = listSketchDatasets(editor.state.doc, 'zh-CN')
  await render(<SketchDataDialog editor={editor} onClose={() => {}} />)
  await flush()
  const dialog = document.body.querySelector<HTMLElement>('[data-testid="sketch-data-dialog"]')!
  expect(dialog).not.toBeNull()
  expect(dialog.querySelectorAll('select')).toHaveLength(0)
  const datasetTrigger = dialog.querySelector<HTMLButtonElement>('[data-testid="sketch-data-dataset"]')!
  const orderTrigger = dialog.querySelector<HTMLButtonElement>('[data-testid="sketch-data-order"]')!
  expect(datasetTrigger.getAttribute('role')).toBe('combobox')
  expect(datasetTrigger.textContent).toContain('姓名 (14)')
  await act(async () => { datasetTrigger.click() })
  const datasetMenu = dialog.querySelector<HTMLElement>('[data-testid="sketch-data-dataset-menu"]')!
  expect(datasetMenu.className).toContain('app-select-menu')
  expect(dialog.contains(datasetMenu)).toBe(true)
  expect([...datasetMenu.querySelectorAll('[role="option"]')].map(option => option.textContent))
    .toEqual(['姓名 (14)', '职位 (8)', '城市 (8)', '本地头像 (6)', '平铺图案 (6)', '团队成员卡片 (JSON) (6)'])
  const avatars = datasets.find(dataset => dataset.name === '本地头像')!
  await act(async () => {
    [...datasetMenu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
      .find(option => option.dataset.value === avatars.id)!.click()
  })
  expect(datasetTrigger.textContent).toContain('本地头像 (6)')

  await act(async () => { orderTrigger.click() })
  const orderMenu = dialog.querySelector<HTMLElement>('[data-testid="sketch-data-order-menu"]')!
  expect(orderMenu.className).toContain('app-select-menu')
  expect(dialog.contains(orderMenu)).toBe(true)
  expect([...orderMenu.querySelectorAll('[role="option"]')].map(option => option.textContent))
    .toEqual(['顺序填充', '随机填充（不重复洗牌）'])
  await act(async () => { orderMenu.querySelector<HTMLButtonElement>('[role="option"][data-value="random"]')!.click() })
  expect(orderTrigger.textContent).toContain('随机填充（不重复洗牌）')
})

test('#3435 Sketch settings layers selects use the in-app listbox inside the settings dialog', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  const editor = makeEditor(blank('Sketch settings'))
  await render(<SettingsDialog editor={editor} onClose={() => {}} initialSection="layers" />)
  await flush()
  const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!
  expect(dialog).not.toBeNull()
  const layers = dialog.querySelector<HTMLElement>('[role="tabpanel"][id$="-panel-layers"]')!
  expect(layers).not.toBeNull()
  expect(layers.querySelectorAll('select')).toHaveLength(0)
  const frameTrigger = layers.querySelector<HTMLButtonElement>('[data-testid="sketch-frame-order"]')!
  const distributionTrigger = layers.querySelector<HTMLButtonElement>('[data-testid="sketch-distribution-policy"]')!
  const flattenTrigger = layers.querySelector<HTMLButtonElement>('[data-testid="sketch-flatten-scale"]')!
  expect(frameTrigger.getAttribute('role')).toBe('combobox')
  expect(distributionTrigger.getAttribute('role')).toBe('combobox')
  expect(flattenTrigger.getAttribute('role')).toBe('combobox')
  expect(frameTrigger.textContent).toContain('从左往右')
  await act(async () => { frameTrigger.click() })
  const menu = dialog.querySelector<HTMLElement>('[data-testid="sketch-frame-order-menu"]')!
  expect(menu.className).toContain('app-select-menu')
  expect(dialog.contains(menu)).toBe(true)
  expect([...menu.querySelectorAll('[role="option"]')].map(option => option.textContent)).toEqual(['从左往右', '从右往左'])
  await act(async () => { menu.querySelector<HTMLButtonElement>('[data-value="rtl"]')!.click() })
  expect(interfacePreference.getSnapshot().sketchFrameOrder).toBe('rtl')
  expect(frameTrigger.textContent).toContain('从右往左')

  await act(async () => { flattenTrigger.click() })
  const flattenMenu = dialog.querySelector<HTMLElement>('[data-testid="sketch-flatten-scale-menu"]')!
  expect([...flattenMenu.querySelectorAll('[role="option"]')].map(option => option.textContent)).toEqual(['@1x', '@2x', '@3x'])
  await act(async () => { flattenMenu.querySelector<HTMLButtonElement>('[data-option-index="2"]')!.click() })
  expect(sketchLayerPreference.getSnapshot().flattenBitmapScale).toBe(3)
})

test('#3436 routing/privacy description wraps at CJK clause boundaries without splitting 还原', async () => {
  const agentCss = parseCss('./design-ai/design-agent.css')
  expect(declarations(agentCss, '.nomi-sec-desc')).toMatchObject({ 'word-break': 'keep-all' })
  expect(declarations(agentCss, '.nomi-sec-desc.nomi-sec-desc-terms')).toMatchObject({ 'overflow-wrap': 'break-word' })

  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  const editor = makeEditor(blank('Routing privacy'))
  await render(<AgentSettings editor={editor} initialSection="routing" />)
  await flush()
  const description = [...document.querySelectorAll<HTMLParagraphElement>('p.nomi-sec-desc-terms')]
    .find(element => element.textContent?.includes('回程还原'))
  expect(description).toBeTruthy()
  expect(description!.className).toContain('nomi-sec-desc')
  expect(description!.textContent).toBe('跨供应商自动故障转移、流式上下文自动压缩，以及本地优先的外发敏感信息脱敏与回程还原。')
  expect(description!.querySelectorAll('br, wbr').length).toBe(0)
})

test('#3437 image generation operation and model selects use the in-app listbox with no native selects', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  const editor = makeEditor(blank('Image generation'))
  await render(<AgentSettings editor={editor} initialSection="images" />)
  await flush()
  const panel = document.querySelector<HTMLElement>('.design-ai-image-panel')!
  expect(panel).not.toBeNull()
  expect(panel.querySelectorAll('select')).toHaveLength(0)
  const modeTrigger = panel.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="操作"]')!
  const modelTrigger = () => panel.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="模型"]')!
  expect(modeTrigger).not.toBeNull()
  expect(modelTrigger().textContent).toContain('Seedream 5.0 Pro')

  await act(async () => { modeTrigger.click() })
  const modeMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="操作"]')!
  expect(modeMenu.className).toContain('app-select-menu')
  expect([...modeMenu.querySelectorAll('[role="option"]')].map(option => option.textContent)).toEqual([
    '生成设计', '拆分选中原图', '分离主体（Isolate object）', '修改选中原图', '按比例扩图（本机）', '位图转可编辑矢量（本机）', '一键抠图去背景（本机离线）', '擦除对象（Erase object）', '对象点选局部重绘（暂不支持）',
  ])
  await act(async () => { modeMenu.querySelector<HTMLButtonElement>('[data-value="object-edit"]')!.click() })
  expect(document.querySelector('[data-unsupported-feature="ai_object_select_inpaint"]')).not.toBeNull()

  await act(async () => { modeTrigger.click() })
  const reopenMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="操作"]')!
  await act(async () => { reopenMenu.querySelector<HTMLButtonElement>('[data-value="generate"]')!.click() })
  expect(document.querySelector('[data-unsupported-feature="ai_object_select_inpaint"]')).toBeNull()

  await act(async () => { modelTrigger().click() })
  const modelMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="模型"]')!
  expect(modelMenu.className).toContain('app-select-menu')
  expect([...modelMenu.querySelectorAll('[role="option"]')].map(option => option.textContent))
    .toEqual(['Seedream 5.0 Pro', 'Seedream 5.0 Flash'])
  await act(async () => { modelMenu.querySelector<HTMLButtonElement>('[data-value="flash"]')!.click() })
  expect(modelTrigger().textContent).toContain('Seedream 5.0 Flash')
})
