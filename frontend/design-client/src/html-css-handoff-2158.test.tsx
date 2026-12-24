// @ts-expect-error jsdom is a test-only dependency
import { JSDOM } from 'jsdom'
import { readFileSync } from 'node:fs'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, defaultLayout, defaultSizing, node, paint } from './model'
import { exportDesignCode } from './automation/export'
import { formatHtmlCssSnippet, sandboxedCodePreview } from './html-handoff'
import { DevInspector } from './DevInspector'
import { ComponentPanel } from './ComponentPanel'
import { SketchComponentsView } from './SketchComponentsView'
import { canvasContextItems, canvasMenuItems } from './canvas-menu-model'
import { commandSearchEntries, filterCommandSearch } from './command-search'
import { dispatchEditorCommand } from './editor-commands'
import { interfacePreference } from './interface-preference'

function setupDom() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'https://design.invalid/',
  })
  for (const name of [
    'window',
    'document',
    'navigator',
    'HTMLElement',
    'HTMLInputElement',
    'HTMLSelectElement',
    'Node',
    'Event',
    'KeyboardEvent',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[name])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  return dom
}

afterEach(() => {
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('exportDesignCode emits modern Flexbox and CSS Grid Auto Layout semantics with honest approximate-handoff notice', () => {
  const doc = blank('FlexGridDoc')
  doc.schemaVersion = 39

  const stack = node('frame', 0, 0, 320, 120)
  stack.name = 'Card Stack'
  stack.layout = {
    ...defaultLayout(),
    mode: 'vertical',
    wrap: true,
    gap: 16,
    lineGap: 12,
    padding: [12, 16, 12, 16],
    justify: 'space-between',
    align: 'center',
    alignContent: 'space-between',
  }
  stack.sizing = { ...defaultSizing(), width: 'fixed', height: 'hug', minWidth: 200, maxWidth: 600 }
  stack.component = { variants: {}, properties: {} }

  const header = node('text', 0, 0, 288, 24)
  header.name = 'Title'
  header.text = 'Dashboard'
  header.sizing = { ...defaultSizing(), width: 'fill', height: 'hug' }

  const grid = node('frame', 0, 0, 288, 80)
  grid.name = 'Metrics Grid'
  grid.layout = {
    ...defaultLayout(),
    mode: 'grid',
    columns: 3,
    gap: 8,
    lineGap: 12,
    padding: [4, 4, 4, 4],
    gridColumns: [{ mode: 'fixed', value: 80 }, { mode: 'flex', value: 1 }, { mode: 'hug' }],
    gridRows: [{ mode: 'fixed', value: 40 }, { mode: 'flex', value: 2 }],
  }
  const cell = node('rectangle', 0, 0, 80, 40)
  cell.name = 'Metric'
  cell.fills = [paint('#2563eb')]
  cell.sizing = { ...defaultSizing(), width: 'fill', height: 'fill', columnStart: 2, columnSpan: 2, rowStart: 1, rowSpan: 1 }

  grid.children = [cell.id]
  stack.children = [header.id, grid.id]
  doc.nodes = { [stack.id]: stack, [header.id]: header, [grid.id]: grid, [cell.id]: cell }
  doc.pages[0].children = [stack.id]

  const out = exportDesignCode(doc)
  // Base .design-node rule preserved + .design-flow-item rule added
  expect(out.css).toContain('.design-node{position:absolute;left:0;top:0;transform-origin:0 0}')
  expect(out.css).toContain('.design-flow-item{position:relative;flex-shrink:0}')
  // Vertical Flex container semantics
  expect(out.css).toContain('display:flex')
  expect(out.css).toContain('flex-direction:column')
  expect(out.css).toContain('padding:12px 16px 12px 16px')
  expect(out.css).toContain('gap:16px 12px')
  expect(out.css).toContain('justify-content:space-between')
  expect(out.css).toContain('align-items:center')
  expect(out.css).toContain('align-content:space-between')
  expect(out.css).toContain('height:fit-content')
  expect(out.css).toContain('min-width:200px')
  expect(out.css).toContain('max-width:600px')
  // Cross-axis fill on vertical flow child + omitted identity transform
  const headerRuleStart = out.css.indexOf(`${out.nodeIdMap[header.id].selector}{`)
  const headerRule = out.css.slice(headerRuleStart, out.css.indexOf('}', headerRuleStart) + 1)
  expect(headerRule).toContain('width:100%')
  expect(headerRule).toContain('align-self:stretch')
  expect(headerRule).not.toContain('transform:matrix(1,0,0,1,0,0)')
  // CSS Grid container & cell semantics
  expect(out.css).toContain('display:grid')
  expect(out.css).toContain('grid-template-columns:80px minmax(0,1fr) max-content')
  expect(out.css).toContain('grid-template-rows:40px minmax(0,2fr)')
  expect(out.css).toContain('grid-column:2 / span 2')
  expect(out.css).toContain('grid-row:1 / span 1')
  expect(out.css).toContain('justify-self:stretch')
  // Semantic HTML attributes and honest approximate boundary comment
  expect(out.html).toContain('data-layout="vertical"')
  expect(out.html).toContain('data-layout="grid"')
  expect(out.html).toContain('data-component="Card Stack"')
  expect(out.html).toContain('design-flow-item')
  expect(out.html).toContain('approximate handoff HTML/CSS')

  const snippet = formatHtmlCssSnippet(out)
  expect(snippet).toContain('<style>')
  expect(snippet).toContain('<main class="design-scene">')
  expect(snippet).toContain('not pixel-exact raster export')
  const preview = sandboxedCodePreview(out)
  expect(preview).toContain('<style>')
  expect(preview).toContain("default-src 'none'")
})

test('#3302 #3303 HTML handoff notices keep CJK words on one line when possible', () => {
  const figmaCss = readFileSync(new URL('./figma-editor-workspace.css', import.meta.url), 'utf8')
  const modalCss = readFileSync(new URL('./modal-system.css', import.meta.url), 'utf8')
  expect(figmaCss).toMatch(/\.editor-shell\[data-ui-mode="figma"\] \.node-export-status\s*\{[^}]*word-break:\s*keep-all;[^}]*overflow-wrap:\s*anywhere;/)
  expect(modalCss).toMatch(/\.html-preview-note\s*\{[^}]*word-break:\s*keep-all;[^}]*overflow-wrap:\s*anywhere;/)
  const nodePanel = readFileSync(new URL('./NodeExportPanel.tsx', import.meta.url), 'utf8')
  expect(nodePanel).toContain('<p role="status" className="node-export-status">')
  const exportPanel = readFileSync(new URL('./ExportPanel.tsx', import.meta.url), 'utf8')
  expect(exportPanel).toContain('className="dialog-status-note html-preview-note"')
})

test('DevInspector exposes HTML/SCSS/CSS tabs, HTML copy, and sandboxed live preview', async () => {
  const dom = setupDom()
  const writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })

  const doc = blank('DevHtml')
  const frame = node('frame', 0, 0, 240, 80)
  frame.name = 'Toolbar'
  frame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 12 }
  const btn = node('rectangle', 0, 0, 60, 32)
  btn.fills = [paint('#007aff')]
  frame.children = [btn.id]
  doc.nodes = { [frame.id]: frame, [btn.id]: btn }
  doc.pages[0].children = [frame.id]
  const editor = new Editor(doc)
  editor.select([frame.id])

  const root = createRoot(document.getElementById('root')!)
  try {
    await act(async () => {
      root.render(
        <DevInspector editor={editor} document={editor.state.doc} page={editor.state.page} selection={[frame.id]} locale="zh-CN" />,
      )
    })

    // Choosing HTML in the unified selector generates an HTML + CSS snippet
    const langTrigger = document.querySelector<HTMLButtonElement>('[data-testid="dev-code-lang"]')!
    await act(async () => langTrigger.click())
    const htmlOption = document.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="html"]')!
    expect(htmlOption).toBeTruthy()
    await act(async () => htmlOption.click())
    await vi.waitFor(() => expect(document.querySelector('pre')?.textContent).toContain('<main class="design-scene">'))
    expect(document.querySelector('pre')?.textContent).toContain('display:flex')

    // Copy as HTML writes snippet to clipboard
    const copyHtmlBtn = [...document.querySelectorAll('button')].find(b => b.textContent === '复制为 HTML')!
    await act(async () => { copyHtmlBtn.click() })
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1))
    expect(writeText.mock.calls[0][0]).toContain('<style>')

    // Live sandboxed iframe preview toggles cleanly
    const previewBtn = [...document.querySelectorAll('button')].find(b => b.textContent === '预览 HTML')!
    await act(async () => { previewBtn.click() })
    await vi.waitFor(() => expect(document.querySelector('iframe')).toBeTruthy())
    expect(document.querySelector('iframe')?.getAttribute('sandbox')).toBe('')
  } finally {
    await act(async () => root.unmount())
    editor.dispose()
    dom.window.close()
  }
})

test('ComponentPanel, SketchComponentsView, context menus, and Command Bar expose Copy as HTML', async () => {
  const dom = setupDom()
  const writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })

  const doc = blank('CompHtml')
  const comp = node('frame', 0, 0, 160, 48)
  comp.name = 'Primary Button'
  comp.layout = { ...defaultLayout(), mode: 'horizontal', gap: 8 }
  comp.component = { variants: {}, properties: {} }
  const label = node('text', 0, 0, 80, 20)
  label.text = 'Submit'
  comp.children = [label.id]
  doc.nodes = { [comp.id]: comp, [label.id]: label }
  doc.pages[0].children = [comp.id]
  const editor = new Editor(doc)
  editor.select([comp.id])

  // Context menus (Figma & Sketch) and Command Bar include copy-as-html
  expect(canvasMenuItems(editor).some(item => item.command === 'copy-as-html')).toBe(true)
  expect(canvasContextItems(editor, { profile: 'figma-like', platform: 'mac', desktop: true }, 'figma', 'canvas').some(i => i.command === 'copy-as-html')).toBe(true)
  expect(canvasContextItems(editor, { profile: 'sketch-like', platform: 'mac', desktop: true }, 'sketch', 'layers').some(i => i.command === 'copy-as-html')).toBe(true)
  const entries = commandSearchEntries(editor, { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma', figmaDraw: false }, 'zh-CN')
  const searchHits = filterCommandSearch(entries, 'html')
  expect(searchHits.some(hit => hit.action.kind === 'command' && hit.action.command === 'copy-as-html' && !hit.disabled)).toBe(true)

  // Command dispatch copies Flex/Grid HTML+CSS to clipboard
  await dispatchEditorCommand(editor, 'copy-as-html')
  expect(writeText).toHaveBeenCalledTimes(1)
  expect(writeText.mock.calls[0][0]).toContain('display:flex')
  expect(writeText.mock.calls[0][0]).toContain('Submit')

  // Component properties stay focused on component editing; HTML delivery lives
  // in the Export/Dev panels instead of the property section.
  const root = createRoot(document.getElementById('root')!)
  try {
    await act(async () => {
      root.render(<ComponentPanel editor={editor} node={editor.state.doc.nodes[comp.id]} ids={[comp.id]} />)
    })
    expect([...document.querySelectorAll('button')].some(b => b.textContent === '复制为 HTML')).toBe(false)
    expect([...document.querySelectorAll('button')].some(b => b.textContent === '导出 HTML 包')).toBe(false)

    // SketchComponentsView symbols tab exposes HTML copy action
    const searchRef = { current: null }
    await act(async () => {
      root.render(
        <SketchComponentsView
          document={editor.state.doc}
          editor={editor}
          category="symbols"
          onCategory={() => {}}
          searchField={searchRef}
          onInsert={() => {}}
        />,
      )
    })
    const symHtmlBtn = document.querySelector<HTMLButtonElement>('button[aria-label="复制 HTML Primary Button"]')!
    expect(symHtmlBtn).toBeTruthy()
    await act(async () => { symHtmlBtn.click() })
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(2))
  } finally {
    await act(async () => root.unmount())
    editor.dispose()
    dom.window.close()
  }
})
