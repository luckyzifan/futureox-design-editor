// @vitest-environment jsdom
// Linux Electron inspector polish:
//  - #3217 the Figma constraints summary wrapped its badge onto a second row;
//  - #3220/#3240 line height and letter spacing showed the unit both inside the
//    value field and in the adjacent unit select in both layouts;
//  - #3218 the Sketch export row pushed the suffix input below the size/affix
//    row and repeated the suffix label in its placeholder.
// These tests pin the DOM contract and the production CSS cascade. They do not
// render pixels or replace a Linux Electron visual run.
import { afterEach, expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act } from 'react'
import type { ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import postcss from 'postcss'
import { Inspector } from './Inspector'
import { NodeExportPanel } from './NodeExportPanel'
import { Editor } from './engine'
import { blank, node, uid } from './model'
import { interfacePreference, type UiMode } from './interface-preference'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let editor: Editor | undefined

afterEach(() => {
  act(() => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  interfacePreference.reset()
  document.body.replaceChildren()
})

async function mount(mode: UiMode, selectedId: string, doc: ReturnType<typeof blank>) {
  interfacePreference.set({ locale: 'zh-CN', uiMode: mode })
  editor = new Editor(doc)
  editor.select([selectedId])
  const host = document.createElement('div')
  host.className = 'editor-shell'
  host.dataset.uiMode = mode
  const workspace = document.createElement('div')
  workspace.className = 'properties-workspace'
  const content = document.createElement('div')
  content.className = 'properties-content'
  const inspector = document.createElement('div')
  inspector.className = 'inspector'
  workspace.append(content)
  content.append(inspector)
  host.append(workspace)
  document.body.append(host)
  root = createRoot(inspector)
  return { inspector, render: async (child: ReactNode) => {
    await act(async () => { root!.render(child) })
    return inspector
  } }
}

function textNode() {
  const doc = blank('Typography rows')
  const text = node('text', 40, 60, 260, 80)
  text.text = '测试文字 Linux UI'
  text.fontSize = 28
  text.textStyle = { ...text.textStyle!, lineHeight: 1.35, letterSpacing: 0 }
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  return { doc, text }
}

const sheet = (file: string) => postcss.parse(readFileSync(new FileURL(file, import.meta.url), 'utf8'))
const normalize = (selector: string) => selector.replace(/\s+/g, ' ').trim()
function declarations(sheetRoot: postcss.Root, selector: string) {
  const matches = sheetRoot.nodes.filter((item): item is postcss.Rule =>
    item.type === 'rule' && normalize(item.selector) === selector)
  expect(matches, selector).toHaveLength(1)
  return Object.fromEntries(matches[0].nodes
    .filter(item => item.type === 'decl')
    .map(item => [item.prop, item.value]))
}

async function chooseMenuValue(trigger: HTMLButtonElement, value: string) {
  await act(async () => { trigger.click() })
  const option = document.querySelector<HTMLButtonElement>(`[role="listbox"] [role="option"][data-value="${value}"]`)!
  expect(option, value).not.toBeNull()
  await act(async () => { option.click() })
}

test('#3220/#3240 line height and letter spacing own a single visible unit in both layouts', async () => {
  for (const mode of ['figma', 'sketch'] as const) {
    const { doc, text } = textNode()
    const { inspector } = await mount(mode, text.id, doc)
    await act(async () => { root!.render(<Inspector editor={editor!} />) })
    expect(inspector.querySelector('.figma-type-metrics')).not.toBeNull()

    const lineHeight = inspector.querySelector<HTMLElement>('.figma-line-height-cell')!
    const letterSpacing = inspector.querySelector<HTMLElement>('.letter-spacing-field-group')!
    expect(lineHeight.querySelector<HTMLInputElement>('input[aria-label="行高（%）"]')!.value).toBe('135')
    expect(lineHeight.querySelector<HTMLButtonElement>('button[aria-label="行高模式"]')!.dataset.value).toBe('percent')
    // The %/px unit select is the single visible unit; the value field keeps
    // its unit semantics and aria-description but does not paint another suffix.
    expect(lineHeight.querySelector('.number-unit')).toBeNull()
    expect(letterSpacing.querySelector('.number-unit')).toBeNull()
    expect(letterSpacing.querySelector<HTMLButtonElement>('button[data-testid="letter-spacing-unit"]')!.dataset.value).toBe('px')
    expect(letterSpacing.querySelector<HTMLInputElement>('input[aria-label="字间距"]')!.value).toBe('0')

    // Switching the owning selects must still switch the field semantics and
    // keep the duplicate suffix gone for pixels, px and %.
    const lineMode = lineHeight.querySelector<HTMLButtonElement>('button[aria-label="行高模式"]')!
    await chooseMenuValue(lineMode, 'pixels')
    const pixelLineHeight = inspector.querySelector<HTMLElement>('.figma-line-height-cell')!
    expect(pixelLineHeight.querySelector<HTMLInputElement>('input[aria-label="行高（px）"]')).not.toBeNull()
    expect(pixelLineHeight.querySelector('.number-unit')).toBeNull()
    expect(pixelLineHeight.querySelector<HTMLButtonElement>('button[aria-label="行高模式"]')!.dataset.value).toBe('pixels')

    const spacingUnit = letterSpacing.querySelector<HTMLButtonElement>('button[data-testid="letter-spacing-unit"]')!
    await chooseMenuValue(spacingUnit, 'percent')
    const percentSpacing = inspector.querySelector<HTMLElement>('.letter-spacing-field-group')!
    expect(percentSpacing.querySelector<HTMLInputElement>('input[aria-label="字间距（%）"]')).not.toBeNull()
    expect(percentSpacing.querySelector('.number-unit')).toBeNull()
    expect(percentSpacing.querySelector<HTMLButtonElement>('button[data-testid="letter-spacing-unit"]')!.dataset.value).toBe('percent')

    act(() => root?.unmount())
    root = undefined
    editor?.dispose()
    editor = undefined
    document.body.replaceChildren()
  }
})

test('#3218 Sketch hides its duplicate suffix placeholder and keeps the row on three compact tracks', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  const doc = blank('Export rows')
  const shape = node('rectangle', 0, 0, 120, 80)
  shape.exportSettings = [{ id: uid(), format: 'png', scale: 1, suffix: '' }]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const { render, inspector } = await mount('sketch', shape.id, doc)
  await render(<NodeExportPanel editor={editor!} node={editor!.state.doc.nodes[shape.id]} figmaMode={false} />)

  const setting = inspector.querySelector<HTMLElement>('.node-export-setting')!
  expect(setting.querySelector('select[aria-label="前后缀模式 1"]')).toBeNull()
  const affix = setting.querySelector<HTMLButtonElement>('button[aria-label="前后缀模式 1"]')!
  const suffix = setting.querySelector<HTMLInputElement>('input[aria-label="导出后缀 1"]')!
  expect(affix.getAttribute('role')).toBe('combobox')
  expect(affix.closest('.node-export-affix-mode')).not.toBeNull()
  expect(suffix.classList.contains('node-export-affix-input')).toBe(true)
  const affixLabel = affix.querySelector('.app-select-label')?.textContent ?? ''
  expect(affixLabel).toBe('后缀')
  // The mode select already labels the field as Suffix; the empty input uses a
  // distinct placeholder instead of repeating the same word on the next row.
  expect(suffix.placeholder).toBe('后缀内容')
  expect(suffix.placeholder).not.toBe(affixLabel)

  const styles = sheet('./styles.css')
  expect(declarations(styles, '.editor-shell[data-ui-mode="sketch"] .node-export-setting'))
    .toMatchObject({ gap: '4px', 'align-items': 'center' })
  expect(declarations(styles, '.editor-shell[data-ui-mode="sketch"] .node-export-setting > .number-field'))
    .toMatchObject({ flex: '0 1 82px', 'padding-inline': '4px', gap: '2px' })
  expect(declarations(styles, '.editor-shell[data-ui-mode="sketch"] .node-export-setting > .number-field input'))
    .toMatchObject({ 'min-width': '34px', flex: '1 1 34px' })
  expect(declarations(styles, '.editor-shell[data-ui-mode="sketch"] .node-export-setting > .node-export-affix-mode'))
    .toMatchObject({ flex: '0 0 auto' })
  expect(declarations(styles, '.editor-shell[data-ui-mode="sketch"] .node-export-setting > .node-export-affix-mode > .app-select-trigger'))
    .toMatchObject({ height: 'var(--sketch-row, 25px)', 'min-height': 'var(--sketch-row, 25px)', padding: '0 7px' })
  expect(declarations(styles, '.editor-shell[data-ui-mode="sketch"] .node-export-setting > .node-export-affix-input'))
    .toMatchObject({ flex: '1 1 44px' })
  // Figma keeps its full-width suffix row and is not affected by the Sketch fix.
  expect(declarations(styles, '.node-export-span')).toMatchObject({ flex: '1 1 100%' })
})

test('#3217 the Figma constraints summary can no longer wrap its badge under the label', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const doc = blank('Constraints summary')
  const frame = node('frame', 0, 0, 180, 200)
  const shape = node('vector', 0, 3, 180, 130)
  shape.constraints = { horizontal: 'scale', vertical: 'scale', referenceWidth: 180, referenceHeight: 200 }
  frame.children = [shape.id]
  doc.nodes = { [frame.id]: frame, [shape.id]: shape }
  doc.pages[0].children = [frame.id]
  const { render } = await mount('figma', shape.id, doc)
  const inspected = await render(<Inspector editor={editor!} />)
  const summary = inspected.querySelector<HTMLElement>('.figma-constraints-summary')!
  const badge = summary.querySelector<HTMLElement>('.figma-constraints-badge')!
  expect(summary.children).toHaveLength(2)
  expect(summary.children[0].textContent).toBe('父画板尺寸约束')
  expect(badge.textContent).toBe('比例缩放 · 比例缩放')

  const css = sheet('./figma-editor-workspace.css')
  expect(declarations(css, '.figma-constraints-disclosure > summary'))
    .toMatchObject({ display: 'flex', 'flex-wrap': 'nowrap', gap: '2px 3px', padding: '2px 3px' })
  expect(declarations(css, '.figma-constraints-disclosure > summary > span:first-child'))
    .toMatchObject({ flex: 'none', 'white-space': 'nowrap' })
  expect(declarations(css, '.figma-constraints-disclosure > summary > .figma-constraints-badge'))
    .toMatchObject({ flex: '0 1 auto', 'min-width': '0', overflow: 'hidden', 'text-overflow': 'ellipsis', 'font-size': '10.5px' })
})
