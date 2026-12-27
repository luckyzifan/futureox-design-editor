// @vitest-environment jsdom
// Regression contracts for issue #5150 (frontend/UI parts):
// radial handle scale, non-destructive frame tints, gradient stop variable
// binding/remap, Color Adjust space/order, glass Clear→Custom ghost tint,
// Sketch shadow defaults and index-safe multi-select reorder.
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { GlassEffectPanel, createGlassEffect } from './GlassEffectPanel'
import { Inspector } from './Inspector'
import { MultiStylePanel } from './MultiStylePanel'
import { Editor } from './engine'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'
import { blank, effect, node, paint } from './model'
import { emptySystem } from './design-system'
import { defaultColorSettings } from './color'
import { gradientEndpoints } from './canvas-material-handles'
import { splitColorAlpha } from './ColorPickerPopover'
import { movePaintRow, reconcilePaintRowBindings, removePaintRow } from './paint-row-clipboard'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  if (!('ResizeObserver' in globalThis)) {
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true,
      value: class { observe() {} unobserve() {} disconnect() {} },
    })
  }
  host = document.createElement('div')
  host.className = 'editor-shell'
  host.dataset.uiMode = 'sketch'
  const workspace = document.createElement('div')
  workspace.className = 'properties-workspace'
  const content = document.createElement('div')
  content.className = 'properties-content'
  workspace.append(content)
  host.append(workspace)
  document.body.append(host)
  root = createRoot(content)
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

function makeEditor(doc = blank('5150')) {
  editor?.dispose()
  editor = new Editor(doc)
  return editor
}

async function renderInspector(ed: Editor, id: string) {
  ed.select([id])
  await act(async () => {
    root!.render(
      <PendingEditContext.Provider value={ed}>
        <Inspector editor={ed} />
      </PendingEditContext.Provider>,
    )
  })
}

function click(element: Element | null) {
  expect(element).toBeTruthy()
  act(() => { (element as HTMLElement).click() })
}

test('#5150 radial canvas handle applies transform once (0.5× stays 50px radius)', () => {
  const ends = gradientEndpoints(200, 200, 0, 'radial', [0.5, 0, 0, 0.5, 0.25, 0.25])
  expect(ends.start.x).toBeCloseTo(100, 9)
  expect(ends.start.y).toBeCloseTo(100, 9)
  expect(ends.end.x).toBeCloseTo(150, 9)
  expect(ends.end.y).toBeCloseTo(100, 9)
  expect(Math.hypot(ends.end.x - ends.start.x, ends.end.y - ends.start.y)).toBeCloseTo(50, 9)
})

test('#5150 frame Tints do not alias gradient backgrounds and add sketch-instance-tint', async () => {
  const doc = blank('Frame tints')
  doc.schemaVersion = 5
  const frame = node('frame', 0, 0, 200, 120)
  const gradient = {
    ...paint('#F97316', 'linear'),
    color: '#F97316',
    angle: 0,
    stops: [
      { offset: 0, color: '#F97316' },
      { offset: 1, color: '#EC4899' },
    ],
  }
  frame.fills = [gradient]
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  const ed = makeEditor(doc)
  await renderInspector(ed, frame.id)
  const section = host!.querySelector('[data-property-section="tints"]')!
  expect(section).toBeTruthy()
  expect(section.querySelectorAll('.sketch-tint-fields')).toHaveLength(0)
  expect(section.textContent).not.toContain('#F97316')

  click(section.querySelector<HTMLButtonElement>('button[aria-label="添加色调"]'))
  let fills = ed.state.doc.nodes[frame.id].fills
  expect(fills).toHaveLength(2)
  expect(fills[0].kind).toBe('linear')
  expect(fills[0].color).toBe('#F97316')
  expect(fills[0].stops).toEqual(gradient.stops)
  expect(fills[1].id).toBe('sketch-instance-tint')
  expect(fills[1].kind).toBe('solid')

  // Deleting the tint row leaves the gradient background intact.
  await act(async () => {
    root!.render(
      <PendingEditContext.Provider value={ed}><Inspector editor={ed} /></PendingEditContext.Provider>,
    )
  })
  const deleteButton = host!.querySelector<HTMLButtonElement>(
    '[data-property-section="tints"] .mini-actions button[aria-label^="删除"]',
  )
  click(deleteButton)
  fills = ed.state.doc.nodes[frame.id].fills
  expect(fills).toHaveLength(1)
  expect(fills[0].kind).toBe('linear')
  expect(fills[0].color).toBe('#F97316')
})

test('#5150 gradient stop variable binding uses the selected stop and follows stop reorder/delete', async () => {
  const doc = blank('Gradient stop variable')
  doc.schemaVersion = 5
  doc.rasterProfile = 'figma'
  const system = doc.designSystem = emptySystem()
  system.collections.colors = { name: 'Colors', modes: ['Light'], defaultMode: 'Light' }
  system.activeModes.colors = 'Light'
  system.variables.brand = { name: 'Brand/Blue', collection: 'colors', kind: 'color', values: { Light: '#0000ff' } }
  const rect = node('rectangle', 0, 0, 200, 100)
  rect.fills = [{
    ...paint('#ff0000', 'linear'),
    angle: 0,
    stops: [
      { offset: 0, color: '#ff0000' },
      { offset: 0.5, color: '#00ff00' },
      { offset: 1, color: '#0000ff' },
    ],
  }]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const ed = makeEditor(doc)
  await renderInspector(ed, rect.id)
  click(host!.querySelector<HTMLButtonElement>('.paint-color-row button[aria-label="颜色"]'))
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  expect(dialog).toBeTruthy()
  // Select stop 3 in the live gradient popover, then bind it to the variable.
  click(dialog.querySelector<HTMLButtonElement>('.popover-gradient-stop-color[aria-label="色标 3"]'))
  click(dialog.querySelector<HTMLButtonElement>('button[aria-label="变量"]'))
  const option = document.querySelector<HTMLButtonElement>('[role="option"][data-variable-id="brand"]')
  expect(option).toBeTruthy()
  click(option)
  expect(ed.authoredDocument.nodes[rect.id].bindings).toEqual({ 'fills.0.stops.2.color': 'brand' })

  // Flip moves the binding with its stop identity (stop 3 blue goes to 0).
  click(host!.querySelector<HTMLButtonElement>('[data-testid="gradient-flip"]'))
  expect(ed.authoredDocument.nodes[rect.id].bindings).toEqual({ 'fills.0.stops.0.color': 'brand' })
  expect(ed.authoredDocument.nodes[rect.id].fills[0].stops.map(stop => stop.color))
    .toEqual(['#0000ff', '#00ff00', '#ff0000'])

  // Deleting the bound stop drops its binding instead of retargeting stop 2.
  ed.change('delete', draft => {
    const target = draft.nodes[rect.id]
    const previousStops = target.fills[0].stops
    target.fills[0] = { ...target.fills[0], stops: previousStops.filter((_, index) => index !== 0) }
    reconcilePaintRowBindings(target, 'fills', 0, previousStops, draft)
  })
  expect(ed.authoredDocument.nodes[rect.id].bindings).toBeUndefined()
})

test('#5150 stop delete keeps surviving stop receipts and paint-row moves remap them', () => {
  const doc = blank('Gradient stop receipts')
  const rect = node('rectangle', 0, 0, 200, 100)
  const stops = [
    { offset: 0, color: '#ff0000' },
    { offset: 0.5, color: '#00ff00' },
    { offset: 1, color: '#0000ff' },
  ]
  rect.fills = [{ ...paint('#ff0000', 'linear'), angle: 0, stops }]
  rect.bindings = {
    'fills.0.stops.1.color': 'var-green',
    'fills.0.stops.2.color': 'var-blue',
    'sketchSwatchID.fill.0.stop.2': 'wire-blue',
    'sketchAdaptableColor.fill.0.stop.2': '{"_class":"MSAdaptableColor"}',
    'sketchColorModel.fill.0.stop.2': '{"offset":1,"color":"#0000ff"}',
  }
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const previous = rect.fills[0].stops
  rect.fills[0] = { ...rect.fills[0], stops: previous.filter((_, index) => index !== 0) }
  reconcilePaintRowBindings(rect, 'fills', 0, previous, doc)
  expect(rect.bindings).toEqual({
    'fills.0.stops.0.color': 'var-green',
    'fills.0.stops.1.color': 'var-blue',
    'sketchSwatchID.fill.0.stop.1': 'wire-blue',
    'sketchAdaptableColor.fill.0.stop.1': '{"_class":"MSAdaptableColor"}',
    'sketchColorModel.fill.0.stop.1': '{"offset":1,"color":"#0000ff"}',
  })

  // Inserting a stop before the bound stop shifts both live and receipt slots.
  const twoStops = rect.fills[0].stops
  rect.fills[0] = {
    ...rect.fills[0],
    stops: [{ offset: 0, color: '#111111' }, ...twoStops],
  }
  reconcilePaintRowBindings(rect, 'fills', 0, twoStops, doc)
  expect(rect.bindings['fills.0.stops.2.color']).toBe('var-blue')
  expect(rect.bindings['sketchSwatchID.fill.0.stop.2']).toBe('wire-blue')

  // Moving and deleting a paint row moves/drops its receipt slots too.
  rect.fills.push({ ...paint('#123456'), id: 'second-fill' })
  expect(movePaintRow(rect, 'fills', 0, 1)).toBe(true)
  expect(rect.bindings['fills.1.stops.2.color']).toBe('var-blue')
  expect(rect.bindings['sketchSwatchID.fill.1.stop.2']).toBe('wire-blue')
  expect(removePaintRow(rect, 'fills', 1)).toBe(true)
  expect(rect.bindings).toBeUndefined()
})

test('#5150 Color Adjust insertion writes document space and precedes existing shadows', async () => {
  const doc = blank('Color adjust')
  doc.schemaVersion = 17
  doc.rasterProfile = 'figma'
  doc.colorManagement = { ...defaultColorSettings(), documentSpace: 'display-p3', compositingSpace: 'display-p3' }
  const rect = node('rectangle', 0, 0, 80, 60)
  rect.effects = [{ ...effect('shadow'), shadowKnockout: true, sketchShadowOffset: true }]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const ed = makeEditor(doc)
  await renderInspector(ed, rect.id)
  const addEffect = host!.querySelector<HTMLButtonElement>('[data-property-section="blur"] button[aria-label="添加效果"]')!
  click(addEffect)
  const colorAdjustOption = document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="添加效果"] [role="option"][data-value="color-controls"]')
  click(colorAdjustOption)
  const effects = ed.state.doc.nodes[rect.id].effects
  expect(effects[0].kind).toBe('color-controls')
  expect(effects[0].colorControls?.space).toBe('display-p3')
  expect(effects[1].kind).toBe('shadow')
})

test('#5150 new Sketch shadow defaults shadowKnockout/sketchShadowOffset', async () => {
  const doc = blank('Shadow defaults')
  doc.schemaVersion = 8
  const rect = node('rectangle', 0, 0, 80, 60)
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const ed = makeEditor(doc)
  await renderInspector(ed, rect.id)
  click(host!.querySelector<HTMLButtonElement>('[data-property-section="shadows"] button[aria-label="添加阴影"]'))
  const shadow = ed.state.doc.nodes[rect.id].effects[0]
  expect(shadow.kind).toBe('shadow')
  expect(shadow.shadowKnockout).toBe(true)
  expect(shadow.sketchShadowOffset).toBe(true)
})

test('#5150 Clear→Custom glass does not surface the 35% ghost tint', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const fx = createGlassEffect('sketch')
  let latest = fx
  function Harness() {
    const [current, setCurrent] = useState(fx)
    return <GlassEffectPanel effect={current} mode="sketch" styleScale={1} openOnCreate={false}
      onOpened={() => {}} onChange={apply => setCurrent(prev => {
        const next = structuredClone(prev)
        apply(next)
        latest = next
        return next
      })} />
  }
  await act(async () => { root!.render(<Harness />) })
  const trigger = document.querySelector<HTMLButtonElement>('.glass-settings-trigger')!
  const popover = document.querySelector<HTMLElement>('.glass-settings-popover')!
  let open = false
  const matches = popover.matches.bind(popover)
  vi.spyOn(popover, 'matches').mockImplementation(selector => selector === ':popover-open' ? open : matches(selector))
  Object.defineProperties(popover, {
    showPopover: { configurable: true, value: () => { open = true; popover.dispatchEvent(new Event('toggle')) } },
    hidePopover: { configurable: true, value: () => { open = false; popover.dispatchEvent(new Event('toggle')) } },
  })
  vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue({ left: 100, top: 100, right: 124, bottom: 124, width: 24, height: 24, x: 100, y: 100, toJSON() {} } as DOMRect)
  click(trigger)
  const selector = 'button[role="combobox"][aria-label="Glass material"]'
  expect(document.querySelector<HTMLElement>(selector)?.dataset.value).toBe('clear')
  const setMaterial = (value: string) => {
    const button = document.querySelector<HTMLButtonElement>(selector)
    if (!button) throw new Error('Missing glass material selector')
    act(() => button.click())
    const menu = document.getElementById(button.getAttribute('aria-controls') ?? '')
    const option = menu?.querySelector<HTMLButtonElement>(`[role="option"][data-value="${value}"]`)
    if (!option) throw new Error('Missing glass material')
    act(() => option.click())
    expect(latest.glass?.material).toBe(value)
  }
  setMaterial('custom')
  expect(latest.glass?.tintColor).toBeTruthy()
  expect(Number(splitColorAlpha(latest.glass!.tintColor!).opacity)).toBe(0)
  const opacity = document.querySelector<HTMLInputElement>('[data-testid="sketch-glass-tint-opacity"]')!
  expect(opacity.value).toBe('0')
  // Clearing and re-selecting Custom stays at 0% instead of a 35% ghost tint.
  setMaterial('clear')
  expect(latest.glass?.tintColor).toBeUndefined()
  setMaterial('custom')
  expect(Number(splitColorAlpha(latest.glass!.tintColor!).opacity)).toBe(0)
  expect(document.querySelector<HTMLInputElement>('[data-testid="sketch-glass-tint-opacity"]')!.value).toBe('0')
})

test('#5150 multi-select background blur sets sketchBackdrop and drag reorder remaps indexed bindings', async () => {
  const doc = blank('Multi style')
  doc.schemaVersion = 8
  const a = node('rectangle', 0, 0, 40, 40)
  const b = node('rectangle', 60, 0, 40, 40)
  for (const target of [a, b]) {
    target.fills = [
      { ...paint('#ff0000'), id: `${target.id}-f0` },
      { ...paint('#0000ff'), id: `${target.id}-f1` },
    ]
    target.bindings = { 'fills.0.color': 'var-red', 'fills.1.color': 'var-blue' }
  }
  doc.nodes[a.id] = a
  doc.nodes[b.id] = b
  doc.pages[0].children = [a.id, b.id]
  const ed = makeEditor(doc)
  ed.select([a.id, b.id])
  await act(async () => {
    root!.render(
      <PendingEditContext.Provider value={ed}>
        <MultiStylePanel editor={ed} nodes={[ed.state.doc.nodes[a.id], ed.state.doc.nodes[b.id]]} field="fills" />
      </PendingEditContext.Provider>,
    )
  })
  const cards = [...host!.querySelectorAll<HTMLElement>('.property-card')]
  expect(cards).toHaveLength(2)
  const dataTransfer = {
    data: new Map<string, string>(),
    effectAllowed: 'move',
    types: [] as string[],
    setData(type: string, value: string) { this.data.set(type, value) },
    getData(type: string) { return this.data.get(type) ?? '' },
  }
  act(() => {
    cards[0].dispatchEvent(Object.assign(new Event('dragstart', { bubbles: true }), { dataTransfer }))
  })
  const over = Object.assign(new Event('dragover', { bubbles: true, cancelable: true }), { dataTransfer })
  act(() => { cards[1].dispatchEvent(over) })
  const drop = Object.assign(new Event('drop', { bubbles: true, cancelable: true }), { dataTransfer })
  act(() => { cards[1].dispatchEvent(drop) })
  expect(ed.state.doc.nodes[a.id].fills.map(fill => fill.id)).toEqual([`${a.id}-f1`, `${a.id}-f0`])
  expect(ed.state.doc.nodes[a.id].bindings).toEqual({
    'fills.0.color': 'var-blue',
    'fills.1.color': 'var-red',
  })

  // Multi-select effect add in Sketch mode creates a blurred backdrop flag.
  await act(async () => {
    root!.render(
      <PendingEditContext.Provider value={ed}>
        <MultiStylePanel editor={ed} nodes={[ed.state.doc.nodes[a.id], ed.state.doc.nodes[b.id]]} field="effects" />
      </PendingEditContext.Provider>,
    )
  })
  click(host!.querySelector<HTMLButtonElement>('[data-testid="multi-effect-add"]'))
  const option = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="multi-effect-add-menu"] [role="option"]')]
    .find(element => element.textContent?.includes('背景模糊'))
  click(option ?? null)
  for (const id of [a.id, b.id]) {
    const blur = ed.state.doc.nodes[id].effects[0]
    expect(blur.kind).toBe('background-blur')
    expect(blur.sketchBackdrop).toBe(true)
  }
})
