// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { initializePicking } from './kernel/picking'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { MultiStylePanel } from './MultiStylePanel'
import { SelectionColorsPanel } from './SelectionColorsPanel'
import { SketchFindColor } from './SketchFindColor'
import { Editor } from './engine'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'
import { blank, defaultSizing, effect, node, paint, stroke } from './model'
import { emptySystem } from './design-system'
import { defaultMeshGradient } from './mesh-gradient'
import { resizeNodeDimension, selectionMetric } from './selection-properties'
import { selectionColors, replaceSelectionColor } from './selection-colors'
import { colorPlan, documentColorChoices, replaceDocumentColors } from './sketch-find-color'
import { querySelection } from './selection-queries'

const bootstrapDom = await vi.hoisted(async () => {
  // @ts-expect-error jsdom is a test-only runtime dependency.
  const { JSDOM } = await import('jsdom')
  const initial = new JSDOM('<!doctype html><html><body></body></html>')
  for (const name of ['window', 'document', 'navigator'])
    vi.stubGlobal(name, name === 'window' ? initial.window : initial.window[name])
  return initial
})
bootstrapDom.window.close()

let dom: JSDOM | undefined
let root: Root | undefined
let editor: Editor | undefined

beforeAll(async () => {
  await initializePicking({
    wasm: readFileSync(new URL('../public/kernel/design_kernel_bg.wasm', import.meta.url)),
    font: readFileSync(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)),
  })
})

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLSelectElement', 'HTMLTextAreaElement', 'Node', 'Element', 'Event', 'MouseEvent', 'KeyboardEvent', 'localStorage',
  ])
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name as 'document'])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 1 })
  vi.stubGlobal('cancelAnimationFrame', () => {})
  interfacePreference.reset()
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  dom?.window.close()
  dom = undefined
  interfacePreference.reset()
  vi.unstubAllGlobals()
})

async function mount(element: React.ReactElement) {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(element))
  return host
}

function setInput(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

test('#2665-1 & #2665-2: non-frame component options, Sketch locked Unlock outside fieldset, and Figma HugText W/H editable', async () => {
  // 1. Non-frame multi-selection exposes Figma Create component options dropdown.
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const doc = blank('MultiInspector')
  const r1 = node('rectangle', 0, 0, 50, 50); r1.name = 'PlainRect1'
  const r2 = node('rectangle', 80, 0, 50, 50); r2.name = 'PlainRect2'
  const hugText = node('text', 160, 0, 90, 24); hugText.name = 'HugText'; hugText.text = 'Hello'
  hugText.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
  doc.nodes = { [r1.id]: r1, [r2.id]: r2, [hugText.id]: hugText }
  doc.pages[0].children = [r1.id, r2.id, hugText.id]

  editor = new Editor(doc)
  editor.select([r1.id, r2.id])
  await mount(
    <PendingEditContext.Provider value={editor}>
      <MultiSelectionInspector editor={editor} nodes={[editor.state.doc.nodes[r1.id], editor.state.doc.nodes[r2.id]]} />
    </PendingEditContext.Provider>,
  )
  const optionsBtn = document.querySelector<HTMLButtonElement>('button[aria-label="创建组件选项"]')
  expect(optionsBtn).not.toBeNull()
  expect(optionsBtn!.disabled).toBe(false)
  await act(async () => optionsBtn!.click())
  const items = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].map(b => b.textContent)
  expect(items).toContain('分别创建组件')
  expect(items).toContain('创建组件集')

  // 2. Figma multi-select containing HugText keeps W and H editable (not read-only CalculatedDimension).
  editor.select([r1.id, hugText.id])
  await act(async () => root!.render(
    <PendingEditContext.Provider value={editor!}>
      <MultiSelectionInspector editor={editor!} nodes={[editor!.state.doc.nodes[r1.id], editor!.state.doc.nodes[hugText.id]]} />
    </PendingEditContext.Provider>,
  ))
  expect(document.querySelector('.calculated-dimension')).toBeNull()
  const wInput = document.querySelector<HTMLInputElement>('input[aria-label="W"]')!
  expect(wInput.disabled).toBe(false)
  await act(async () => {
    wInput.focus()
    setInput(wInput, '120')
    wInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  expect(editor.state.doc.nodes[r1.id].width).toBe(120)
  expect(editor.state.doc.nodes[hugText.id].width).toBe(120)
  expect(editor.state.doc.nodes[hugText.id].sizing?.width).toBe('fixed')

  // 3. Sketch locked multi-select keeps Unlock Selected Layers button enabled outside disabled fieldset.
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  editor.update([r1.id, r2.id], { locked: true }, '切换锁定')
  editor.select([r1.id, r2.id])
  await act(async () => root!.render(
    <PendingEditContext.Provider value={editor!}>
      <MultiSelectionInspector editor={editor!} nodes={[editor!.state.doc.nodes[r1.id], editor!.state.doc.nodes[r2.id]]} />
    </PendingEditContext.Provider>,
  ))
  const unlockSwitch = document.querySelector<HTMLInputElement>('input[role="switch"][aria-label="所选图层锁定状态"]')!
  expect(unlockSwitch).toBeTruthy()
  expect(unlockSwitch.checked).toBe(true)
  expect(unlockSwitch.disabled).toBe(false)
  expect(unlockSwitch.matches(':disabled')).toBe(false)
  expect(document.querySelector<HTMLInputElement>('input[aria-label="W"]')!.matches(':disabled')).toBe(true)
  await act(async () => unlockSwitch.click())
  expect(editor.state.doc.nodes[r1.id].locked).toBe(false)
  expect(editor.state.doc.nodes[r2.id].locked).toBe(false)
})

test('#2665-3: 0-height line proportional scale never explodes and mixed relative opacity clamps per layer', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const doc = blank('BatchMath')
  doc.schemaVersion = 38
  const line = node('line', 0, 0, 100, 1)
  line.constrainProportions = true
  // Horizontal vector network yields exact 0-height kernelBounds (matches 100x0 line).
  line.network = {
    vertices: [{ id: 'v0', x: 0, y: 0 }, { id: 'v1', x: 100, y: 0 }],
    edges: [{ id: 'e0', from: 'v0', to: 'v1' }],
    fillRule: 'evenodd',
  }
  const plainThinLine = node('line', 0, 20, 100, 1e-10)
  plainThinLine.constrainProportions = true
  const rect = node('rectangle', 0, 40, 50, 50)
  rect.opacity = 0.8
  const rect2 = node('rectangle', 80, 40, 50, 50)
  rect2.opacity = 0.3
  doc.nodes = { [line.id]: line, [plainThinLine.id]: plainThinLine, [rect.id]: rect, [rect2.id]: rect2 }
  doc.pages[0].children = [line.id, plainThinLine.id, rect.id, rect2.id]
  editor = new Editor(doc)

  // Confirm real WASM bounds report 0 height for the horizontal line network.
  expect(selectionMetric(editor.state.doc.nodes[line.id], 'height', editor.state.doc)).toBe(0)
  // Setting H = 40 on [line(100x0, constrainProportions: true), plainThinLine(100x1e-10), rect(50x50)]
  // must not explode width to 4e13 or roll back the batch.
  editor.updateProperties([line.id, plainThinLine.id, rect.id], n => resizeNodeDimension(n, 'height', 40, editor!.state.doc), '调整高度')
  expect(editor.state.doc.nodes[rect.id].height).toBe(40)
  expect(editor.state.doc.nodes[line.id].width).toBe(100)
  expect(editor.state.doc.nodes[plainThinLine.id].width).toBe(100)
  expect(editor.state.doc.nodes[plainThinLine.id].height).toBe(40)
  expect(Number.isFinite(editor.state.doc.nodes[line.id].width)).toBe(true)

  // Mixed relative opacity +50% on [0.8, 0.3] clamps per layer to [1, 0.8].
  editor.select([rect.id, rect2.id])
  await mount(
    <PendingEditContext.Provider value={editor}>
      <MultiSelectionInspector editor={editor} nodes={[editor.state.doc.nodes[rect.id], editor.state.doc.nodes[rect2.id]]} />
    </PendingEditContext.Provider>,
  )
  const opacityInput = document.querySelector<HTMLInputElement>('input[aria-label="透明度 %"]')!
  await act(async () => {
    opacityInput.focus()
    setInput(opacityInput, '+50%')
    opacityInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  expect(editor.state.doc.nodes[rect.id].opacity).toBeCloseTo(1, 6)
  expect(editor.state.doc.nodes[rect2.id].opacity).toBeCloseTo(0.8, 6)
})

test('#2665-4: SelectionColors separates Figma color variables, skips locked children in unlocked Sketch frame, and handles mesh gradients', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const doc = blank('SelectionColors')
  const sys = emptySystem()
  sys.collections.col = { name: 'Tokens', modes: ['Default'], defaultMode: 'Default' }
  sys.activeModes.col = 'Default'
  sys.variables.varA = { name: 'Primary', collection: 'col', kind: 'color', values: { Default: '#ff0000' } }
  sys.variables.varB = { name: 'Danger', collection: 'col', kind: 'color', values: { Default: '#ff0000' } }
  doc.designSystem = sys

  const a = node('rectangle', 0, 0, 20, 20); a.fills = [paint('#ff0000')]; a.bindings = { 'fills.0.color': 'varA' }
  const b = node('rectangle', 30, 0, 20, 20); b.fills = [paint('#ff0000')]; b.bindings = { 'fills.0.color': 'varB' }
  const c = node('rectangle', 60, 0, 20, 20); c.fills = [paint('#ff0000')]
  const meshRect = node('rectangle', 90, 0, 40, 40)
  const mesh = defaultMeshGradient(2, 2)
  mesh.points[0].color = '#12ab34'
  meshRect.fills = [{ ...paint('#000000'), kind: 'mesh', mesh }]
  doc.schemaVersion = 38
  doc.nodes = { [a.id]: a, [b.id]: b, [c.id]: c, [meshRect.id]: meshRect }
  doc.pages[0].children = [a.id, b.id, c.id, meshRect.id]

  editor = new Editor(doc)
  editor.select([a.id, b.id, c.id, meshRect.id])
  await mount(
    <PendingEditContext.Provider value={editor}>
      <SelectionColorsPanel editor={editor} />
    </PendingEditContext.Provider>,
  )
  const rows = [...document.querySelectorAll<HTMLElement>('.selection-color-row')]
  const redRows = rows.filter(row => row.dataset.selectionColor === '#ff0000')
  expect(redRows).toHaveLength(3)
  expect(redRows.map(row => row.textContent).join(' ')).toContain('Tokens / Primary')
  expect(redRows.map(row => row.textContent).join(' ')).toContain('Tokens / Danger')
  // Local fill row keeps an editable color swatch trigger!
  expect(redRows.some(row => row.querySelector('.color-swatch-trigger') !== null)).toBe(true)
  // Mesh gradient point color is collected and replaceable.
  expect(selectionColors(editor.state.doc, [meshRect.id], true).some(g => g.color === '#12ab34')).toBe(true)
  const meshGroup = selectionColors(editor.state.doc, [meshRect.id], true).find(g => g.color === '#12ab34')!
  editor.updateProperties([meshRect.id], n => replaceSelectionColor(n, meshGroup.uses, '#abcdef'), '替换网格点颜色')
  expect(editor.state.doc.nodes[meshRect.id].fills[0].mesh?.points[0].color).toBe('#abcdef')

  // Sketch unlocked frame with 1 locked child + 1 unlocked child: editing selection color updates unlocked child cleanly.
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const skDoc = blank('SketchUnlockedParent')
  const parent = node('frame', 0, 0, 200, 200); parent.fills = []
  const unlockedChild = node('rectangle', 10, 10, 40, 40); unlockedChild.fills = [paint('#336699')]
  const lockedChild = node('rectangle', 60, 10, 40, 40); lockedChild.fills = [paint('#336699')]; lockedChild.locked = true
  parent.children = [unlockedChild.id, lockedChild.id]
  skDoc.nodes = { [parent.id]: parent, [unlockedChild.id]: unlockedChild, [lockedChild.id]: lockedChild }
  skDoc.pages[0].children = [parent.id]
  await act(async () => {
    editor!.load(skDoc)
    editor!.select([parent.id])
    root!.render(
      <PendingEditContext.Provider value={editor!}>
        <SelectionColorsPanel editor={editor!} />
      </PendingEditContext.Provider>,
    )
  })
  const colorTrigger = document.querySelector<HTMLButtonElement>('.selection-color-row .color-swatch-trigger')!
  await act(async () => { colorTrigger.click() })
  const hexInput = document.querySelector<HTMLInputElement>('.property-color-popover input[aria-label="填充颜色值"]')!
  await act(async () => {
    setInput(hexInput, '#00aa55')
  })
  await act(async () => {
    hexInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  expect(editor.state.doc.nodes[unlockedChild.id].fills[0].color).toBe('#00aa55')
  expect(editor.state.doc.nodes[lockedChild.id].fills[0].color).toBe('#336699')
})

test('#2665-4b: MultiStylePanel accepts Display P3 wide-gamut colors and never paints groups', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const doc = blank('P3MultiStyle')
  doc.schemaVersion = 38
  delete doc.rasterProfile
  doc.colorManagement = { documentSpace: 'display-p3', referenceWhiteNits: 203, peakLuminanceNits: 1000, compositingSpace: 'display-p3' }
  const grp = node('group', 0, 0, 100, 100)
  const r1 = node('rectangle', 0, 0, 40, 40); r1.fills = [paint('#112233')]; r1.strokes = [stroke('#445566')]; r1.effects = [effect('shadow')]
  const r2 = node('rectangle', 60, 0, 40, 40); r2.fills = [paint('#112233')]; r2.strokes = [stroke('#445566')]; r2.effects = [effect('shadow')]
  doc.nodes = { [grp.id]: grp, [r1.id]: r1, [r2.id]: r2 }
  doc.pages[0].children = [grp.id, r1.id, r2.id]
  editor = new Editor(doc)

  // Heterogeneous [group, rect]: + Add Fill must NOT write fills onto group.
  await mount(
    <PendingEditContext.Provider value={editor}>
      <MultiStylePanel editor={editor} nodes={[editor.state.doc.nodes[grp.id], editor.state.doc.nodes[r1.id]]} field="fills" />
    </PendingEditContext.Provider>,
  )
  const addFillBtn = document.querySelector<HTMLButtonElement>('button[aria-label="批量添加填充"]')!
  await act(async () => addFillBtn.click())
  expect(editor.state.doc.nodes[grp.id].fills).toHaveLength(0)
  expect(editor.state.doc.nodes[r1.id].fills).toHaveLength(2)

  // Display P3 stroke color accepted in MultiStylePanel.
  await act(async () => root!.render(
    <PendingEditContext.Provider value={editor!}>
      <MultiStylePanel editor={editor!} nodes={[editor!.state.doc.nodes[r1.id], editor!.state.doc.nodes[r2.id]]} field="strokes" />
    </PendingEditContext.Provider>,
  ))
  const strokeColorInput = document.querySelector<HTMLInputElement>('input[aria-label="描边 1 颜色"]')!
  await act(async () => {
    strokeColorInput.focus()
    setInput(strokeColorInput, 'color(display-p3 1 0 0)')
    strokeColorInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  expect(editor.state.doc.nodes[r1.id].strokes[0].paint.color).toBe('color(display-p3 1 0 0)')
  expect(editor.state.doc.nodes[r2.id].strokes[0].paint.color).toBe('color(display-p3 1 0 0)')
})

test('#2665-5: Select Same Font/Fill, mesh in Sketch Find Color, and SketchFindColor UI defaults/dropdown/variable switch', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('QueriesAndFindColor')
  doc.schemaVersion = 38
  const fontBase64 = readFileSync(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)).toString('base64')
  doc.fonts = { Inter: { family: 'Inter', data: fontBase64 } }
  const sys = emptySystem()
  sys.collections.col = { name: 'Brand', modes: ['Default'], defaultMode: 'Default' }
  sys.activeModes.col = 'Default'
  sys.variables.v1 = { name: 'Red', collection: 'col', kind: 'color', values: { Default: '#ff0000' } }
  sys.variables.v2 = { name: 'Green', collection: 'col', kind: 'color', values: { Default: '#00ff00' } }
  doc.designSystem = sys

  // Select Same Font: color-only textRun inherits textStyle fontId/weight/italic.
  const t1 = node('text', 0, 0, 80, 20); t1.text = 'Hello'; t1.textStyle = { ...t1.textStyle!, fontId: 'Inter', weight: 700, italic: true }
  const t2 = node('text', 0, 30, 80, 20); t2.text = 'World'; t2.textStyle = { ...t2.textStyle!, fontId: 'Inter', weight: 700, italic: true }
  t2.textRuns = [{ start: 0, end: 3, color: '#ff0000' }]

  // Select Same Fill: case-insensitive hex, and variable binding isolation.
  const fLower = node('rectangle', 100, 0, 20, 20); fLower.fills = [{ ...paint('#ff0000'), opacity: 0.5 }]
  const fUpper = node('rectangle', 130, 0, 20, 20); fUpper.fills = [{ ...paint('#FF0000'), opacity: 0.5 }]
  const fBound = node('rectangle', 160, 0, 20, 20); fBound.fills = [{ ...paint('#ff0000'), opacity: 0.5 }]; fBound.bindings = { 'fills.0.color': 'v1' }

  // Mesh gradient in Sketch Find and Replace Color.
  const meshRect = node('rectangle', 200, 0, 40, 40)
  const mesh = defaultMeshGradient(2, 2)
  mesh.points[1].color = '#ab12cd'
  meshRect.fills = [{ ...paint('#000000'), kind: 'mesh', mesh }]

  doc.nodes = Object.fromEntries([t1, t2, fLower, fUpper, fBound, meshRect].map(n => [n.id, n]))
  doc.pages[0].children = [t1.id, t2.id, fLower.id, fUpper.id, fBound.id, meshRect.id]

  expect(querySelection(doc, doc.pages[0].id, [t1.id], 'font')).toEqual([t1.id, t2.id])
  expect(querySelection(doc, doc.pages[0].id, [fLower.id], 'fill')).toEqual([fLower.id, fUpper.id])
  expect(querySelection(doc, doc.pages[0].id, [fBound.id], 'fill')).toEqual([fBound.id])

  // Mesh color discovered and replaceable in sketch-find-color.
  expect(documentColorChoices(doc).some(c => c.color === '#ab12cd')).toBe(true)
  const plan = colorPlan(doc, {
    find: { color: '#ab12cd', opacity: 1 },
    replace: { color: '#112233', opacity: 1 },
    allOpacities: false,
    preserveOpacity: false,
  })
  expect(plan.changes).toHaveLength(1)
  editor = new Editor(doc)
  expect(replaceDocumentColors(editor, editor.state.doc, {
    find: { color: '#ab12cd', opacity: 1 },
    replace: { color: '#112233', opacity: 1 },
    allOpacities: false,
    preserveOpacity: false,
  })).toBe(true)
  expect(editor.state.doc.nodes[meshRect.id].fills[0].mesh?.points[1].color).toBe('#112233')

  // SketchFindColor UI: semi-transparent layer defaults to 50%, uppercase #FF0000 matches document color,
  // and switching variable replaces stale draft.value inside the unified swatch popover.
  editor.select([fUpper.id])
  await mount(<SketchFindColor editor={editor} doc={editor.state.doc} close={() => {}} />)
  const findTrigger = () => document.querySelector<HTMLButtonElement>('[data-testid="sketch-find-color-trigger"]')!
  const replaceTrigger = () => document.querySelector<HTMLButtonElement>('[data-testid="sketch-replace-color-trigger"]')!
  await act(async () => { findTrigger().click() })
  const findOpacity = document.querySelector<HTMLInputElement>('input[aria-label="Find opacity"]')!
  expect(findOpacity.value).toBe('50')
  const findDocList = document.querySelector<HTMLElement>('[data-testid="sketch-find-document-color-menu"]')!
  expect(findDocList.querySelector('[role="option"][aria-selected="true"]')?.textContent).toBe('#ff0000')

  await act(async () => { replaceTrigger().click() })
  const replaceColorInput = document.querySelector<HTMLInputElement>('input[aria-label="Replace with color"]')!
  await act(async () => {
    setInput(replaceColorInput, '#0000ff')
  })
  const status = document.querySelector<HTMLElement>('[role="status"]')!
  expect(status.textContent).toContain('Change 2 matches')

  // Switching Find variable from none -> v2 (#00ff00) -> none must NOT snap back to stale #FF0000.
  await act(async () => { findTrigger().click() })
  const varMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="Find variable"]')!
  expect(varMenu).not.toBeNull()
  await act(async () => { varMenu.querySelector<HTMLButtonElement>('[data-value="v2"]')!.click() })
  await act(async () => { findTrigger().click() })
  expect(document.querySelector<HTMLInputElement>('input[aria-label="Find color"]')!.value).toBe('#00ff00')
  const reopenVarMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="Find variable"]')!
  await act(async () => { reopenVarMenu.querySelector<HTMLButtonElement>('[data-value=""]')!.click() })
  await act(async () => { findTrigger().click() })
  expect(document.querySelector<HTMLInputElement>('input[aria-label="Find color"]')!.value).toBe('#00ff00')
})
