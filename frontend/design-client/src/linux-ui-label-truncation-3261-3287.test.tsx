// @vitest-environment jsdom
// Regression contract for the Linux Sketch/Figma label-truncation batch
// (#3261 #3263 #3265 #3269 #3282 #3283 #3284 #3286 #3287). These assertions
// pin the DOM structure and CSS cascade only; they do not measure pixels or
// replace a Linux Electron GUI run.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import postcss from 'postcss'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { DocumentHistoryDialog } from './DocumentHistoryDialog'
import { Editor } from './engine'
import { ExportPanel } from './ExportPanel'
import { FontManagementPanel } from './FontManagementPanel'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayoutGrid, node, paint, stroke } from './model'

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

let root: Root | undefined
let editor: Editor | undefined
let host: HTMLDivElement | undefined

function mount() {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  return host
}

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

test('#3261 the detach checkbox and its caption share one flex line', () => {
  const rootCss = css('./styles.css')
  expect(declarations(rootCss, '.font-management-panel > label:has(> input[type="checkbox"])'))
    .toMatchObject({ display: 'flex', 'align-items': 'center', gap: '6px' })
  expect(declarations(rootCss, '.font-management-panel > label > input[type="checkbox"]'))
    .toMatchObject({ width: 'auto', margin: '0', flex: 'none' })
  expect(source('./FontManagementPanel.tsx')).toContain('{tr("转为本地文字样式")}')
})

test('#3261 rendered font-management panel keeps the checkbox inside its labelled row', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  editor = new Editor(blank('3261 fonts'))
  const element = mount()
  await act(async () => {
    root!.render(<div className="remote-modal"><FontManagementPanel editor={editor!} ids={[]} /></div>)
  })
  const panel = element.querySelector('.font-management-panel')!
  expect(panel).not.toBeNull()
  const label = [...panel.querySelectorAll('label')].find(item => item.textContent?.includes('转为本地文字样式'))!
  expect(label).toBeDefined()
  const checkbox = label.querySelector<HTMLInputElement>('input[type="checkbox"]')!
  expect(checkbox).not.toBeNull()
  expect(checkbox.parentElement).toBe(label)
})

test('#3263 the version line stays whole and the action row wraps instead', () => {
  const modal = css('./modal-system.css')
  expect(declarations(modal, '.local-file-row.history-version-entry')).toMatchObject({ 'flex-wrap': 'wrap', gap: '6px' })
  expect(declarations(modal, '.history-version-entry .history-version-main')).toMatchObject({ flex: '1 1 180px', 'min-width': '180px' })
  expect(declarations(modal, '.history-version-entry .history-version-line')).toMatchObject({
    'min-width': '0',
    overflow: 'hidden',
    'text-overflow': 'ellipsis',
    'white-space': 'nowrap',
  })
  const component = source('./DocumentHistoryDialog.tsx')
  expect(component).toContain('history-version-entry')
  expect(component).toContain('history-version-line')
})

test('#3263 rendered history dialog marks its version line for single-line layout', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  if (!globalThis.ResizeObserver) {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  }
  const historyApi = await import('./document-history')
  vi.spyOn(historyApi, 'createDocumentHistory').mockReturnValue({
    route: 'browser',
    list: async () => ({ entries: [{ revision: 1, createdAt: Date.UTC(2026, 11, 15, 4, 9, 55) }], hasMore: false }),
    load: async () => null,
    restore: async () => null,
  } as never)
  const element = mount()
  await act(async () => {
    root!.render(<DocumentHistoryDialog documentId="doc-3263" documentName="历史版本" unsaved={false}
      onLocalAdopt={() => true} onClose={() => {}} />)
  })
  await act(async () => { await Promise.resolve() })
  const line = element.querySelector<HTMLElement>('.history-version-line')
  expect(line).not.toBeNull()
  expect(line!.textContent).toContain('版本 1')
  expect(line!.closest('.history-version-entry')).not.toBeNull()
  expect(line!.closest('.history-version-main')).not.toBeNull()
})

test('#3265 export artboard sizes keep their own single-line column', () => {
  const modal = css('./modal-system.css')
  expect(declarations(modal, '.export-artboard-grid small')).toMatchObject({
    flex: 'none',
    'white-space': 'nowrap',
    'margin-left': 'auto',
  })
  expect(source('./ExportPanel.tsx')).toContain('<small>{Math.round(board.width)} × {Math.round(board.height)}</small>')
})

test('#3269 Sketch layout-grid fields get the full inspector row', () => {
  const sketch = css('./sketch-workspace.css')
  expect(declarations(sketch, '.editor-shell[data-ui-mode="sketch"] .inspector .layout-grid-editor .field-grid'))
    .toMatchObject({ 'grid-template-columns': 'minmax(0, 1fr)' })
})

test('#3269 rendered Sketch layout-grid editor uses the single-column field grid', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  editor = new Editor(blank('3269 layout grid'))
  const frame = node('frame', 0, 0, 320, 200)
  frame.name = '01_Dashboard'
  frame.layoutGrids = [{ ...defaultLayoutGrid(), axis: 'column', count: 0, sectionSize: 300, opacity: 0.5 }]
  editor.state.doc.nodes[frame.id] = frame
  editor.state.doc.pages[0].children = [frame.id]
  editor.select([frame.id])
  const element = mount()
  await act(async () => { root!.render(<Inspector editor={editor!} />) })
  const fieldset = element.querySelector('.layout-grid-editor')
  expect(fieldset).not.toBeNull()
  expect(fieldset!.querySelector('.field-grid')).not.toBeNull()
  expect(element.querySelector('input[aria-label="数量（0 为自动）"]')).not.toBeNull()
  expect(element.querySelector('input[aria-label="区块尺寸"]')).not.toBeNull()
  expect(element.querySelector('input[aria-label="不透明度 %"]')).not.toBeNull()
})

test('#3282 the zh-CN export selection scope names a 画框, not an English Frame', () => {
  const panel = source('./ExportPanel.tsx')
  expect(panel).toContain("tx('选中图层 / 画框', 'Selection')")
  expect(panel).not.toContain('选中图层 / Frame')
})

test('#3282 rendered zh-CN export panel shows the localized selection scope', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const doc = blank('3282 export')
  const shape = node('rectangle', 10, 20, 80, 60)
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  editor = new Editor(doc)
  editor.select([shape.id])
  const element = mount()
  await act(async () => { root!.render(<ExportPanel editor={editor!} onClose={() => {}} />) })
  const label = [...element.querySelectorAll('label')].find(item => item.textContent?.includes('选中图层 / 画框'))
  expect(label).toBeDefined()
  expect(element.textContent).not.toContain('选中图层 / Frame')
})

test('#3283 Figma inline solid paint rows span the inspector and show complete sRGB values', () => {
  const figma = css('./figma-editor-workspace.css')
  expect(declarations(figma, '.figma-paint-item:has(> .paint-editor > .paint-color-row[data-inline-solid])'))
    .toMatchObject({ 'grid-template-columns': 'minmax(0, 1fr)' })
  expect(declarations(figma, '.figma-paint-item > .paint-editor > .paint-color-row[data-inline-solid]'))
    .toMatchObject({ 'grid-column': '1 / -1', 'grid-row': 'auto' })
  expect(declarations(figma, '.figma-paint-item:has(.paint-color-row[data-inline-solid]) > .figma-paint-row-actions'))
    .toMatchObject({ 'grid-column': '1 / -1', 'grid-row': 'auto', 'justify-self': 'end', order: '1' })
  expect(declarations(figma, '.figma-paint-item:has(.paint-color-row[data-inline-solid]) > .paint-editor > .paint-options'))
    .toMatchObject({ order: '2' })
  expect(declarations(figma, '.editor-shell[data-ui-mode="figma"] .paint-color-row[data-inline-solid]'))
    .toMatchObject({ 'grid-template-columns': 'auto minmax(0, 1fr) 52px', gap: '2px', 'padding-inline': '3px' })
  expect(declarations(figma, '.editor-shell[data-ui-mode="figma"] .paint-color-row[data-inline-solid] .paint-inline-alpha'))
    .toMatchObject({ 'max-width': 'none', 'padding-inline-start': '1px' })
  expect(declarations(figma, '.editor-shell[data-ui-mode="figma"] .paint-color-row[data-inline-solid] input'))
    .toMatchObject({ 'padding-inline': '2px' })
  expect(declarations(figma, '.editor-shell[data-ui-mode="figma"] .paint-color-row[data-inline-solid] .color-input'))
    .toMatchObject({ gap: '2px' })
})

test('#3283/#3287 rendered Figma inspector keeps wide-gamut paint and selection values complete', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const doc = blank('3283 wide gamut')
  const frame = node('frame', 0, 0, 200, 140)
  frame.fills = []
  const shape = node('rectangle', 20, 30, 100, 60)
  shape.fills = [paint('color(srgb 1 0.541 0.282 / 0.8)')]
  const border = stroke('#8291A9')
  border.paint.color = 'color(srgb 1 0.541 0.282 / 0.8)'
  border.paint.opacity = 0.5308
  shape.strokes = [border]
  frame.children = [shape.id]
  doc.nodes[frame.id] = frame
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [frame.id]
  editor = new Editor(doc)
  editor.select([shape.id])
  const element = mount()
  await act(async () => { root!.render(<Inspector editor={editor!} />) })
  expect(element.querySelector<HTMLInputElement>('.paint-inline-color')?.value).toBe('1 0.541 0.282')
  expect(element.querySelector<HTMLInputElement>('input[aria-label="描边不透明度"]')?.value).toBe('53.08')
  await act(async () => { editor!.select([frame.id]) })
  const selectionReadout = [...element.querySelectorAll<HTMLInputElement>('.selection-color-row input.color-readout')]
    .find(input => input.value === '1 0.541 0.282')
  expect(selectionReadout).toBeDefined()
})

test('#3287 Figma selection-color controls compact around long sRGB readouts', () => {
  const figma = css('./figma-editor-workspace.css')
  expect(declarations(figma, '.editor-shell[data-ui-mode="figma"] .selection-color-row')).toMatchObject({ gap: '2px' })
  expect(declarations(figma, '.editor-shell[data-ui-mode="figma"] .selection-color-row .color-input > button'))
    .toMatchObject({ flex: 'none', width: '21px' })
  expect(declarations(figma, '.editor-shell[data-ui-mode="figma"] .selection-color-row .color-gamut-badge'))
    .toMatchObject({ 'padding-inline': '2px' })
  expect(declarations(figma, '.editor-shell[data-ui-mode="figma"] .selection-color-row input.color-readout'))
    .toMatchObject({ 'padding-inline': '4px', 'min-width': '96px', 'font-size': '11px', 'letter-spacing': 'normal' })
})

test('#3284 Sketch export actions wrap instead of shrinking the preset label', () => {
  const sketch = css('./sketch-workspace.css')
  expect(declarations(sketch, '.editor-shell[data-ui-mode="sketch"] .node-export-title-actions'))
    .toMatchObject({ 'flex-wrap': 'wrap' })
  expect(declarations(sketch, '.editor-shell[data-ui-mode="sketch"] .node-export-title-actions select'))
    .toMatchObject({ flex: '0 1 auto', width: 'auto' })
  expect(source('./NodeExportPanel.tsx')).toContain("en ? 'Presets…' : '预设…'")
})
