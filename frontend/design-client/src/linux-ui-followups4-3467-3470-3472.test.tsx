// @vitest-environment jsdom
// Regression contracts for Linux follow-up UI issues #3467 #3470 #3472:
// - #3467 AllAssetsExport filters/output encoding and ExportPanel quick-apply
//   preset are in-app AppSelect listboxes portaled inside the dialog, not
//   native <select> popups.
// - #3470 NodeExportPanel export-scale preset is the inspector MenuSelect;
//   AnimatedMenu-style viewport clamping scrolls the list inside the window so
//   the last preset is fully reachable at the window bottom.
// - #3472 Figma selection-color sRGB readout reserves enough width at the same
//   11px tabular typography as Sketch so `1 0.541 0.282` is never clipped into
//   the eyedropper.
//
// jsdom/DOM and CSS contracts only: no Linux Electron window or pixel run.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import postcss from 'postcss'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { AllAssetsExport } from './AllAssetsExport'
import { ExportPanel } from './ExportPanel'
import { Inspector } from './Inspector'
import { NodeExportPanel } from './NodeExportPanel'
import { Editor } from './engine'
import { setSketchExportSize } from './export-metadata'
import { interfacePreference } from './interface-preference'
import { blank, node, paint } from './model'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const source = (file: string) => readFileSync(new FileURL(file, import.meta.url), 'utf8')
const css = (file: string) => postcss.parse(source(file))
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

function domRect(left: number, top: number, width: number, height: number): DOMRect {
  return { x: left, y: top, left, top, width, height, right: left + width, bottom: top + height, toJSON() { return {} } } as DOMRect
}

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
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
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

async function render(element: React.ReactNode) {
  await act(async () => { root!.render(element) })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

function assetsEditor() {
  const doc = blank()
  const rect = node('rectangle', 0, 0, 100, 60)
  rect.name = '矩形'
  rect.exportSettings = [
    { id: 'png-1x', format: 'png', scale: 1, suffix: '@one' },
    { id: 'svg-1x', format: 'svg', scale: 1, suffix: '@vector' },
  ]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  editor = new Editor(doc)
  return editor
}

test('#3467 AllAssetsExport format, scale and encoding filters are in-app AppSelect listboxes inside the dialog', async () => {
  const current = assetsEditor()
  await render(<div role="dialog" aria-label="导出图像"><AllAssetsExport editor={current} /></div>)
  const dialog = host!.querySelector<HTMLElement>('[role="dialog"]')!
  const allAssets = dialog.querySelector<HTMLElement>('.all-assets-export')!
  expect(allAssets.querySelectorAll('select')).toHaveLength(0)
  expect(source('./AllAssetsExport.tsx')).not.toContain('<select')

  const format = allAssets.querySelector<HTMLButtonElement>('button[aria-label="按格式筛选资产"]')!
  expect(format.getAttribute('role')).toBe('combobox')
  await act(async () => { format.click() })
  const formatMenu = dialog.querySelector<HTMLElement>('[role="listbox"][aria-label="按格式筛选资产"]')!
  expect(formatMenu.className).toContain('app-select-menu')
  expect(formatMenu.closest('[role="dialog"]')).toBe(dialog)
  const formatOptions = [...formatMenu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
  expect(formatOptions.map(option => option.textContent)).toEqual(['全部格式', 'PNG', 'SVG'])
  expect(formatOptions[0].getAttribute('aria-selected')).toBe('true')
  await act(async () => { formatOptions[2].click() })
  expect(dialog.querySelector('[role="listbox"]')).toBeNull()
  expect(format.querySelector('.app-select-label')!.textContent).toBe('SVG')
  expect(host!.querySelector('[aria-label="矩形 PNG 1x @one"]')).toBeNull()
  expect(host!.querySelector('[aria-label="矩形 SVG 1x @vector"]')).toBeTruthy()

  const scale = allAssets.querySelector<HTMLButtonElement>('button[aria-label="按倍率筛选资产"]')!
  await act(async () => { scale.click() })
  const scaleOptions = [...dialog.querySelectorAll<HTMLButtonElement>('[role="listbox"][aria-label="按倍率筛选资产"] [role="option"]')]
  expect(scaleOptions.map(option => option.textContent)).toEqual(['全部倍率', '1x'])
  expect(dialog.querySelector('[role="listbox"]')!.closest('[role="dialog"]')).toBe(dialog)
})

test('#3467 ExportPanel quick-apply export preset is an in-app listbox inside the dialog', async () => {
  const current = assetsEditor()
  await render(<ExportPanel editor={current} onClose={() => {}} initialTarget="page" />)
  await vi.waitFor(() => expect(document.querySelector('[aria-label="快速应用导出预设"]')).toBeTruthy())
  const dialog = host!.querySelector<HTMLElement>('[role="dialog"]')!
  expect(dialog.querySelector('select[aria-label="快速应用导出预设"]')).toBeNull()
  const trigger = dialog.querySelector<HTMLButtonElement>('button[aria-label="快速应用导出预设"]')!
  expect(trigger.getAttribute('role')).toBe('combobox')
  expect(trigger.closest('.dialog-field')).not.toBeNull()
  await act(async () => { trigger.click() })
  const menu = dialog.querySelector<HTMLElement>('[role="listbox"][aria-label="快速应用导出预设"]')!
  expect(menu.className).toContain('app-select-menu')
  expect(menu.closest('[role="dialog"]')).toBe(dialog)
  const labels = [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(option => option.textContent)
  expect(labels[0]).toBe('选择预设…')
  expect(labels.length).toBeGreaterThan(1)
})

test('#3470 NodeExportPanel export-scale preset is MenuSelect and the window-bottom list scrolls inside the viewport', async () => {
  const doc = blank()
  const board = node('frame', 0, 0, 300, 200)
  board.name = '01_Dashboard'
  board.exportSettings = [{ id: 'exp-1', format: 'png', scale: 1, suffix: '' }]
  doc.nodes[board.id] = board
  doc.pages[0].children = [board.id]
  editor = new Editor(doc)
  expect(source('./NodeExportPanel.tsx')).not.toContain('className="node-export-scale-preset"\n          aria-label')

  const originalRect = HTMLElement.prototype.getBoundingClientRect
  const originalHeight = window.innerHeight
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 300 })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains('menu-select-menu')) return domRect(120, 0, 140, 300)
    if (this.getAttribute('aria-label') === '导出倍率预设 1') return domRect(120, 246, 140, 28)
    return originalRect.call(this)
  })
  try {
    await render(<NodeExportPanel editor={editor!} node={editor!.state.doc.nodes[board.id]} />)
    expect(host!.querySelector('select[aria-label="导出倍率预设 1"]')).toBeNull()
    const trigger = host!.querySelector<HTMLButtonElement>('button[aria-label="导出倍率预设 1"]')!
    expect(trigger.classList.contains('menu-select-trigger')).toBe(true)
    expect(trigger.classList.contains('node-export-scale-preset')).toBe(true)
    expect(trigger.dataset.value).toBe('1x')
    await act(async () => { trigger.click() })
    const menu = host!.querySelector<HTMLElement>('.menu-select-menu[role="listbox"]')!
    expect(menu).not.toBeNull()
    const top = Number.parseFloat(menu.style.top)
    const maxHeight = Number.parseFloat(menu.style.maxHeight)
    expect(menu.style.overflowY).toBe('auto')
    expect(menu.style.position).toBe('fixed')
    // The list opens at 246..274 inside a 300px window: it must fit the
    // available room above the trigger, avoid covering the trigger, and keep
    // the whole 9-row list reachable by scrolling (#3470, #4751).
    expect(top + maxHeight).toBeLessThanOrEqual(300 - 8)
    expect(top + maxHeight).toBeLessThanOrEqual(246)
    expect(maxHeight).toBeGreaterThan(0)
    const options = [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    expect(options.map(option => option.dataset.value)).toEqual(['0.5x', '0.75x', '1x', '1.5x', '2x', '3x', '4x', '512w', '512h'])
    expect(options.at(-1)!.textContent).toBe('512h')
    expect(options[2].getAttribute('aria-selected')).toBe('true')
    await act(async () => { options[4].click() })
    expect(editor.state.doc.nodes[board.id].exportSettings?.[0]).toMatchObject({ scale: 2, suffix: '@2x' })
    await render(<NodeExportPanel editor={editor} node={editor!.state.doc.nodes[board.id]} />)
    expect(host!.querySelector<HTMLButtonElement>('button[aria-label="导出倍率预设 1"]')!.dataset.value).toBe('2x')

    // A non-preset custom size keeps the "Custom" entry selected instead of
    // collapsing to the first preset.
    setSketchExportSize(editor.state.doc, editor.state.doc.nodes[board.id], 0, { unit: 'x', value: 0.33 })
    await render(<NodeExportPanel editor={editor} node={editor!.state.doc.nodes[board.id]} />)
    const custom = host!.querySelector<HTMLButtonElement>('button[aria-label="导出倍率预设 1"]')!
    expect(custom.dataset.value).toBe('')
    expect(custom.textContent).toContain('自定义')
    await act(async () => { custom.click() })
    const customOptions = [...host!.querySelectorAll<HTMLButtonElement>('.menu-select-menu [role="option"]')]
    expect(customOptions[0].dataset.value).toBe('')
    expect(customOptions[0].textContent).toBe('自定义')
    expect(customOptions[0].getAttribute('aria-selected')).toBe('true')
  } finally {
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalHeight })
  }
})

test('#3472 Figma selection-color readout fits `1 0.541 0.282` beside the sRGB badge and eyedropper', async () => {
  const figma = css('./figma-editor-workspace.css')
  const base = css('./styles.css')
  expect(declarations(figma, '.editor-shell[data-ui-mode="figma"] .selection-color-row .color-input'))
    .toMatchObject({ flex: '1 1 auto', 'min-width': '0', gap: '2px' })
  expect(declarations(figma, '.editor-shell[data-ui-mode="figma"] .selection-color-row .color-input > button'))
    .toMatchObject({ flex: 'none', width: '21px' })
  expect(declarations(figma, '.editor-shell[data-ui-mode="figma"] .selection-color-row .color-gamut-badge'))
    .toMatchObject({ 'padding-inline': '2px' })
  expect(declarations(figma, '.editor-shell[data-ui-mode="figma"] .selection-color-row input.color-readout'))
    .toMatchObject({
      flex: '1 1 96px',
      width: 'auto',
      'min-width': '96px',
      'padding-inline': '4px',
      'font-size': '11px',
      'letter-spacing': 'normal',
      'font-variant-numeric': 'tabular-nums',
    })
  expect(declarations(base, '.color-readout')).toMatchObject({ 'white-space': 'nowrap', 'font-variant-numeric': 'tabular-nums' })
  // 241px inspector minus ~28px content padding leaves ~213px. The readout
  // (96px) + swatch/eyedropper (2x21) + badge (~22) + inner gaps (6) + count
  // (~8) + drill-in button (23) + row gaps (4) must stay within that track so
  // the input is never squeezed below its 96px minimum into the eyedropper.
  const rowBudget = 96 + 21 * 2 + 22 + 6 + 8 + 23 + 4
  expect(rowBudget).toBeLessThanOrEqual(213)

  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const doc = blank('3472 wide gamut')
  const frame = node('frame', 0, 0, 200, 140)
  frame.fills = []
  const shape = node('rectangle', 20, 30, 100, 60)
  shape.fills = [paint('color(srgb 1 0.541 0.282 / 0.8)')]
  frame.children = [shape.id]
  doc.nodes[frame.id] = frame
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [frame.id]
  editor = new Editor(doc)
  editor.select([frame.id])
  await render(<Inspector editor={editor} />)
  const row = host!.querySelector<HTMLElement>('.selection-color-row')!
  const readout = row.querySelector<HTMLInputElement>('input.color-readout')!
  expect(readout.value).toBe('1 0.541 0.282')
  expect(row.querySelector('.color-gamut-badge')?.textContent).toBe('sRGB')
  expect(row.querySelector('.color-input > button[aria-label^="吸取"]')).not.toBeNull()
  expect(row.querySelector('.selection-color-count')).not.toBeNull()
  expect(row.querySelector('.selection-color-select')).not.toBeNull()
})
