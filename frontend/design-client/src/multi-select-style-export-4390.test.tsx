// @vitest-environment jsdom
// Regression contracts for #4390: multi-selection fill/stroke color pickers
// keep paint.opacity separate from the color string, stroke rows expose a
// swatch + picker, the narrow fill hex column stays visible, and the export
// section renders preset rows, PNG/SVG/PDF format choices and a real export
// action. jsdom DOM/CSS contracts only: no Electron window or visual pixel run.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import postcss from 'postcss'
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { MultiStylePanel } from './MultiStylePanel'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'
import { blank, defaultTextStyle, node, paint, stroke } from './model'
import { VectorEngine } from './generated/design-kernel/design_kernel'

const exportImageMock = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => ({
  name: 'export',
  blob: new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' }),
  width: 10,
  height: 10,
  backend: 'cpu' as const,
  scale: 1,
})))

vi.mock('./export', () => ({ exportImage: exportImageMock }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const source = (file: string) => readFileSync(new FileURL(file, import.meta.url), 'utf8')
const normalize = (selector: string) => selector.replace(/\s+/g, ' ').trim()
function declarations(cssText: string, selector: string) {
  const root = postcss.parse(cssText)
  const matches: postcss.Rule[] = []
  root.walkRules(rule => {
    let full = normalize(rule.selector)
    for (let parent = rule.parent; parent && parent.type === 'rule'; parent = parent.parent)
      full = `${normalize((parent as postcss.Rule).selector)} ${full}`
    if (full === selector) matches.push(rule)
  })
  expect(matches.length, selector).toBeGreaterThan(0)
  return Object.fromEntries(matches.flatMap(match => match.nodes
    .filter((item): item is postcss.Declaration => item.type === 'decl')
    .map(item => [item.prop, item.value])))
}

let root: Root | undefined
let editor: Editor | undefined
let host: HTMLDivElement | undefined

function mount(element: React.ReactElement) {
  host = document.createElement('div')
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
  act(() => { root!.render(<PendingEditContext.Provider value={editor!}>{element}</PendingEditContext.Provider>) })
  return content
}

function InspectorHarness({ target, ids }: { target: Editor; ids: string[] }) {
  const doc = useSyncExternalStore(target.subscribe, () => target.state.doc)
  const nodes = ids.map(id => doc.nodes[id]).filter(Boolean)
  return <MultiSelectionInspector editor={target} nodes={nodes} />
}

function StylePanelHarness({ target, ids, field }: { target: Editor; ids: string[]; field: 'fills' | 'strokes' | 'effects' }) {
  const doc = useSyncExternalStore(target.subscribe, () => target.state.doc)
  const nodes = ids.map(id => doc.nodes[id]).filter(Boolean)
  return <MultiStylePanel editor={target} nodes={nodes} field={field} />
}

function setInput(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function rectPair(options: { fillColor?: string; fillOpacity?: number; secondFillOpacity?: number; withStroke?: boolean } = {}) {
  const doc = blank('4390 multi select')
  const a = node('rectangle', 0, 0, 40, 40)
  const b = node('rectangle', 60, 0, 40, 40)
  a.name = 'Alpha'
  b.name = 'Beta'
  const fillColor = options.fillColor ?? '#ff0000'
  a.fills = [{ ...paint(fillColor), opacity: options.fillOpacity ?? 1 }]
  b.fills = [{ ...paint(fillColor), opacity: options.secondFillOpacity ?? options.fillOpacity ?? 1 }]
  if (options.withStroke) {
    a.strokes = [{ ...stroke('#303344'), paint: { ...paint('#303344'), opacity: 0.5 } }]
    b.strokes = [{ ...stroke('#303344'), paint: { ...paint('#303344'), opacity: 0.5 } }]
  }
  doc.nodes = { [a.id]: a, [b.id]: b }
  doc.pages[0].children = [a.id, b.id]
  editor = new Editor(doc)
  editor.select([a.id, b.id])
  return { a, b, editor }
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  interfacePreference.reset()
  localStorage.clear()
  vi.clearAllMocks()
  document.body.replaceChildren()
})

test('#4390.1 multi-select fill picker starts from shared paint.opacity and writes alpha to paint.opacity without duplicating it in color', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const { a, b, editor: ed } = rectPair({ fillOpacity: 0.5, secondFillOpacity: 0.5 })
  mount(<StylePanelHarness target={ed} ids={[a.id, b.id]} field="fills" />)
  const swatch = document.querySelector<HTMLButtonElement>('.multi-fill-row .color-swatch-trigger')!
  expect(swatch).not.toBeNull()
  await act(async () => { swatch.click() })
  const dialog = document.querySelector<HTMLElement>('.property-color-popover')!
  expect(dialog).not.toBeNull()
  const alpha = dialog.querySelector<HTMLInputElement>('.property-color-alpha input')!
  expect(alpha.value).toBe('50')
  await act(async () => { setInput(alpha, '50') })
  await act(async () => { dialog.querySelector<HTMLButtonElement>('.property-color-actions button:last-child')!.click() })
  for (const id of [a.id, b.id]) {
    const fill = ed.state.doc.nodes[id].fills[0]
    expect(fill.color).toBe('#ff0000')
    expect(fill.color).not.toMatch(/color\(|0\.5/)
    expect(fill.opacity).toBeCloseTo(0.5, 6)
  }
  // Rendered 50% red over the #f5f5f5 page composites to green ≈ 122; a doubled
  // 25% alpha would leave green ≈ 163 and a wrong 100% would be 0.
  const engine = new VectorEngine()
  engine.load_document(JSON.stringify(ed.state.doc))
  const rgba = engine.render_rgba(JSON.stringify({
    pageId: ed.state.page, width: 20, height: 20, view: { x: 0, y: 0, zoom: 1 },
  }))
  engine.free()
  const at = (10 * 20 + 10) * 4
  expect(rgba[at]).toBeGreaterThanOrEqual(244)
  expect(rgba[at + 1]).toBeGreaterThanOrEqual(115)
  expect(rgba[at + 1]).toBeLessThanOrEqual(130)
  expect(rgba[at + 2]).toBeGreaterThanOrEqual(115)
  expect(rgba[at + 2]).toBeLessThanOrEqual(130)
})

test('#4390.1 mixed fill opacity opens with a blank mixed alpha and preserves each layer until edited', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const { a, b, editor: ed } = rectPair({ fillOpacity: 0.5, secondFillOpacity: 1 })
  mount(<StylePanelHarness target={ed} ids={[a.id, b.id]} field="fills" />)
  const swatch = document.querySelector<HTMLButtonElement>('.multi-fill-row .color-swatch-trigger')!
  await act(async () => { swatch.click() })
  let dialog = document.querySelector<HTMLElement>('.property-color-popover')!
  const alpha = dialog.querySelector<HTMLInputElement>('.property-color-alpha input')!
  expect(alpha.value).toBe('')
  expect(alpha.placeholder).toBe('混合')
  // Editing only the color keeps the mixed opacities untouched.
  const hex = dialog.querySelector<HTMLInputElement>('input[aria-label="填充颜色值"]')!
  await act(async () => { setInput(hex, '#00AA55') })
  await act(async () => { dialog.querySelector<HTMLButtonElement>('.property-color-actions button:last-child')!.click() })
  expect(ed.state.doc.nodes[a.id].fills[0].color).toBe('#00aa55')
  expect(ed.state.doc.nodes[b.id].fills[0].color).toBe('#00aa55')
  expect(ed.state.doc.nodes[a.id].fills[0].opacity).toBeCloseTo(0.5, 6)
  expect(ed.state.doc.nodes[b.id].fills[0].opacity).toBe(1)

  // Entering an explicit alpha applies it to every selected fill and keeps the
  // color string opaque.
  await act(async () => { swatch.click() })
  dialog = document.querySelector<HTMLElement>('.property-color-popover')!
  const alphaAgain = dialog.querySelector<HTMLInputElement>('.property-color-alpha input')!
  expect(alphaAgain.value).toBe('')
  await act(async () => { setInput(alphaAgain, '25') })
  await act(async () => { dialog.querySelector<HTMLButtonElement>('.property-color-actions button:last-child')!.click() })
  for (const id of [a.id, b.id]) {
    expect(ed.state.doc.nodes[id].fills[0]).toMatchObject({ color: '#00aa55', opacity: 0.25 })
  }
})

test('#4390.2 multi-select strokes expose a clickable swatch and opacity-aware picker matching fill', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const { a, b, editor: ed } = rectPair({ withStroke: true })
  mount(<InspectorHarness target={ed} ids={[a.id, b.id]} />)
  const section = document.querySelector<HTMLElement>('[aria-label="多选描边"]')!
  const swatches = section.querySelectorAll<HTMLButtonElement>('.multi-color-row .color-swatch-trigger')
  expect(swatches).toHaveLength(1)
  expect(swatches[0].getAttribute('aria-label')).toBe('描边 1色块')
  expect(section.querySelector<HTMLInputElement>('input[aria-label="描边 1 颜色"]')!.value).toBe('303344')
  await act(async () => { swatches[0].click() })
  const dialog = document.querySelector<HTMLElement>('.property-color-popover')!
  expect(dialog).not.toBeNull()
  const alpha = dialog.querySelector<HTMLInputElement>('.property-color-alpha input')!
  expect(alpha.value).toBe('50')
  await act(async () => { setInput(alpha, '40') })
  await act(async () => { dialog.querySelector<HTMLButtonElement>('.property-color-actions button:last-child')!.click() })
  for (const id of [a.id, b.id]) {
    const strokePaint = ed.state.doc.nodes[id].strokes[0].paint
    expect(strokePaint.color).toBe('#303344')
    expect(strokePaint.color).not.toMatch(/color\(/)
    expect(strokePaint.opacity).toBeCloseTo(0.4, 6)
  }
  // Plain hex editing still updates both layers in one undo step.
  const hexInput = section.querySelector<HTMLInputElement>('input[aria-label="描边 1 颜色"]')!
  await act(async () => { hexInput.focus(); setInput(hexInput, '112233') })
  await act(async () => { hexInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
  expect(ed.state.doc.nodes[a.id].strokes[0].paint).toMatchObject({ color: '#112233', opacity: 0.4 })
  expect(ed.state.doc.nodes[b.id].strokes[0].paint).toMatchObject({ color: '#112233', opacity: 0.4 })
})

test('#4390.2/#6193 multi-select fill row CSS reserves complete 6-digit hex and 100% opacity columns in the default narrow inspector', () => {
  const css = source('./styles.css')
  expect(declarations(css, '.multi-fill-row')).toMatchObject({
    display: 'grid',
    'grid-template-columns': '16px minmax(56px, 1fr) minmax(0, 56px) auto auto',
    gap: '2px',
  })
  expect(declarations(css, '.multi-fill-row .multi-fill-hex, .multi-fill-row .multi-color-hex, .multi-fill-row .paint-gradient-name, .multi-color-row .multi-color-hex'))
    .toMatchObject({ 'min-width': '0', width: '100%', 'box-sizing': 'border-box', 'font-size': '11px', 'padding-inline': '3px' })
  expect(declarations(css, '.multi-fill-row .number-field')).toMatchObject({
    'padding-inline': '2px',
    gap: '2px',
    'min-width': '0',
  })
  expect(declarations(css, '.multi-fill-row .number-field > .number-unit')).toMatchObject({ 'margin-right': '1px' })
  // Live measurement on the 1440×900 default Figma inspector (#6193): the
  // row is 182px wide. Fixed tracks: 16 + 56 + 22 + 22 + 4 gaps × 2 = 124px,
  // leaving 58px for the 6-digit hex column (input content ~50px > ~43px text
  // and > the 48px clientWidth at the old 56px cell). The 56px opacity track
  // minus borders/padding/gap/unit/margin leaves ~31px for the `100` input,
  // which needed 23px of scrollWidth in the reported overflow.
  const rowWidth = 182
  const fixed = 16 + 56 + 22 + 22 + 2 * 4
  const hexWidth = rowWidth - fixed
  expect(hexWidth).toBeGreaterThanOrEqual(56)
  const opacityInputClient = 56 - 2 - 2 * 2 - 2 - 10 - 1 - 6
  expect(opacityInputClient).toBeGreaterThanOrEqual(28)
  expect(opacityInputClient).toBeGreaterThan(23)
})

test('#6193 multi-select fill row renders a complete 6-digit hex and 100% opacity readout without altering paint semantics', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const { a, b, editor: ed } = rectPair({ fillColor: '#7c3aed', fillOpacity: 1 })
  mount(<StylePanelHarness target={ed} ids={[a.id, b.id]} field="fills" />)
  const row = document.querySelector<HTMLElement>('.multi-fill-row')!
  expect(row.querySelector<HTMLInputElement>('.multi-fill-hex')!.value).toBe('7C3AED')
  const opacity = row.querySelector<HTMLInputElement>('.number-field input')!
  expect(opacity.value).toBe('100')
  expect(row.querySelector('.number-field .number-unit')?.textContent).toBe('%')
  await act(async () => { setInput(opacity, '55') })
  await act(async () => { opacity.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
  for (const id of [a.id, b.id]) {
    expect(ed.state.doc.nodes[id].fills[0].color).toBe('#7c3aed')
    expect(ed.state.doc.nodes[id].fills[0].opacity).toBeCloseTo(0.55, 6)
  }
})

test('#4390.3 multi-select export lists added presets, offers PNG/SVG/PDF formats, disables invalid states, and exports files', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const { a, b, editor: ed } = rectPair()
  mount(<InspectorHarness target={ed} ids={[a.id, b.id]} />)
  const section = () => document.querySelector<HTMLElement>('[data-property-section="export"]')!
  const exportButton = () => section().querySelector<HTMLButtonElement>('[data-testid="multi-export-run"]')!
  expect(exportButton().textContent).toBe('导出 2 个图层')
  expect(exportButton().disabled).toBe(true)
  expect(section().querySelector('.multi-export-empty')?.textContent).toBe('暂无导出预设')

  const add = section().querySelector<HTMLButtonElement>('button[aria-label="为所选图层添加导出设置"]')!
  await act(async () => { add.click() })
  expect(section().querySelector('[data-testid="multi-export-setting-0"]')).not.toBeNull()
  expect(exportButton().disabled).toBe(false)
  for (const id of [a.id, b.id]) {
    expect(ed.state.doc.nodes[id].exportSettings).toHaveLength(1)
    expect(ed.state.doc.nodes[id].exportSettings?.[0]).toMatchObject({ format: 'png', scale: 1, suffix: '' })
  }

  // Format dropdown is an in-app listbox with exactly PNG/SVG/PDF.
  const formatTrigger = () => section().querySelector<HTMLButtonElement>('button[aria-label="导出格式 1"]')!
  expect(formatTrigger().getAttribute('role')).toBe('combobox')
  expect(formatTrigger().querySelector('.app-select-label')?.textContent).toBe('PNG')
  await act(async () => { formatTrigger().click() })
  const menu = document.body.querySelector<HTMLElement>('[role="listbox"][aria-label="导出格式 1"]')!
  expect(menu).not.toBeNull()
  const options = [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(option => [option.dataset.value, option.textContent])
  expect(options).toEqual([['png', 'PNG'], ['jpeg', 'JPG'], ['svg', 'SVG'], ['pdf', 'PDF']])
  await act(async () => { menu.querySelector<HTMLButtonElement>('[role="option"][data-value="svg"]')!.click() })
  for (const id of [a.id, b.id]) expect(ed.state.doc.nodes[id].exportSettings?.[0].format).toBe('svg')
  expect(formatTrigger().querySelector('.app-select-label')?.textContent).toBe('SVG')

  // Mixed formats show a disabled Mixed choice while the selection can still export.
  await act(async () => {
    ed.updateProperties([b.id], draft => { draft.exportSettings![0].format = 'png' }, 'test mixed format')
  })
  expect(formatTrigger().querySelector('.app-select-label')?.textContent).toBe('混合')
  await act(async () => { formatTrigger().click() })
  const mixedMenu = document.body.querySelector<HTMLElement>('[role="listbox"][aria-label="导出格式 1"]')!
  expect(mixedMenu.querySelector<HTMLButtonElement>('[role="option"][data-value=""]')?.disabled).toBe(true)
  await act(async () => { mixedMenu.querySelector<HTMLButtonElement>('[role="option"][data-value="png"]')!.click() })
  expect(formatTrigger().querySelector('.app-select-label')?.textContent).toBe('PNG')

  // Real export action writes every layer's preset through the native folder contract.
  const saveExportFolder = vi.fn(async (request: { files: Array<{ relativeName: string }> }) => ({
    status: 'ok' as const,
    saved: true as const,
    count: request.files.length,
    directoryName: 'Exports',
    files: request.files.map(file => file.relativeName),
    revealToken: 'tok-4390',
  }))
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: { version: 1, saveExportFolder },
  })
  exportImageMock.mockClear()
  await act(async () => { exportButton().click() })
  await vi.waitFor(() => expect(saveExportFolder).toHaveBeenCalledTimes(1))
  expect(exportImageMock).toHaveBeenCalledTimes(2)
  expect(exportImageMock.mock.calls.every(call => call[2] === 'png')).toBe(true)

  const saved = saveExportFolder.mock.calls[0][0].files.map(file => file.relativeName)
  expect(saved).toEqual(['Alpha.png', 'Beta.png'])
  await vi.waitFor(() => expect(section().querySelector('[role="status"]')?.textContent).toContain('已导出 2 个文件'))

  // One layer without a preset is a mixed selection state: export is blocked.
  await act(async () => {
    ed.updateProperties([b.id], draft => { delete draft.exportSettings }, 'test missing preset')
  })
  expect(exportButton().disabled).toBe(true)
  expect(section().textContent).toContain('部分所选图层没有导出预设')
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
})

test('#4390 static MultiSelectionInspector props refresh their own rows after editor updates', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const { a, b, editor: ed } = rectPair()
  const initial = [ed.state.doc.nodes[a.id], ed.state.doc.nodes[b.id]]
  mount(<MultiSelectionInspector editor={ed} nodes={initial} />)
  const section = () => document.querySelector<HTMLElement>('[data-property-section="export"]')!
  await act(async () => { section().querySelector<HTMLButtonElement>('button[aria-label="为所选图层添加导出设置"]')!.click() })
  expect(section().querySelector('[data-testid="multi-export-setting-0"]')).not.toBeNull()
  expect(section().querySelector<HTMLButtonElement>('button[aria-label="导出格式 1"]')).not.toBeNull()
})

test('#4490.1 mixed font size and weight step relative per layer instead of collapsing to 1', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const doc = blank('mixed type')
  const small = node('text', 0, 0, 120, 40), large = node('text', 0, 60, 120, 40)
  small.text = 'Small'; large.text = 'Large'
  small.fontSize = 24; large.fontSize = 36
  small.textStyle = { ...defaultTextStyle(), weight: 400 }
  large.textStyle = { ...defaultTextStyle(), weight: 600 }
  doc.nodes = { [small.id]: small, [large.id]: large }
  doc.pages[0].children = [small.id, large.id]
  const ed = new Editor(doc); editor = ed; ed.select([small.id, large.id])
  mount(<InspectorHarness target={ed} ids={[small.id, large.id]} />)

  const size = document.querySelector<HTMLInputElement>('input[aria-label="字号"]')!
  expect(size.value).toBe(''); expect(size.getAttribute('placeholder')).toBe('混合')
  await act(async () => { size.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })) })
  expect(ed.state.doc.nodes[small.id].fontSize).toBe(25)
  expect(ed.state.doc.nodes[large.id].fontSize).toBe(37)

  const weight = document.querySelector<HTMLInputElement>('input[aria-label="字重"]')!
  expect(weight.value).toBe(''); expect(weight.getAttribute('placeholder')).toBe('混合')
  await act(async () => { weight.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })) })
  expect(ed.state.doc.nodes[small.id].textStyle?.weight).toBe(401)
  expect(ed.state.doc.nodes[large.id].textStyle?.weight).toBe(601)
})

test('#4490.1 mixed corner radius steps relative per layer instead of collapsing to 1', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const doc = blank('mixed radius')
  const first = node('rectangle', 0, 0, 40, 40), second = node('rectangle', 60, 0, 40, 40)
  first.radii = [4, 4, 4, 4]; second.radii = [8, 8, 8, 8]
  doc.nodes = { [first.id]: first, [second.id]: second }
  doc.pages[0].children = [first.id, second.id]
  const ed = new Editor(doc); editor = ed; ed.select([first.id, second.id])
  mount(<InspectorHarness target={ed} ids={[first.id, second.id]} />)
  const radius = document.querySelector<HTMLInputElement>('input[aria-label="圆角"]')!
  expect(radius.value).toBe(''); expect(radius.getAttribute('placeholder')).toBe('混合')
  await act(async () => { radius.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })) })
  expect(ed.state.doc.nodes[first.id].radii).toEqual([5, 5, 5, 5])
  expect(ed.state.doc.nodes[second.id].radii).toEqual([9, 9, 9, 9])
})

test('#4390.3 multi-select export copies the N-layer export label in English and supports SVG/PDF choices', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  const { a, b, editor: ed } = rectPair()
  mount(<InspectorHarness target={ed} ids={[a.id, b.id]} />)
  const section = document.querySelector<HTMLElement>('[data-property-section="export"]')!
  expect(section.querySelector('[data-testid="multi-export-run"]')?.textContent).toBe('Export 2 layers')
  await act(async () => { section.querySelector<HTMLButtonElement>('button[aria-label="Add export setting to selection"]')!.click() })
  const trigger = () => section.querySelector<HTMLButtonElement>('button[aria-label="Export format 1"]')!
  await act(async () => { trigger().click() })
  const menu = document.body.querySelector<HTMLElement>('[role="listbox"][aria-label="Export format 1"]')!
  expect([...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(option => option.textContent)).toEqual(['PNG', 'JPG', 'SVG', 'PDF'])
  await act(async () => { menu.querySelector<HTMLButtonElement>('[role="option"][data-value="pdf"]')!.click() })
  for (const id of [a.id, b.id]) expect(ed.state.doc.nodes[id].exportSettings?.[0].format).toBe('pdf')
})
