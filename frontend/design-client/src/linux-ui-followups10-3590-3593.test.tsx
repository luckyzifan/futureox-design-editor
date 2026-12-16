// @vitest-environment jsdom
// Focused regression contracts for Linux Sketch Find & Replace Color
// (#3590 #3591 #3592 #3593): document color and variable dropdowns use the
// app-owned AppSelect listbox inside the dialog, and color choices show
// readable hex labels instead of raw internal color(srgb ...) strings.
// jsdom DOM/CSS contracts only: no Linux Electron window or pixel run.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import postcss from 'postcss'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { SketchFindColor } from './SketchFindColor'
import { documentColorChoices, documentColorLabel } from './sketch-find-color'
import { Editor } from './engine'
import { emptySystem } from './design-system'
import { interfacePreference } from './interface-preference'
import { blank, node, paint } from './model'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const RAW_RED = 'color(srgb 1 0.239215686917305 0.34117648005485535 / 1)'
const RAW_DARK = 'color(srgb 0.27843138575553894 0.23137255012989044 0.23137255012989044 / 1)'
const RAW_HALF = 'color(srgb 1 0 0 / 0.5)'
const RAW_BLUE = 'color(srgb 0.2 0.4 0.8 / 1)'
const LABELS = [
  'Brand / Accent', '#ffffff', '#000000', '#ff3d57', '#473b3b', '#ff000080', '#3366cc', '#ff3d57 (2)',
]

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
  host?.remove()
  host = undefined
  editor?.dispose()
  editor = undefined
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

async function flush() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

async function render(element: React.ReactNode) {
  await act(async () => { root!.render(element) })
  await flush()
}

function makeDoc() {
  const doc = blank('Find colors')
  doc.schemaVersion = 38
  const system = doc.designSystem = emptySystem()
  system.collections.brand = { name: 'Brand', modes: ['light'], defaultMode: 'light' }
  system.activeModes.brand = 'light'
  system.variables.accent = { name: 'Accent', kind: 'color', collection: 'brand', values: { light: '#3366ff' } }
  const layer = node('rectangle', 0, 0, 20, 20)
  layer.name = 'Swatch'
  layer.fills = [paint('#ffffff'), paint('#000000'), paint(RAW_RED), paint(RAW_DARK), paint(RAW_HALF), paint(RAW_BLUE)]
  const duplicate = node('rectangle', 30, 0, 20, 20)
  duplicate.name = 'Duplicate'
  duplicate.fills = [paint('#ff3d57')]
  doc.nodes = { [layer.id]: layer, [duplicate.id]: duplicate }
  doc.pages[0].children = [layer.id, duplicate.id]
  return { doc, layer, duplicate }
}

test('#3591 #3593 document color choices use readable unique hex labels and keep stored colors', () => {
  const { doc } = makeDoc()
  const choices = documentColorChoices(doc)
  const labels = choices.map(choice => choice.label)
  expect(labels).toEqual(LABELS)
  expect(labels.some(label => label.includes('color('))).toBe(false)
  expect(new Set(labels).size).toBe(labels.length)
  expect(choices.find(choice => choice.label === '#ff3d57')?.color).toBe(RAW_RED)
  expect(choices.find(choice => choice.label === '#ff3d57 (2)')?.color).toBe('#ff3d57')
  expect(choices.find(choice => choice.label === '#473b3b')?.color).toBe(RAW_DARK)
  expect(choices.find(choice => choice.label === '#ff000080')?.color).toBe(RAW_HALF)
  expect(choices.find(choice => choice.label === '#3366cc')?.color).toBe(RAW_BLUE)
  expect(documentColorLabel('color(srgb 1 0 0 / 1)')).toBe('#ff0000')
  expect(documentColorLabel('#ABCDEF')).toBe('#abcdef')
})

test('#3591 #3593 repeated labels skip authored suffixes and preserve every distinct color', () => {
  const { doc, layer } = makeDoc()
  const system = doc.designSystem!
  for (const [id, name] of [['numbered', 'Accent (2)'], ['copy', 'Accent'], ['again', 'Accent']]) {
    system.variables[id] = { ...system.variables.accent, name }
  }
  const colors = Array.from({ length: 512 }, (_, i) => `color(srgb ${(0.2 + i / 1e6).toFixed(6)} 0.2 0.2)`)
  layer.fills = colors.map(color => paint(color))
  const choices = documentColorChoices(doc)
  expect(choices.slice(0, 4).map(choice => choice.label)).toEqual([
    'Brand / Accent', 'Brand / Accent (2)', 'Brand / Accent (3)', 'Brand / Accent (4)',
  ])
  const swatches = choices.slice(4, 4 + colors.length)
  expect(swatches.map(choice => choice.color)).toEqual(colors)
  expect(swatches.map(choice => choice.label)).toEqual(
    colors.map((_, i) => i === 0 ? '#333333' : `#333333 (${i + 1})`),
  )
})

test('#3590 #3592 find and replace document color selects use app listboxes with readable labels', async () => {
  const { doc, layer, duplicate } = makeDoc()
  editor = new Editor(doc)
  const close = vi.fn()
  await render(<SketchFindColor editor={editor} doc={editor.state.doc} close={close} />)
  const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!
  expect(dialog).not.toBeNull()
  expect(dialog.className).toContain('sketch-find-color')
  expect(dialog.querySelectorAll('select')).toHaveLength(0)

  const findTrigger = dialog.querySelector<HTMLButtonElement>('[data-testid="sketch-find-document-color"]')!
  const replaceTrigger = dialog.querySelector<HTMLButtonElement>('[data-testid="sketch-replace-document-color"]')!
  const findVarTrigger = dialog.querySelector<HTMLButtonElement>('[data-testid="sketch-find-variable"]')!
  const replaceVarTrigger = dialog.querySelector<HTMLButtonElement>('[data-testid="sketch-replace-variable"]')!
  expect(findTrigger).not.toBeNull()
  expect(replaceTrigger).not.toBeNull()
  expect(findVarTrigger).not.toBeNull()
  expect(replaceVarTrigger).not.toBeNull()
  expect(findTrigger.tagName).toBe('BUTTON')
  expect(findTrigger.getAttribute('role')).toBe('combobox')
  expect(findTrigger.getAttribute('aria-haspopup')).toBe('listbox')
  expect(findTrigger.getAttribute('aria-label')).toBe('查找文档颜色')
  expect(replaceTrigger.getAttribute('aria-label')).toBe('替换为文档颜色')
  expect(findVarTrigger.getAttribute('aria-label')).toBe('查找变量')
  expect(replaceVarTrigger.getAttribute('aria-label')).toBe('替换为变量')
  expect(findTrigger.textContent).toContain('#000000')

  await act(async () => { findTrigger.click() })
  const findMenu = dialog.querySelector<HTMLElement>('[data-testid="sketch-find-document-color-menu"]')!
  expect(findMenu).not.toBeNull()
  expect(findMenu.className).toContain('app-select-menu')
  expect(findMenu.getAttribute('role')).toBe('listbox')
  expect(dialog.contains(findMenu)).toBe(true)
  const findLabels = [...findMenu.querySelectorAll('[role="option"]')].map(option => option.textContent)
  expect(findLabels).toEqual(['自定义颜色', ...LABELS])
  expect(findLabels.some(text => text?.includes('color(srgb'))).toBe(false)
  expect(findMenu.querySelector('[role="option"][aria-selected="true"]')?.textContent).toBe('#000000')

  const rawOption = [...findMenu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    .find(option => option.textContent === '#ff3d57')!
  await act(async () => { rawOption.click() })
  expect(dialog.querySelector('[data-testid="sketch-find-document-color-menu"]')).toBeNull()
  const findColorInput = dialog.querySelector<HTMLInputElement>('input[aria-label="查找颜色"]')!
  expect(findColorInput.value).toBe(RAW_RED)
  expect(findTrigger.textContent).toContain('#ff3d57')

  // Repeating the trigger closes the app listbox without closing the dialog.
  await act(async () => { findTrigger.click() })
  expect(dialog.querySelector('[data-testid="sketch-find-document-color-menu"]')).not.toBeNull()
  await act(async () => { findTrigger.click() })
  expect(dialog.querySelector('[data-testid="sketch-find-document-color-menu"]')).toBeNull()
  expect(close).not.toHaveBeenCalled()

  // Escape closes the app listbox only; the dialog stays open.
  await act(async () => { findTrigger.click() })
  expect(dialog.querySelector('[data-testid="sketch-find-document-color-menu"]')).not.toBeNull()
  await act(async () => {
    findTrigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(dialog.querySelector('[data-testid="sketch-find-document-color-menu"]')).toBeNull()
  expect(dialog.isConnected).toBe(true)
  expect(close).not.toHaveBeenCalled()

  await act(async () => { replaceTrigger.click() })
  const replaceMenu = dialog.querySelector<HTMLElement>('[data-testid="sketch-replace-document-color-menu"]')!
  expect(replaceMenu).not.toBeNull()
  expect(dialog.contains(replaceMenu)).toBe(true)
  const replaceLabels = [...replaceMenu.querySelectorAll('[role="option"]')].map(option => option.textContent)
  expect(replaceLabels).toEqual(['自定义颜色', ...LABELS])
  expect(replaceLabels.some(text => text?.includes('color(srgb'))).toBe(false)
  const whiteOption = [...replaceMenu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    .find(option => option.textContent === '#ffffff')!
  await act(async () => { whiteOption.click() })
  const replaceColorInput = dialog.querySelector<HTMLInputElement>('input[aria-label="替换为颜色"]')!
  expect(replaceColorInput.value).toBe('#ffffff')
  expect(findColorInput.value).toBe(RAW_RED)
  expect(replaceTrigger.textContent).toContain('#ffffff')

  await act(async () => { replaceTrigger.click() })
  expect(dialog.querySelector('[data-testid="sketch-replace-document-color-menu"]')).not.toBeNull()
  await act(async () => {
    replaceTrigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(dialog.querySelector('[data-testid="sketch-replace-document-color-menu"]')).toBeNull()
  expect(close).not.toHaveBeenCalled()

  // Selecting and replacing still updates the stored target values, not the labels.
  const status = dialog.querySelector<HTMLElement>('[role="status"]')!
  expect(status.textContent).toContain('将更改 2 处')
  const replaceButton = [...dialog.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => button.textContent === '替换')!
  expect(replaceButton.disabled).toBe(false)
  await act(async () => { replaceButton.click() })
  expect(close).toHaveBeenCalledTimes(1)
  expect(editor.state.doc.nodes[layer.id].fills[2].color).toBe('#ffffff')
  expect(editor.state.doc.nodes[duplicate.id].fills[0].color).toBe('#ffffff')

  await act(async () => { findVarTrigger.click() })
  const variableMenu = dialog.querySelector<HTMLElement>('[data-testid="sketch-find-variable-menu"]')!
  expect(variableMenu.className).toContain('app-select-menu')
  expect([...variableMenu.querySelectorAll('[role="option"]')].map(option => option.textContent))
    .toEqual(['自定义颜色', 'Brand / Accent'])
})

test('#3590 #3592 English find/replace document color and variable labels stay localized', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  const { doc } = makeDoc()
  editor = new Editor(doc)
  await render(<SketchFindColor editor={editor} doc={editor.state.doc} close={() => {}} />)
  const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!
  const findTrigger = dialog.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Find document color"]')!
  const replaceTrigger = dialog.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Replace with document color"]')!
  const findVarTrigger = dialog.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Find variable"]')!
  const replaceVarTrigger = dialog.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Replace with variable"]')!
  expect(findTrigger).not.toBeNull()
  expect(replaceTrigger).not.toBeNull()
  expect(findVarTrigger).not.toBeNull()
  expect(replaceVarTrigger).not.toBeNull()
  await act(async () => { findTrigger.click() })
  expect(dialog.querySelector('[role="listbox"] [role="option"]')?.textContent).toBe('Custom color')
  await act(async () => { findVarTrigger.click() })
  expect(dialog.querySelector('[role="listbox"][aria-label="Find variable"] [role="option"]')?.textContent).toBe('Custom Color')
})

test('#3590 #3592 Sketch find color CSS sizes the app listbox trigger inside the dialog', () => {
  const sheet = postcss.parse(readFileSync(new FileURL('./sketch-variants.css', import.meta.url), 'utf8'))
  const declarations = (selector: string) => {
    const found: Record<string, string> = {}
    sheet.walkRules(rule => {
      if (!rule.selectors.some(item => item.replace(/\s+/g, ' ').trim() === selector)) return
      rule.walkDecls(decl => { found[decl.prop] = decl.value })
    })
    return found
  }
  expect(declarations('fieldset select')).toMatchObject({ 'margin-top': '6px', width: '100%', height: '28px', padding: '0 6px' })
  expect(declarations('fieldset .app-select')).toMatchObject({ 'margin-top': '6px', width: '100%' })
  expect(declarations('fieldset .app-select > .app-select-trigger')).toMatchObject({
    width: '100%', height: '28px', 'min-height': '28px', padding: '0 6px',
  })
})
