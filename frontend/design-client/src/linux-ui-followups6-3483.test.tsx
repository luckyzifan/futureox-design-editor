// @vitest-environment jsdom
// Regression contract for #3483: the Linux Sketch inspector export format,
// export presets, layer blend mode and layout-grid direction/alignment
// dropdowns use the in-app MenuSelect listbox instead of an OS-drawn native
// <select>. jsdom has no layout engine; these assertions pin rendered DOM
// structure and document edits only and do not replace a Linux Electron GUI run.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import postcss from 'postcss'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { defaultColorSettings } from './color'
import { exportPresetsPreference } from './export-presets'
import { setSketchExportSize } from './export-metadata'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { SKETCH_LAYER_EXPORT_FORMATS } from './layer-export-choices'
import { blank, defaultLayoutGrid, node, uid } from './model'
import { PAINT_BLENDS } from './PaintEditor'
import { PendingEditContext } from './pending-edit-context'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const source = (file: string) => readFileSync(new FileURL(file, import.meta.url), 'utf8')
const sheet = (file: string) => postcss.parse(source(file))
const normalize = (selector: string) => selector.replace(/\s+/g, ' ').trim()
function declarations(root: postcss.Root, selector: string) {
  const matches: postcss.Rule[] = []
  root.walkRules(rule => {
    if (normalize(rule.selector) === selector) matches.push(rule)
  })
  expect(matches.length, selector).toBeGreaterThan(0)
  return Object.fromEntries(matches.flatMap(match => match.nodes
    .filter((item): item is postcss.Declaration => item.type === 'decl')
    .map(item => [item.prop, item.value])))
}

let root: Root | undefined
let editor: Editor | undefined
let host: HTMLDivElement | undefined

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  interfacePreference.reset()
  exportPresetsPreference.reset()
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

function mount() {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  return host
}

async function renderInspector() {
  await act(async () => {
    root!.render(<PendingEditContext.Provider value={editor!}><Inspector editor={editor!} /></PendingEditContext.Provider>)
  })
}

function sketchArtboard() {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  const doc = blank('3483 sketch inspector')
  const frame = node('frame', 0, 0, 1440, 900)
  frame.name = '01_Dashboard'
  frame.blend = 'pass-through'
  frame.layoutGrids = [{ ...defaultLayoutGrid(), axis: 'column', alignment: 'start', sectionSize: 32, count: 12 }]
  frame.exportSettings = [{ id: uid(), format: 'png', scale: 1, suffix: '' }]
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  editor = new Editor(doc)
  editor.select([frame.id])
  return frame
}

test('#3483 Sketch inspector export format, presets, blend mode and grid options use the app listbox', async () => {
  const frame = sketchArtboard()
  const element = mount()
  await renderInspector()

  const trigger = (label: string) => element.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
  const openMenu = (label: string) => {
    const button = trigger(label)
    expect(button, label).not.toBeNull()
    expect(button.classList.contains('menu-select-trigger'), label).toBe(true)
    expect(button.getAttribute('aria-haspopup'), label).toBe('listbox')
    act(() => { button.click() })
    const menu = element.querySelector<HTMLElement>(`[role="listbox"][aria-label="${label}"]`)
    expect(menu, label).not.toBeNull()
    return [...menu!.querySelectorAll<HTMLButtonElement>('[role="option"]')]
  }
  const pick = async (options: HTMLButtonElement[], value: string) => {
    const option = options.find(item => item.dataset.value === value)
    expect(option, value).toBeDefined()
    await act(async () => { option!.click() })
    await renderInspector()
  }
  const gridOf = () => {
    const current = editor!.state.doc.nodes[frame.id]
    return current.layoutGrids?.[0] ?? current.layoutGrid!
  }

  // None of the five reported dropdowns is a native <select> in the Sketch inspector.
  for (const label of ['导出格式 1', '导出预设', '混合模式', '网格方向', '网格对齐']) {
    expect(element.querySelector(`select[aria-label="${label}"]`), label).toBeNull()
  }
  expect(trigger('导出格式 1').textContent).toContain('PNG')
  // #8130: Sketch Export presets trigger is the compact ≡ icon menu button.
  expect(trigger('导出预设').classList.contains('sketch-export-presets-icon-trigger')).toBe(true)
  expect(trigger('混合模式').textContent).toContain('穿透')
  expect(trigger('网格方向').textContent).toContain('列')
  expect(trigger('网格对齐').textContent).toContain('起点')

  // Export format keeps the Sketch list order, labels and enabled buttons.
  const formats = openMenu('导出格式 1')
  expect(formats.every(option => option.tagName === 'BUTTON')).toBe(true)
  expect(formats.map(option => [option.dataset.value, option.textContent])).toEqual([
    ['png', 'PNG'], ['svg', 'SVG'], ['jpeg', 'JPEG'], ['jpg', 'JPG（Sketch）'], ['webp', 'WebP'],
    ['pdf', 'PDF'], ['pdf-vector', 'PDF（矢量）'], ['tiff', 'TIFF'], ['heic', 'HEIC'], ['eps', 'EPS'],
  ])
  expect(formats.map(option => option.dataset.value)).toEqual(SKETCH_LAYER_EXPORT_FORMATS.filter(format => format !== 'avif'))
  await pick(formats, 'svg')
  expect(editor!.state.doc.nodes[frame.id].exportSettings?.[0]).toMatchObject({ format: 'svg' })
  expect(trigger('导出格式 1').textContent).toContain('SVG')

  // #8130: Sketch export presets menu houses presets + Manage presets + Create Slice in one ≡ menu.
  const presets = openMenu('导出预设')
  expect(presets.map(option => [option.dataset.value, option.textContent])).toEqual([
    ['ios', 'iOS (@1x/@2x/@3x)'],
    ['android', 'Android (mdpi–xxxhdpi)'],
    ['web', 'Web (1x/2x WebP+PNG)'],
    ['__manage_presets__', '管理预设…'],
    ['__create_slice__', '创建切片'],
  ])
  await pick(presets, 'android')
  expect(editor!.state.doc.nodes[frame.id].exportSettings!.map(item => item.scale)).toEqual([1, 1.5, 2, 3, 4])
  expect(trigger('导出预设').classList.contains('sketch-export-presets-icon-trigger')).toBe(true)

  // Layer blend mode lists pass-through plus every paint blend, including both additive modes.
  const blends = openMenu('混合模式')
  expect(blends.map(option => option.dataset.value)).toEqual(['pass-through', ...PAINT_BLENDS])
  expect(blends.slice(0, 3).map(option => option.textContent)).toEqual(['穿透', '正常', '正片叠底'])
  expect(blends.find(item => item.dataset.value === 'linear-dodge')?.textContent).toBe('线性减淡')
  expect(blends.find(item => item.dataset.value === 'plus-lighter')?.textContent).toBe('线性减淡（添加）')
  expect(blends.every(option => option.textContent && !/^[a-z-]+$/.test(option.textContent))).toBe(true)
  await pick(blends, 'multiply')
  expect(editor!.state.doc.nodes[frame.id].blend).toBe('multiply')
  expect(trigger('混合模式').textContent).toContain('正片叠底')

  // Layout grid direction keeps Columns/Rows/Grid and initializes square grid values.
  const axes = openMenu('网格方向')
  expect(axes.map(option => [option.dataset.value, option.textContent])).toEqual([
    ['column', '列'], ['row', '行'], ['uniform', '方块'],
  ])
  await pick(axes, 'uniform')
  expect(gridOf()).toMatchObject({ axis: 'uniform', alignment: 'start', sectionSize: 32 })

  // Uniform grids disable Stretch; choosing Center updates alignment, and switching
  // back to Rows re-enables Stretch.
  const uniformAlign = openMenu('网格对齐')
  expect(uniformAlign.map(option => [option.dataset.value, option.textContent, option.disabled])).toEqual([
    ['start', '起点', false], ['center', '居中', false], ['end', '终点', false], ['stretch', '拉伸', true],
  ])
  await pick(uniformAlign, 'center')
  expect(gridOf()).toMatchObject({ axis: 'uniform', alignment: 'center', sectionSize: 32 })
  await pick(openMenu('网格方向'), 'row')
  expect(gridOf().axis).toBe('row')
  const rowAlign = openMenu('网格对齐')
  expect(rowAlign.find(option => option.dataset.value === 'stretch')!.disabled).toBe(false)
  await pick(rowAlign, 'stretch')
  expect(gridOf()).toMatchObject({ axis: 'row', alignment: 'stretch' })
  expect(gridOf().sectionSize).toBeUndefined()
  expect(trigger('网格对齐').textContent).toContain('拉伸')
})

test('#3481 Sketch inspector export scale preset is an in-app MenuSelect listbox with presets and custom', async () => {
  const frame = sketchArtboard()
  const element = mount()
  await renderInspector()

  const scaleTrigger = () => {
    const button = element.querySelector<HTMLButtonElement>('button[aria-label="导出倍率预设 1"]')
    expect(button, '导出倍率预设 1').not.toBeNull()
    expect(element.querySelector('select[aria-label="导出倍率预设 1"]')).toBeNull()
    expect(button!.classList.contains('menu-select-trigger')).toBe(true)
    expect(button!.getAttribute('aria-haspopup')).toBe('listbox')
    return button!
  }
  expect(scaleTrigger().textContent).toContain('1x')

  await act(async () => { scaleTrigger().click() })
  const menu = element.querySelector<HTMLElement>('[role="listbox"][aria-label="导出倍率预设 1"]')!
  expect(menu).not.toBeNull()
  expect(menu.classList.contains('menu-select-menu')).toBe(true)
  const options = [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
  expect(options.map(option => [option.dataset.value, option.textContent])).toEqual([
    ['0.5x', '0.5x'], ['0.75x', '0.75x'], ['1x', '1x'], ['1.5x', '1.5x'], ['2x', '2x'],
    ['3x', '3x'], ['4x', '4x'], ['512w', '512w'], ['512h', '512h'],
  ])
  expect(options.find(option => option.dataset.value === '1x')?.getAttribute('aria-selected')).toBe('true')

  await act(async () => { options.find(option => option.dataset.value === '2x')!.click() })
  await renderInspector()
  expect(editor!.state.doc.nodes[frame.id].exportSettings?.[0]).toMatchObject({ scale: 2, suffix: '@2x' })
  expect(scaleTrigger().dataset.value).toBe('2x')

  // A non-preset custom size keeps the custom entry selected at the top.
  await act(async () => {
    editor!.change('自定义导出倍率', draft => {
      setSketchExportSize(draft, draft.nodes[frame.id], 0, { unit: 'x', value: 0.33 })
    })
  })
  await renderInspector()
  expect(scaleTrigger().dataset.value).toBe('')
  expect(scaleTrigger().textContent).toContain('自定义')
  await act(async () => { scaleTrigger().click() })
  const customMenu = element.querySelector<HTMLElement>('[role="listbox"][aria-label="导出倍率预设 1"]')!
  const customOptions = [...customMenu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
  expect(customOptions[0].dataset.value).toBe('')
  expect(customOptions[0].textContent).toBe('自定义')
  expect(customOptions[0].getAttribute('aria-selected')).toBe('true')
})

test('#3483 Sketch export format disables vector PDF for HDR but not Classic/Perceptual/Vibrant ramps', async () => {
  const element = mount()
  const pdfVectorDisabled = async (prepare: (doc: ReturnType<typeof blank>, shape: ReturnType<typeof node>) => void) => {
    editor?.dispose()
    const doc = blank('3483 vector pdf')
    const shape = node('rectangle')
    doc.schemaVersion = 38
    doc.nodes[shape.id] = shape
    doc.pages[0].children.push(shape.id)
    shape.exportSettings = [{ id: uid(), format: 'pdf-vector', scale: 1, suffix: '' }]
    shape.fills[0] = {
      ...shape.fills[0], kind: 'linear', colorInterpolation: 'rgb',
      stops: [{ offset: 0, color: 'color(srgb 1 0 0 / 0)' }, { offset: 1, color: '#0000ff' }],
    }
    prepare(doc, shape)
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
    editor = new Editor(doc)
    editor.select([shape.id])
    if (root) await act(async () => root!.unmount())
    root = createRoot(element)
    await renderInspector()
    const trigger = () => element.querySelector<HTMLButtonElement>('button[aria-label="导出格式 1"]')!
    act(() => { trigger().click() })
    const option = element.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="导出格式 1"] [role="option"][data-value="pdf-vector"]')!
    expect(option.textContent).toBe('PDF（矢量）')
    const disabled = option.disabled
    act(() => { trigger().click() })
    await renderInspector()
    return disabled
  }
  for (const colorInterpolation of ['rgb', 'oklab', 'oklch'] as const) {
    expect(await pdfVectorDisabled((_doc, shape) => {
      shape.fills[0] = { ...shape.fills[0], colorInterpolation }
    }), colorInterpolation).toBe(false)
  }
  expect(await pdfVectorDisabled((doc, shape) => {
    doc.rasterProfile = 'figma'
    doc.colorManagement = { ...defaultColorSettings(), documentSpace: 'display-p3', compositingSpace: 'display-p3' }
    shape.fills[0] = { ...shape.fills[0], stops: [{ offset: 0, color: 'color(display-p3 1.4 0 0 / 0)' }, { offset: 1, color: '#0000ff' }] }
  })).toBe(true)
  expect(element.textContent).toContain('HDR')
})

test('#3483 Sketch export listbox triggers keep the Sketch field shape and header fit rules', () => {
  const styles = sheet('./styles.css')
  expect(declarations(styles, '.node-export-title-actions .menu-select-trigger'))
    .toMatchObject({ flex: '1 1 0', 'min-width': '0', 'max-width': '100%' })
  expect(declarations(styles, '.node-export-setting > .menu-select-trigger'))
    .toMatchObject({ flex: '0 1 auto', 'min-width': '0', 'max-width': '100%' })
  const sketch = sheet('./sketch-workspace.css')
  expect(declarations(sketch, '.editor-shell[data-ui-mode="sketch"] .node-export-title-actions .menu-select-trigger'))
    .toMatchObject({ flex: '0 1 auto', width: 'auto' })
  expect(declarations(sketch, '.editor-shell[data-ui-mode="sketch"] .node-export-title-actions .menu-select-trigger, .editor-shell[data-ui-mode="sketch"] .node-export-setting > .menu-select-trigger'))
    .toMatchObject({ height: 'var(--sketch-row, 25px)', 'border-radius': '8px', background: 'var(--workspace-field)' })
  expect(declarations(sketch, '.sketch-style-mix .labeled-select select, .sketch-style-mix .labeled-select .menu-select-trigger'))
    .toMatchObject({ width: '100%', 'font-size': '11px' })
})
