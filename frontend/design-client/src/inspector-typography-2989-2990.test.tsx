// @vitest-environment jsdom
// Linux Electron at 1440x940, 241px inspector:
//  - #2989 the native font-style select sat in half of a two-column row, so
//    "Regular (v2.000)" ended under the select arrow in both layouts;
//  - #2990 Sketch's three-column letter-spacing group shrank its Letter Spacing label
//    to a single glyph plus ellipsis because the shared field grid kept a two-column track.
// These tests pin the DOM contract and the CSS cascade. They do not render
// pixels or replace a Linux Electron visual run.
import { afterEach, expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import postcss from 'postcss'
import { Inspector } from './Inspector'
import { Editor } from './engine'
import { blank, node } from './model'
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

function textNode() {
  const doc = blank('Typography rows')
  const text = node('text', 40, 60, 260, 80)
  text.text = 'Chat'
  text.fontSize = 14
  text.textStyle = { ...text.textStyle!, letterSpacing: 1 }
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  return { doc, text }
}

async function mount(mode: UiMode) {
  interfacePreference.set({ locale: 'zh-CN', uiMode: mode })
  const { doc, text } = textNode()
  editor = new Editor(doc)
  editor.select([text.id])
  const host = document.createElement('div')
  host.className = 'editor-shell'
  host.dataset.uiMode = mode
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

test('#2989 the Figma font style and size controls own full-width rows', async () => {
  const container = await mount('figma')
  const row = container.querySelector<HTMLElement>('.field-grid.figma-type-weight-size')!
  expect(row).not.toBeNull()
  // The style select is a direct grid child, so its full track includes the
  // native arrow; the size field follows on its own row.
  expect(row.children).toHaveLength(2)
  expect(row.children[0].matches('select[data-testid="figma-font-style-select"], button[data-testid="figma-font-style-select"]')).toBe(true)
  expect(row.children[1].querySelector('input[aria-label="字号"]')).not.toBeNull()

  const figmaCss = sheet('./figma-editor-workspace.css')
  expect(declarations(figmaCss,
    '.editor-shell[data-ui-mode="figma"] .inspector .field-grid.figma-type-weight-size'))
    .toMatchObject({ 'grid-template-columns': 'minmax(0, 1fr)' })
})

test('#2989 the Sketch font style select is not squeezed by the size field', async () => {
  const container = await mount('sketch')
  const row = container.querySelector<HTMLElement>('.field-grid.figma-type-weight-size')!
  expect(row).not.toBeNull()
  expect(row.children).toHaveLength(2)
  expect(row.children[0].matches('select[data-testid="figma-font-style-select"], button[data-testid="figma-font-style-select"]')).toBe(true)
  expect(row.children[1].querySelector('input[aria-label="字号"]')).not.toBeNull()

  const sketchCss = sheet('./sketch-workspace.css')
  expect(declarations(sketchCss,
    '.editor-shell[data-ui-mode="sketch"] .inspector .field-grid.figma-type-weight-size'))
    .toMatchObject({ 'grid-template-columns': 'minmax(0, 1fr)' })
})

test('#2990 the Sketch letter-spacing label keeps a full-width metrics row', async () => {
  const container = await mount('sketch')
  const metrics = container.querySelector<HTMLElement>('.field-grid.figma-type-metrics')!
  expect(metrics).not.toBeNull()
  expect(metrics.children).toHaveLength(2)
  const letterSpacing = metrics.children[1] as HTMLElement
  expect(letterSpacing.classList.contains('letter-spacing-field-group')).toBe(true)
  expect(letterSpacing.querySelector('.number-scrub')?.textContent).toBe('字间距')
  expect(letterSpacing.querySelector<HTMLInputElement>('input[aria-label="字间距"]')!.value).toBe('1')
  expect(letterSpacing.querySelector('button[data-testid="letter-spacing-unit"]')).not.toBeNull()

  const sketchCss = sheet('./sketch-workspace.css')
  expect(declarations(sketchCss,
    '.editor-shell[data-ui-mode="sketch"] .inspector .field-grid.figma-type-metrics'))
    .toMatchObject({ 'grid-template-columns': 'minmax(0, 1fr)' })
  // The Figma row already used the full inspector width; the fix keeps parity.
  expect(declarations(sheet('./figma-editor-workspace.css'),
    '.editor-shell[data-ui-mode="figma"] .inspector .field-grid.figma-type-metrics'))
    .toMatchObject({ 'grid-template-columns': 'minmax(0, 1fr)' })
})
