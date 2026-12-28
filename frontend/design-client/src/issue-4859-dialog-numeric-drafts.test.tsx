import { installDom } from './test-dom'
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node, paint } from './model'
import { PrintDialog } from './PrintDialog'
import { loadPageSetup } from './print-setup'
import { ExportLivePreview } from './ExportLivePreview'
import { ExportPanel, exportRequestKey } from './ExportPanel'
import { AllAssetsExport } from './AllAssetsExport'
import { SketchGridSettingsDialog } from './SketchGridSettingsDialog'
import { requestSketchGridDialog, sketchGridFor, sketchGridMap } from './sketch-canvas-grids'
import { SettingsDialog } from './SettingsDialog'
import { CanvasPrototypeInteractionPopover } from './CanvasPrototypeInteractionPopover'
import { TiffPagePickerDialog } from './TiffPagePickerDialog'
import { exportPresetsPreference } from './export-presets'
import { interfacePreference } from './interface-preference'
import * as exportApi from './export'

const tiffExtract = vi.hoisted(() => ({ extractTiffPages: vi.fn() }))
vi.mock('./image-import', async importOriginal => {
  const actual = await importOriginal<typeof import('./image-import')>()
  return { ...actual, extractTiffPages: tiffExtract.extractTiffPages }
})

let dom: ReturnType<typeof installDom>
let root: Root
let host: HTMLDivElement
let editors: Editor[] = []

function makeEditor(doc = blank('Test')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function setInput(input: HTMLInputElement, value: string) {
  return act(async () => {
    input.focus()
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
    input.dispatchEvent(new window.Event('change', { bubbles: true }))
    input.dispatchEvent(new window.KeyboardEvent('keyup', { key: 'Unidentified', bubbles: true }))
  })
}

function pressKey(target: EventTarget, key: string, init: KeyboardEventInit = {}) {
  return act(async () => {
    target.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }))
  })
}

function blurInput(input: HTMLInputElement) {
  return act(async () => { input.blur() })
}

async function chooseAppSelect(label: string, value: string) {
  const trigger = document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  expect(trigger, `${label} trigger`).not.toBeNull()
  await act(async () => { trigger?.click() })
  const option = document.querySelector<HTMLButtonElement>(`[role="listbox"][aria-label="${label}"] [role="option"][data-value="${value}"]`)
  expect(option, `${label}=${value} option`).not.toBeNull()
  await act(async () => { option?.click() })
}

beforeEach(() => {
  dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLSelectElement', 'HTMLTextAreaElement', 'Node', 'Element', 'Event', 'KeyboardEvent',
    'MouseEvent', 'FocusEvent', 'localStorage', 'FileReader', 'Document',
  ], '<!doctype html><html><body></body></html>', 'https://design.invalid/')
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  Object.defineProperty(dom.window.HTMLElement.prototype, 'attachEvent', { configurable: true, value: () => {} })
  Object.defineProperty(dom.window.HTMLElement.prototype, 'detachEvent', { configurable: true, value: () => {} })
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  exportPresetsPreference.reset()
  editors = []
  host = document.createElement('div')
  host.id = 'root'
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  for (const editor of editors) editor.dispose()
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  interfacePreference.reset()
  exportPresetsPreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  dom.window.close()
})

test('#4859 PrintDialog keeps temporary numeric drafts and validates on blur/Enter', async () => {
  const doc = blank('Print drafts')
  const frame = node('frame', 0, 0, 200, 150)
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  const editor = makeEditor(doc)
  const onClose = vi.fn()
  await act(async () => root.render(<PrintDialog editor={editor} initialMode="page-setup" onClose={onClose} />))

  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="print-paper-size"]')?.click() })
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="print-paper-size-menu"] [data-value="custom"]')?.click() })
  const width = document.querySelector<HTMLInputElement>('input[aria-label="自定义纸张宽度"]')!
  const height = document.querySelector<HTMLInputElement>('input[aria-label="自定义纸张高度"]')!
  expect(width.value).toBe('210')
  expect(height.value).toBe('297')

  await setInput(width, '')
  expect(width.value).toBe('')
  expect(height.value).toBe('297')
  await setInput(width, '75')
  expect(width.value).toBe('75')
  await blurInput(width)
  expect(width.value).toBe('75')
  expect(document.querySelector('.dialog-badge')?.textContent).toContain('75 × 297 mm')

  await setInput(height, '400')
  await pressKey(height, 'Enter')
  expect(height.value).toBe('400')
  expect(document.querySelector('.dialog-badge')?.textContent).toContain('75 × 400 mm')

  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="print-scale"]')?.click() })
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="print-scale-menu"] [data-value="custom"]')?.click() })
  const scale = document.querySelector<HTMLInputElement>('input[aria-label="自定义打印缩放比例"]')!
  await setInput(scale, '')
  expect(scale.value).toBe('')
  await setInput(scale, '150')
  expect(scale.value).toBe('150')
  await pressKey(scale, 'Enter')
  expect(scale.value).toBe('150')

  await act(async () => {
    [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === '保存设置')?.click()
  })
  const saved = loadPageSetup(dom.window.localStorage)
  expect(saved.customWidthMm).toBe(75)
  expect(saved.customHeightMm).toBe(400)
  expect(saved.scalePercent).toBe(150)
})

test('#4859 PrintDialog cancels executePrint when the editor session changes', async () => {
  const doc = blank('Print race')
  const frame = node('frame', 0, 0, 200, 150)
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  const editor = makeEditor(doc)
  const printDocument = vi.fn(async () => ({ status: 'ok' as const, displayName: 'race.pdf' }))
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: { version: 1, printDocument, setProgressBar: async () => ({ status: 'ok' }) },
  })
  let resolvePending: (() => void) | undefined
  let calls = 0
  const sheetFor = (plan: { id: string; title: string; pageName: string; width: number; height: number }) => ({
    id: plan.id,
    title: plan.title,
    pageName: plan.pageName,
    dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    width: plan.width,
    height: plan.height,
  })
  const renderSheet = vi.fn((plan: { id: string; title: string; pageName: string; width: number; height: number }) => {
    calls += 1
    if (calls === 1) return Promise.resolve(sheetFor(plan))
    return new Promise<ReturnType<typeof sheetFor>>(resolve => {
      resolvePending = () => resolve(sheetFor(plan))
    })
  })
  await act(async () => root.render(<PrintDialog editor={editor} initialMode="print" onClose={() => {}} renderSheet={renderSheet} />))
  await vi.waitFor(() => expect(document.querySelectorAll('[data-testid="print-sheet-card"] img')).toHaveLength(1))
  await act(async () => {
    [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === '存储为 PDF…')?.click()
  })
  await vi.waitFor(() => expect(resolvePending).toBeTruthy())
  await act(async () => { editor.load(blank('Other document')) })
  expect(editor.sessionGeneration).not.toBe(0)
  await act(async () => {
    resolvePending?.()
    await Promise.resolve()
    await Promise.resolve()
  })
  expect(printDocument).not.toHaveBeenCalled()
  await vi.waitFor(() => {
    expect(document.querySelector('[data-testid="print-dialog-status"]')?.textContent).toContain('文档已切换')
  })
})

test('#4859 ExportPanel quality drafts, app selects, and live preview request parameters', async () => {
  const doc = blank('Export drafts')
  const frame = node('frame', 0, 0, 200, 120)
  frame.name = 'Hero'
  const slice = node('slice', 10, 10, 80, 60)
  slice.name = 'Card'
  frame.children = [slice.id]
  doc.nodes = { [frame.id]: frame, [slice.id]: slice }
  doc.pages[0].children = [frame.id]
  const editor = makeEditor(doc)
  editor.select([frame.id])
  await act(async () => root.render(<ExportPanel editor={editor} onClose={() => {}} />))

  await chooseAppSelect('导出图像格式', 'jpeg')
  const jpeg = document.querySelector<HTMLInputElement>('input[aria-label="JPEG 质量"]')!
  expect(jpeg.value).toBe('100')
  await setInput(jpeg, '')
  expect(jpeg.value).toBe('')
  expect(document.querySelector<HTMLInputElement>('input[aria-label="JPEG 质量滑块"]')?.value).toBe('100')
  await setInput(jpeg, '80')
  expect(jpeg.value).toBe('80')
  await blurInput(jpeg)
  expect(jpeg.value).toBe('80')

  await chooseAppSelect('导出图像格式', 'webp')
  await act(async () => { document.querySelector<HTMLInputElement>('input[aria-label="WebP 无损编码"]')?.click() })
  const webp = document.querySelector<HTMLInputElement>('input[aria-label="WebP 质量"]')!
  expect(webp.value).toBe('90')
  await setInput(webp, '')
  expect(webp.value).toBe('')
  await setInput(webp, '70')
  expect(webp.value).toBe('70')
  await pressKey(webp, 'Enter')
  expect(webp.value).toBe('70')

  const panel = document.querySelector<HTMLElement>('[role="dialog"][aria-label="导出图像"]')!
  expect(panel.querySelectorAll('select')).toHaveLength(0)
  await act(async () => {
    ;[...document.querySelectorAll<HTMLInputElement>('input[name="export-target"]')][2]?.click()
  })
  await chooseAppSelect('选择画布切片', slice.id)
  expect(document.querySelector<HTMLInputElement>('input[aria-label="切片 x"]')?.value).toBe('10')
  expect(document.querySelector<HTMLInputElement>('input[aria-label="切片 width"]')?.value).toBe('80')
})

test('#4859 exportRequestKey invalidates every raster and slice option', () => {
  const base = {
    kind: 'slice' as const,
    selection: [] as string[],
    page: 'p1',
    documentId: 'doc1',
    version: 1,
    format: 'jpeg',
    scales: [1],
    padding: '0',
    region: { x: '0', y: '0', width: '10', height: '10' },
    gamut: 'srgb',
    jpegQuality: 100,
    jpegMatteColor: '#ffffff',
    webpLossless: true,
    webpQuality: 90,
    sliceGroupOnly: false,
    sliceUseBg: false,
    sliceBgColor: '#ffffff',
    selectedSliceId: '',
    figmaTarget: 'document',
  }
  const key = exportRequestKey(base)
  expect(exportRequestKey({ ...base, jpegMatteColor: '#102030' })).not.toBe(key)
  expect(exportRequestKey({ ...base, webpLossless: false })).not.toBe(key)
  expect(exportRequestKey({ ...base, webpQuality: 70 })).not.toBe(key)
  expect(exportRequestKey({ ...base, sliceGroupOnly: true })).not.toBe(key)
  expect(exportRequestKey({ ...base, sliceUseBg: true })).not.toBe(key)
  expect(exportRequestKey({ ...base, sliceBgColor: '#000000' })).not.toBe(key)
  expect(exportRequestKey({ ...base, selectedSliceId: 'slice-1' })).not.toBe(key)
})

test('#4859 ExportLivePreview refreshes when matte, WebP, or slice options change', async () => {
  const doc = blank('Preview params')
  const frame = node('frame', 0, 0, 120, 80)
  frame.fills = [paint('#336699')]
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  const hadWorker = Object.hasOwn(globalThis, 'Worker')
  const previousWorker = (globalThis as { Worker?: unknown }).Worker
  ;(globalThis as { Worker?: unknown }).Worker = class {}
  const exportImage = vi.spyOn(exportApi, 'exportImage').mockResolvedValue({
    name: 'preview.png',
    blob: new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }),
    width: 120,
    height: 80,
    scale: 1,
  })
  const target = { kind: 'page' as const, padding: 0 }
  try {
    const render = (props: Partial<Parameters<typeof ExportLivePreview>[0]>) => act(async () => {
      root.render(<ExportLivePreview doc={doc} pageId={doc.pages[0].id} target={target} scale={1} format="webp" quality={90} label={(_zh, en) => en} {...props} />)
    })
    await render({ webpLossless: true, webpQuality: 90, jpegMatteColor: '#ffffff', sliceGroupOnly: false })
    await vi.waitFor(() => expect(exportImage).toHaveBeenCalledTimes(1))
    exportImage.mockClear()
    await render({ webpLossless: true, webpQuality: 70, jpegMatteColor: '#ffffff', sliceGroupOnly: false })
    await vi.waitFor(() => expect(exportImage).toHaveBeenCalledTimes(1))
    expect(exportImage.mock.calls[0][7]).toBe(70)
    exportImage.mockClear()
    await render({ webpLossless: true, webpQuality: 70, jpegMatteColor: '#102030', sliceGroupOnly: false })
    await vi.waitFor(() => expect(exportImage).toHaveBeenCalledTimes(1))
    exportImage.mockClear()
    await render({ webpLossless: true, webpQuality: 70, jpegMatteColor: '#102030', sliceGroupOnly: true, sliceUseBg: true, sliceBgColor: '#000000', selectedSliceId: 's1' })
    await vi.waitFor(() => expect(exportImage).toHaveBeenCalledTimes(1))
  } finally {
    if (hadWorker) (globalThis as { Worker?: unknown }).Worker = previousWorker
    else delete (globalThis as { Worker?: unknown }).Worker
  }
})

test('#4859 custom region picking keeps the ExportPanel mounted and restores its opener on close', async () => {
  const doc = blank('Picker focus')
  const frame = node('frame', 0, 0, 200, 120)
  const slice = node('slice', 10, 10, 80, 60)
  slice.name = 'Card'
  frame.children = [slice.id]
  doc.nodes = { [frame.id]: frame, [slice.id]: slice }
  doc.pages[0].children = [frame.id]
  const editor = makeEditor(doc)
  editor.select([frame.id])
  const canvas = document.createElement('div')
  canvas.dataset.testid = 'canvas'
  document.body.append(canvas)
  const opener = document.createElement('button')
  opener.textContent = 'Open export'
  document.body.append(opener)
  opener.focus()
  expect(document.activeElement).toBe(opener)
  function Harness() {
    const [open, setOpen] = useState(true)
    return open ? <ExportPanel editor={editor} onClose={() => setOpen(false)} /> : <span data-testid="closed" />
  }
  await act(async () => root.render(<Harness />))
  const panel = document.querySelector<HTMLElement>('[role="dialog"][aria-label="导出图像"]')!
  expect(panel).not.toBeNull()
  await act(async () => {
    ;[...document.querySelectorAll<HTMLInputElement>('input[name="export-target"]')][2]?.click()
  })
  await act(async () => {
    [...panel.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('在画布上框选'))?.click()
  })
  const picker = canvas.querySelector<HTMLElement>('.export-region-picker')
  expect(picker).not.toBeNull()
  expect(document.querySelector<HTMLElement>('[role="dialog"][aria-label="导出图像"]')).toBe(panel)
  await act(async () => { picker?.querySelector<HTMLButtonElement>('.export-region-prompt button')?.click() })
  expect(canvas.querySelector('.export-region-picker')).toBeNull()
  expect(panel.isConnected).toBe(true)
  await act(async () => { panel.querySelector<HTMLButtonElement>('.dialog-close-btn')?.click() })
  expect(document.querySelector('[data-testid="closed"]')).not.toBeNull()
  expect(document.activeElement).toBe(opener)
})

test('#4859 AllAssetsExport locate uses switchPage and closes the export dialog', async () => {
  const doc = blank('All assets locate')
  const page2 = { id: 'page-2', name: 'Page 2', children: [] as string[], background: '#ffffff' }
  doc.pages.push(page2)
  const rect = node('rectangle', 0, 0, 40, 30)
  rect.name = 'Remote layer'
  rect.exportSettings = [{ id: 'png-1', scale: 1, suffix: '', format: 'png' }]
  doc.nodes[rect.id] = rect
  page2.children.push(rect.id)
  const editor = makeEditor(doc)
  const onClose = vi.fn()
  const switchSpy = vi.spyOn(editor, 'switchPage')
  await act(async () => root.render(<AllAssetsExport editor={editor} onClose={onClose} />))
  const documentScope = [...document.querySelectorAll<HTMLInputElement>('input[name="all-assets-scope"]')]
    .find(input => input.parentElement?.textContent?.includes('整个文档'))!
  await act(async () => { documentScope.click() })
  const locate = document.querySelector<HTMLButtonElement>('.all-assets-layer-focus')
  expect(locate).not.toBeNull()
  await act(async () => { locate?.click() })
  expect(switchSpy).toHaveBeenCalledWith(page2.id)
  expect(editor.state.page).toBe(page2.id)
  expect(editor.state.selection).toContain(rect.id)
  expect(onClose).toHaveBeenCalledTimes(1)
})

test('#4859 SketchGridSettingsDialog keeps sibling column width while total width is cleared', async () => {
  const editor = makeEditor(blank('Grid drafts'))
  await act(async () => root.render(<SketchGridSettingsDialog available editor={editor} />))
  await act(async () => { expect(requestSketchGridDialog(editor, 'layout')).toBe(true) })
  const totalWidth = () => document.querySelector<HTMLInputElement>('[data-testid="sketch-layout-settings"] input[name="totalWidth"]')!
  const columnWidth = () => document.querySelector<HTMLInputElement>('[data-testid="sketch-layout-settings"] input[name="columnWidth"]')!
  const initialColumnWidth = columnWidth().value
  expect(totalWidth().value).toBe('960')
  expect(initialColumnWidth).not.toBe('')

  await setInput(totalWidth(), '')
  expect(totalWidth().value).toBe('')
  expect(columnWidth().value).toBe(initialColumnWidth)
  expect(document.querySelector('[role="alert"]')).toBeNull()

  await setInput(totalWidth(), '1200')
  await blurInput(totalWidth())
  expect(totalWidth().value).toBe('1200')
  expect(columnWidth().value).toBe('80')
  expect(document.querySelector('[role="alert"]')).toBeNull()

  await act(async () => {
    [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(button => button.textContent === '取消')?.click()
  })
  await act(async () => { expect(requestSketchGridDialog(editor, 'layout')).toBe(true) })
  await setInput(totalWidth(), '1200')
  await act(async () => {
    [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(button => button.textContent === '确认')?.click()
  })
  const stored = sketchGridFor(sketchGridMap(editor.state.doc), editor.state.page)?.layout
  expect(stored?.totalWidth).toBe(1200)
})

test('#4859 ExportPresetsManager keeps scale drafts, Esc cancels inline editing, and labels match', async () => {
  const editor = makeEditor(blank('Presets'))
  const created = exportPresetsPreference.createPreset('Mixed formats', [
    { scale: 1, suffix: '', format: 'jpeg' },
    { scale: 2, suffix: '@2x', format: 'pdf-vector' },
  ])
  const onClose = vi.fn()
  await act(async () => root.render(<SettingsDialog editor={editor} initialSection="exports" onClose={onClose} />))
  const row = () => document.querySelector<HTMLElement>(`[data-testid="export-preset-row"][data-preset-id="${created.id}"]`)!
  expect(row().querySelector('.export-preset-description')?.textContent).toContain('1x JPG')
  expect(row().querySelector('.export-preset-description')?.textContent).toContain('2x (@2x) PDF (Vector)')
  expect(row().textContent).not.toContain('PDF-VECTOR')

  await act(async () => {
    [...row().querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '编辑')?.click()
  })
  const scaleInput = () => document.querySelector<HTMLInputElement>('[data-testid="export-preset-editor"] input[aria-label="规则倍率 1"]')!
  expect(scaleInput().value).toBe('1')
  await setInput(scaleInput(), '')
  expect(scaleInput().value).toBe('')
  await setInput(scaleInput(), '3')
  expect(scaleInput().value).toBe('3')
  await pressKey(scaleInput(), 'Enter')
  expect(scaleInput().value).toBe('3')
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="save-export-preset"]')?.click() })
  expect(exportPresetsPreference.getSnapshot().find(preset => preset.id === created.id)?.items[0].scale).toBe(3)

  await act(async () => {
    [...row().querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '编辑')?.click()
  })
  expect(document.querySelector('[data-testid="export-preset-editor"]')).not.toBeNull()
  await pressKey(document.querySelector<HTMLInputElement>('[data-testid="export-preset-editor"] input[aria-label="导出预设名称"]')!, 'Escape')
  expect(onClose).not.toHaveBeenCalled()
  expect(document.querySelector('.settings-dialog')).not.toBeNull()
  expect(document.querySelector('[data-testid="export-preset-editor"]')).toBeNull()
})

test('#4859 prototype popover keeps motion controls stable while duration is drafted', async () => {
  const doc = blank('Popover drafts')
  doc.schemaVersion = 38
  const f1 = node('frame', 0, 0, 200, 200); f1.name = 'Screen A'
  const f2 = node('frame', 300, 0, 200, 200); f2.name = 'Screen B'
  doc.nodes = { [f1.id]: f1, [f2.id]: f2 }
  doc.pages[0].children = [f1.id, f2.id]
  doc.prototype = { interactions: { [f1.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: f2.id, durationMs: 300 }] }] } }
  const editor = makeEditor(doc)
  const interaction = doc.prototype.interactions[f1.id][0]
  const action = interaction.actions[0]
  const link = {
    id: `${f1.id}:0:0`, sourceId: f1.id, targetId: f2.id,
    from: { x: 100, y: 100 }, to: { x: 200, y: 100 }, c1: { x: 120, y: 100 }, c2: { x: 180, y: 100 }, offPage: false,
  }
  const onClose = vi.fn()
  await act(async () => {
    root.render(<CanvasPrototypeInteractionPopover editor={editor} link={link} interaction={interaction} action={action}
      sourceId={f1.id} eventIdx={0} actionIdx={0} document={doc} displayView={{ x: 0, y: 0, zoom: 1 }}
      size={{ width: 800, height: 600 }} uiMode="figma" rulers={false} locale="en" onClose={onClose} />)
  })
  const pop = () => document.querySelector<HTMLElement>('[data-testid="prototype-interaction-popover"]')!
  expect(pop().querySelectorAll('select')).toHaveLength(0)
  expect(pop().querySelectorAll('button[role="combobox"]')).toHaveLength(6)
  expect(pop().contains(document.activeElement)).toBe(true)
  const duration = () => pop().querySelector<HTMLInputElement>('input[aria-label="Duration (ms)"]')!
  expect(duration().value).toBe('300')
  const before = editor.state.version
  await setInput(duration(), '')
  expect(duration().value).toBe('')
  expect(duration()).not.toBeNull()
  expect(pop().querySelector('button[aria-label="Easing"]')).not.toBeNull()
  expect(editor.state.version).toBe(before)
  for (const value of ['4', '45', '450']) {
    await setInput(duration(), value)
    expect(editor.state.version).toBe(before)
  }
  await pressKey(duration(), 'Enter')
  expect(editor.state.doc.prototype?.interactions[f1.id][0].actions[0].durationMs).toBe(450)
  expect(editor.state.version).toBe(before + 1)
})

test('#4859 prototype popover measures height, focuses, and dismisses on outside click/Escape', async () => {
  const doc = blank('Popover layout')
  doc.schemaVersion = 38
  const f1 = node('frame', 0, 0, 200, 200); f1.name = 'Screen A'
  const f2 = node('frame', 300, 0, 200, 200); f2.name = 'Screen B'
  doc.nodes = { [f1.id]: f1, [f2.id]: f2 }
  doc.pages[0].children = [f1.id, f2.id]
  doc.prototype = { interactions: { [f1.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: f2.id, transitionStyle: 'dissolve', durationMs: 300 }] }] } }
  const editor = makeEditor(doc)
  const interaction = doc.prototype.interactions[f1.id][0]
  const action = interaction.actions[0]
  const link = {
    id: `${f1.id}:0:0`, sourceId: f1.id, targetId: f2.id,
    from: { x: 100, y: 500 }, to: { x: 200, y: 500 }, c1: { x: 120, y: 500 }, c2: { x: 180, y: 500 }, offPage: false,
  }
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const height = this.classList.contains('prototype-interaction-popover') ? 420 : 0
    return { x: 0, y: 0, top: 0, left: 0, right: 264, bottom: height, width: 264, height, toJSON: () => ({}) } as DOMRect
  })
  const onClose = vi.fn()
  await act(async () => {
    root.render(<CanvasPrototypeInteractionPopover editor={editor} link={link} interaction={interaction} action={action}
      sourceId={f1.id} eventIdx={0} actionIdx={0} document={doc} displayView={{ x: 0, y: 0, zoom: 1 }}
      size={{ width: 800, height: 600 }} uiMode="figma" rulers={false} locale="en" onClose={onClose} />)
  })
  const pop = document.querySelector<HTMLElement>('[data-testid="prototype-interaction-popover"]')!
  const placedTop = pop.style.transform.match(/translate3d\([^,]+,\s*([-0-9.]+)px/)?.[1] ?? pop.style.top.replace(/px$/, '')
  expect(Number(placedTop)).toBe(116)
  expect(pop.contains(document.activeElement)).toBe(true)
  await act(async () => { document.body.dispatchEvent(new window.Event('pointerdown', { bubbles: true })) })
  expect(onClose).toHaveBeenCalledTimes(1)
  await act(async () => { window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
  expect(onClose).toHaveBeenCalledTimes(2)
})

test('#4859 TiffPagePickerDialog closes when the editor session or page changes during import', async () => {
  tiffExtract.extractTiffPages.mockReset()
  let resolveExtract: ((pages: Array<{ index: number; width: number; height: number; data: string }>) => void) | undefined
  tiffExtract.extractTiffPages.mockImplementation(() => new Promise(resolve => { resolveExtract = resolve }))
  const editor = makeEditor(blank('Tiff'))
  const onClose = vi.fn()
  await act(async () => {
    root.render(<TiffPagePickerDialog editor={editor}
      request={{ fileName: 'pages.tiff', data: 'data:image/tiff;base64,AA==', pages: [{ index: 0, width: 10, height: 10 }], anchor: { x: 0, y: 0 } }}
      locale="en" onClose={onClose} />)
  })
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="tiff-page-picker-confirm"]')?.click() })
  await vi.waitFor(() => expect(resolveExtract).toBeTruthy())
  await act(async () => { editor.load(blank('Other document')) })
  await act(async () => {
    resolveExtract?.([{ index: 0, width: 10, height: 10, data: 'data:image/png;base64,AA==' }])
    await Promise.resolve()
  })
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))

  // Page changes also close a pending picker.
  tiffExtract.extractTiffPages.mockReset()
  resolveExtract = undefined
  tiffExtract.extractTiffPages.mockImplementation(() => new Promise(resolve => { resolveExtract = resolve }))
  const onClosePage = vi.fn()
  await act(async () => {
    root.render(<TiffPagePickerDialog key="second" editor={editor}
      request={{ fileName: 'pages.tiff', data: 'data:image/tiff;base64,AA==', pages: [{ index: 0, width: 10, height: 10 }], anchor: { x: 0, y: 0 } }}
      locale="en" onClose={onClosePage} />)
  })
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="tiff-page-picker-confirm"]')?.click() })
  await vi.waitFor(() => expect(resolveExtract).toBeTruthy())
  await act(async () => { editor.addPage() })
  await act(async () => {
    resolveExtract?.([{ index: 0, width: 10, height: 10, data: 'data:image/png;base64,AA==' }])
    await Promise.resolve()
  })
  await vi.waitFor(() => expect(onClosePage).toHaveBeenCalledTimes(1))
})

test('#7695 a read-only change disables default and apply actions without closing grid settings',async()=>{
  const editor=makeEditor(blank('Grid permission'))
  await act(async()=>root.render(<SketchGridSettingsDialog available editor={editor}/>))
  await act(async()=>{expect(requestSketchGridDialog(editor,'layout')).toBe(true)})
  const dialog=document.querySelector<HTMLElement>('[data-testid=sketch-layout-settings]')!
  expect(dialog.querySelector('input[type=number]')).toBeNull()
  await act(async()=>{editor.setMutationRestriction('Viewer')})
  const saveDefault=dialog.querySelector<HTMLInputElement>('[data-testid=sketch-grid-save-default]')!
  const buttons=dialog.querySelectorAll<HTMLButtonElement>('footer button')
  expect(saveDefault.disabled).toBe(true)
  expect(buttons[0].disabled).toBe(false)
  expect(buttons[1].disabled).toBe(true)
})

test('#7695 a distribution choice completes exactly one operation',async()=>{
  const editor=makeEditor(blank('Distribution'))
  const { SketchDistributionDialog }=await import('./SketchDistributionDialog')
  const { sketchDistributionPrompt }=await import('./sketch-distribution')
  await act(async()=>root.render(<SketchDistributionDialog editor={editor}/>))
  const request={isCurrent:()=>true,apply:vi.fn(),cancel:vi.fn()}
  await act(async()=>{sketchDistributionPrompt(editor)!(request)})
  await act(async()=>{document.querySelector<HTMLButtonElement>('[role=dialog] button.primary')!.click()})
  expect(request.apply).toHaveBeenCalledOnce()
  expect(request.cancel).not.toHaveBeenCalled()
})
