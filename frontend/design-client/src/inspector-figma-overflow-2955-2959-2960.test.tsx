// @vitest-environment jsdom
// Figma-layout inspector rows reported on Linux Electron at 1440x940:
//  - #2960 the compact alignment row has eight controls but a seven-track grid,
//    so Tidy wrapped alone onto a second line;
//  - #2959 the inline gradient angle value paints over its caption once the
//    number field shrinks below its content;
//  - #2955 line height and letter spacing share a two-column grid that is too
//    narrow for both unit selects, so they overlap.
// These tests pin the DOM contract and the CSS cascade rules. They do not
// render pixels or replace a Linux Electron visual run.
import { afterEach, expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import postcss from 'postcss'
import { Inspector } from './Inspector'
import { Editor } from './engine'
import { blank, node, paint } from './model'
import { interfacePreference } from './interface-preference'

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

/** Mount the real Inspector inside the Figma editor shell / properties column. */
async function mount(doc: ReturnType<typeof blank>, selectedId: string) {
  editor = new Editor(doc)
  editor.select([selectedId])
  const host = document.createElement('div')
  host.className = 'editor-shell'
  host.dataset.uiMode = 'figma'
  const workspace = document.createElement('div')
  workspace.className = 'properties-workspace'
  const content = document.createElement('div')
  content.className = 'properties-content'
  workspace.append(content)
  host.append(workspace)
  document.body.append(host)
  root = createRoot(content)
  await act(async () => { root!.render(<Inspector editor={editor!} />) })
  return content
}

function gradientRectangle() {
  const doc = blank('Gradient rows')
  const rect = node('rectangle', 12, 24, 228, 201)
  rect.fills = [{
    ...paint('#ff0000'),
    kind: 'linear',
    angle: 90,
    stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
  }]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  return { doc, rect }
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

// Read the production stylesheets as text. This asserts the cascade contract,
// not a browser pixel layout or a native GUI result.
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

test('#2960 the Figma position row lays all eight controls out in one track each', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const doc = blank('Alignment row')
  const ellipse = node('ellipse', 12, 24, 120, 90)
  doc.nodes[ellipse.id] = ellipse
  doc.pages[0].children = [ellipse.id]
  const container = await mount(doc, ellipse.id)
  const row = container.querySelector<HTMLElement>('.geometry-position-section .alignment-controls')!
  expect(row).not.toBeNull()
  expect(row.classList.contains('compact-alignment')).toBe(true)
  // Six align buttons, the More menu and Tidy: eight grid items.
  expect(row.children).toHaveLength(8)
  expect([...row.children].map(item => item.tagName)).toEqual([
    'BUTTON', 'BUTTON', 'BUTTON', 'BUTTON', 'BUTTON', 'BUTTON', 'DETAILS', 'BUTTON',
  ])
  expect(row.querySelector('details.alignment-more')).not.toBeNull()
  expect(row.lastElementChild!.getAttribute('aria-label')).toBe('整理')

  const figmaCss = sheet('./figma-editor-workspace.css')
  // The shared compact grid only defines seven tracks, which is why the eighth
  // item (Tidy) wrapped alone. Document that root cause.
  expect(declarations(sheet('./styles.css'), '.compact-alignment')['grid-template-columns'])
    .toBe('repeat(7, minmax(0, 1fr))')
  // Figma's compact row gives every control a track in the same row.
  expect(declarations(figmaCss, '.editor-shell[data-ui-mode="figma"] .inspector .compact-alignment:not([data-property-labels])'))
    .toMatchObject({ 'grid-template-columns': 'repeat(8, minmax(0, 1fr))' })
  // Buttons fill their track instead of keeping the 26px flex button size,
  // which would overflow a ~213px inspector row.
  expect(declarations(figmaCss, '.editor-shell[data-ui-mode="figma"] .inspector .compact-alignment:not([data-property-labels]) > button'))
    .toMatchObject({ width: '100%', 'min-width': '0' })
})

test('#2959 the gradient angle keeps its caption clear of the value in the inline fill row', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const { doc, rect } = gradientRectangle()
  const container = await mount(doc, rect.id)
  const item = container.querySelector<HTMLElement>('.figma-paint-item')!
  const row = item.querySelector<HTMLElement>('.angle-field-row')!
  expect(row).not.toBeNull()
  const field = row.querySelector<HTMLElement>('.number-field')!
  expect(field).not.toBeNull()
  // The caption and the spinbutton are separate nodes inside one control.
  expect(field.querySelector('.number-scrub')!.textContent).toBe('渐变角度')
  expect(field.querySelector<HTMLInputElement>('input[aria-label="渐变角度"]')!.value).toBe('90')
  expect(field.querySelector('.number-unit')!.textContent).toBe('°')
  // The dial and two gradient actions stay in the same row container.
  expect(row.querySelector('[aria-label="渐变角度旋钮"]')).not.toBeNull()
  expect(row.querySelectorAll(':scope > button')).toHaveLength(2)

  const figmaCss = sheet('./figma-editor-workspace.css')
  // The paint option captions intentionally stay unclipped...
  const broadSelector = '.editor-shell[data-ui-mode="figma"] .inspector .paint-editor .number-field > span'
  expect(declarations(figmaCss, broadSelector)).toMatchObject({ overflow: 'visible', 'text-overflow': 'clip' })
  // ...but the narrow inline angle field clips its caption to the flex box so
  // the glyphs cannot paint over the value.
  const angleCaption = declarations(figmaCss,
    '.editor-shell[data-ui-mode="figma"] .inspector .figma-paint-item .angle-field-row .number-field > span')
  expect(angleCaption).toMatchObject({ overflow: 'hidden', 'text-overflow': 'ellipsis' })
  const text = readFileSync(new FileURL('./figma-editor-workspace.css', import.meta.url), 'utf8')
  expect(text.indexOf('.figma-paint-item .angle-field-row .number-field > span'))
    .toBeGreaterThan(text.indexOf('.paint-editor .number-field > span'))
  // The row becomes two lines: dial + value, then flip/rotate, so the value
  // keeps room for its caption, input and unit.
  expect(declarations(figmaCss, '.editor-shell[data-ui-mode="figma"] .inspector .figma-paint-item .angle-field-row'))
    .toMatchObject({ display: 'grid', 'grid-template-columns': 'auto minmax(0, 1fr)' })
  expect(declarations(figmaCss, '.editor-shell[data-ui-mode="figma"] .inspector .figma-paint-item .angle-field-row > .number-field'))
    .toMatchObject({ 'grid-column': '2', 'min-width': '0' })
  expect(declarations(figmaCss, '.editor-shell[data-ui-mode="figma"] .inspector .figma-paint-item .angle-field-row > button'))
    .toMatchObject({ 'grid-row': '2' })
})

test('#2955 Figma typography stacks line height and letter spacing as two unit-owned blocks', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const { doc, text } = textNode()
  const container = await mount(doc, text.id)
  const metrics = container.querySelector<HTMLElement>('.figma-type-metrics')!
  expect(metrics).not.toBeNull()
  // Exactly two sibling blocks: line height owns the mode select, letter
  // spacing owns its own px/% select (not a select dropped to the next line).
  expect(metrics.children).toHaveLength(2)
  const lineHeight = metrics.children[0] as HTMLElement
  const letterSpacing = metrics.children[1] as HTMLElement
  expect(lineHeight.classList.contains('figma-line-height-cell')).toBe(true)
  expect(letterSpacing.classList.contains('letter-spacing-field-group')).toBe(true)
  expect(lineHeight.querySelector('button[aria-label="行高模式"]')!.closest('.figma-line-height-cell')).toBe(lineHeight)
  expect(lineHeight.querySelector<HTMLInputElement>('input[aria-label="行高（%）"]')!.value).toBe('135')
  expect(letterSpacing.querySelector<HTMLInputElement>('input[aria-label="字间距"]')!.value).toBe('0')
  const unit = letterSpacing.querySelector<HTMLButtonElement>('button[data-testid="letter-spacing-unit"]')!
  expect(unit.dataset.value).toBe('px')
  expect(unit.closest('.letter-spacing-field-group')).toBe(letterSpacing)

  const figmaCss = sheet('./figma-editor-workspace.css')
  // #8100: Figma 126 pairs line height and letter spacing side-by-side in 2 columns
  // with compact inline unit triggers so neither control drops to an orphaned row.
  expect(declarations(figmaCss, '.editor-shell[data-ui-mode="figma"] .inspector .field-grid'))
    .toMatchObject({ 'grid-template-columns': 'repeat(2, minmax(0, 1fr))' })
  expect(declarations(figmaCss, '.editor-shell[data-ui-mode="figma"] .inspector .field-grid.figma-type-metrics'))
    .toMatchObject({ 'grid-template-columns': 'repeat(2, minmax(0, 1fr))' })
  // The letter-spacing value and its unit select share one bounded row.
  expect(declarations(figmaCss, '.letter-spacing-field-group'))
    .toMatchObject({ display: 'flex', 'align-items': 'center', 'min-width': '0' })
  expect(declarations(figmaCss, '.letter-spacing-field-group > .number-field'))
    .toMatchObject({ flex: '1 1 0', 'min-width': '0' })
  expect(declarations(figmaCss, '.letter-spacing-field-group > .menu-select-trigger'))
    .toMatchObject({ flex: '0 0 auto', 'min-width': '30px', height: '28px' })
})
