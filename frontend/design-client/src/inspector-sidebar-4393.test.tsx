// @vitest-environment jsdom
// Regression contracts for #4393: no duplicate shadow effect controls, compact
// single-row solid fill in the default Figma inspector, and Sketch layer rows
// without native draggable=true so pointer reorder is not hijacked.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import postcss from 'postcss'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { Inspector } from './Inspector'
import { Layers } from './Layers'
import { Editor } from './engine'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayerExportSetting, effect, node, paint } from './model'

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
const captured = new Map<HTMLElement, Set<number>>()
HTMLElement.prototype.setPointerCapture = function (id: number) {
  let set = captured.get(this)
  if (!set) { set = new Set(); captured.set(this, set) }
  set.add(id)
}
HTMLElement.prototype.hasPointerCapture = function (id: number) { return captured.get(this)?.has(id) ?? false }
HTMLElement.prototype.releasePointerCapture = function (id: number) { captured.get(this)?.delete(id) }

function mount(element: React.ReactElement) {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  act(() => { root!.render(<PendingEditContext.Provider value={editor!}>{element}</PendingEditContext.Provider>) })
  return host
}

function setInput(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  captured.clear()
  interfacePreference.reset()
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

test('#4393.1 drop shadow and inner shadow render blend mode and show-behind controls exactly once', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  for (const kind of ['shadow', 'inner-shadow'] as const) {
    const doc = blank('4393 effects')
    const rect = node('rectangle', 0, 0, 80, 60)
    rect.effects = [effect(kind)]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    editor = new Editor(doc)
    editor.select([rect.id])
    const container = mount(<Inspector editor={editor} />)
    const section = container.querySelector<HTMLElement>('[data-property-section="effects"]')!
    const trigger = section.querySelector<HTMLButtonElement>('[data-testid="figma-effect-settings-trigger"]')!
    expect(trigger, kind).not.toBeNull()
    await act(async () => { trigger.click() })
    expect(section.querySelectorAll('button[aria-label="效果混合模式"]'), kind).toHaveLength(1)
    expect(section.querySelectorAll('select[aria-label="效果混合模式"]'), kind).toHaveLength(0)
    expect(section.querySelectorAll('[data-testid="effect-blend-select"]'), kind).toHaveLength(1)
    expect(section.querySelectorAll('[data-testid="shadow-behind-node-toggle"]'), kind).toHaveLength(kind === 'shadow' ? 1 : 0)
    expect(section.querySelectorAll('input[aria-label="透明区域后显示"]'), kind).toHaveLength(kind === 'shadow' ? 1 : 0)
    if (kind === 'shadow') {
      const behind = section.querySelector<HTMLInputElement>('input[aria-label="透明区域后显示"]')!
      expect(behind.checked).toBe(true)
      await act(async () => { behind.click() })
      expect(editor.state.doc.nodes[rect.id].effects[0].showShadowBehindNode).toBe(false)
      expect(editor.state.doc.nodes[rect.id].effects[0].shadowKnockout).toBeUndefined()
    }
    await act(async () => { root!.unmount() })
    root = undefined
    editor.dispose()
    editor = undefined
    host?.remove()
    host = undefined
    document.body.replaceChildren()
  }
  // A mixed effect stack (shadow + noise) gets exactly one blend select per effect.
  const doc = blank('4393 shadow noise')
  const rect = node('rectangle', 0, 0, 80, 60)
  rect.effects = [effect('shadow'), effect('noise')]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  editor = new Editor(doc)
  editor.select([rect.id])
  const container = mount(<Inspector editor={editor} />)
  const section = container.querySelector<HTMLElement>('[data-property-section="effects"]')!
  const shadowTrigger = section.querySelector<HTMLButtonElement>('[data-testid="figma-effect-settings-trigger"]')!
  await act(async () => { shadowTrigger.click() })
  expect(section.querySelectorAll('button[aria-label="效果混合模式"]')).toHaveLength(2)
  expect(section.querySelectorAll('select[aria-label="效果混合模式"]')).toHaveLength(0)
  expect(section.querySelectorAll('[data-testid="shadow-behind-node-toggle"]')).toHaveLength(1)
})

test('#4393.2 single-selection solid fill keeps a compact single Figma row while gradients keep their layout', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const doc = blank('4393 fill row')
  const rect = node('rectangle', 0, 0, 80, 60)
  rect.fills = [paint('#D9D9D9')]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  editor = new Editor(doc)
  editor.select([rect.id])
  const container = mount(<Inspector editor={editor} />)
  const fillSection = container.querySelector<HTMLElement>('[data-property-section="fill"]')!
  const item = fillSection.querySelector<HTMLElement>('.figma-paint-item')!
  const row = item.querySelector<HTMLElement>('.paint-color-row[data-inline-solid]')!
  expect(row.hasAttribute('data-compact-readout')).toBe(true)
  expect([...row.children].map(child => child.className)).toEqual(['color-input', 'paint-inline-color', 'paint-inline-alpha'])
  expect(row.querySelector<HTMLInputElement>('.paint-inline-color')!.value).toBe('D9D9D9')
  expect(row.querySelector<HTMLInputElement>('.paint-inline-alpha input')!.value).toBe('100')
  const actions = item.querySelector<HTMLElement>('.figma-paint-row-actions')!
  expect(actions.querySelectorAll('button')).toHaveLength(2)
  // Editing still keeps the compact DOM row up to date.
  const hex = row.querySelector<HTMLInputElement>('.paint-inline-color')!
  await act(async () => { hex.focus(); setInput(hex, 'FF0000') })
  await act(async () => { hex.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
  expect(editor.state.doc.nodes[rect.id].fills[0].color.toLowerCase()).toBe('#ff0000')
  expect(row.hasAttribute('data-compact-readout')).toBe(true)

  const css = source('./figma-editor-workspace.css')
  const base = '.editor-shell[data-ui-mode="figma"] .inspector [data-property-section="fill"] .figma-paint-item'
  const compact = `${base}:has(> .paint-editor > .paint-color-row[data-inline-solid][data-compact-readout])`
  expect(declarations(css, compact)).toMatchObject({
    'grid-template-columns': 'minmax(0, 1fr) auto',
    'align-items': 'center',
    'column-gap': '2px',
  })
  expect(declarations(css, `${base} > .paint-editor > .paint-color-row[data-inline-solid][data-compact-readout]`)).toMatchObject({
    'grid-column': '1',
    'grid-row': '1',
    display: 'flex',
    'flex-wrap': 'nowrap',
    'min-width': '0',
  })
  expect(declarations(css, `${compact} > .figma-paint-row-actions`)).toMatchObject({
    'grid-column': '2',
    'grid-row': '1',
    'justify-self': 'end',
    order: '0',
    height: '28px',
    'margin-top': '0',
  })
  expect(declarations(css, `${base} > .paint-editor > .paint-color-row[data-inline-solid][data-compact-readout] .paint-inline-color`)).toMatchObject({
    order: '0',
    flex: '1 1 40px',
    'min-width': '40px',
  })
  expect(declarations(css, `${base} > .paint-editor > .paint-color-row[data-inline-solid][data-compact-readout] .paint-inline-alpha`)).toMatchObject({
    order: '0',
    flex: '0 0 44px',
    width: '44px',
    'margin-inline-start': '0',
  })

  // Wide-gamut long sRGB readout and gradient fills do not opt into the compact row.
  await act(async () => {
    editor!.updateProperties([rect.id], draft => {
      draft.fills = [paint('color(srgb 1 0.541 0.282 / 0.8)')]
    }, 'wide gamut test')
  })
  const wideRow = fillSection.querySelector<HTMLElement>('.paint-color-row[data-inline-solid]')!
  expect(wideRow.hasAttribute('data-compact-readout')).toBe(false)
  expect(wideRow.querySelector<HTMLInputElement>('.paint-inline-color')!.value).toBe('1 0.541 0.282')
  await act(async () => {
    editor!.updateProperties([rect.id], draft => {
      draft.fills = [paint('#ff0000', 'linear')]
    }, 'gradient test')
  })
  expect(fillSection.querySelector('.paint-color-row[data-gradient]')).not.toBeNull()
  expect(fillSection.querySelector('.paint-color-row[data-compact-readout]')).toBeNull()
})

test('#4393.3 Sketch layer rows have no native draggable attribute while pointer reorder still works with export presets', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  const startExportDrag = vi.fn(async () => ({ status: 'ok' as const, fileCount: 1, names: [] }))
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: { version: 1, startExportDrag } })
  const doc = blank('4393 layers')
  const a = node('rectangle', 0, 0, 40, 40)
  const b = node('rectangle', 60, 0, 40, 40)
  a.name = 'Alpha'
  b.name = 'Beta'
  a.exportSettings = [defaultLayerExportSetting()]
  doc.nodes = { [a.id]: a, [b.id]: b }
  doc.pages[0].children = [b.id, a.id]
  editor = new Editor(doc)
  editor.select([a.id])
  const container = mount(<Layers editor={editor} showPages={false} />)
  const rows = [...container.querySelectorAll<HTMLElement>('.layer-row')]
  expect(rows).toHaveLength(2)
  for (const row of rows) expect(row.hasAttribute('draggable'), row.getAttribute('aria-label') ?? '').toBe(false)
  const exportRow = container.querySelector<HTMLElement>(`[data-layer-id="${a.id}"]`)!
  const handle = exportRow.querySelector<HTMLElement>('[data-layer-drag-export]')!
  expect(handle).not.toBeNull()
  expect(handle.getAttribute('draggable')).toBe('true')

  // Pointer reorder from the row itself is not intercepted by native DnD.
  const list = container.querySelector<HTMLDivElement>('.layer-list')!
  const rect = (top: number, height: number) => ({
    left: 0, right: 240, top, bottom: top + height, width: 240, height, x: 0, y: top, toJSON: () => ({}),
  }) as DOMRect
  list.getBoundingClientRect = () => rect(100, 64)
  const rowA = container.querySelector<HTMLElement>(`[data-layer-id="${a.id}"]`)!
  const rowB = container.querySelector<HTMLElement>(`[data-layer-id="${b.id}"]`)!
  rowA.getBoundingClientRect = () => rect(100, 32)
  rowB.getBoundingClientRect = () => rect(132, 32)
  document.elementFromPoint = ((_x: number, y: number) => y < 132 ? rowA : rowB) as typeof document.elementFromPoint
  const pointer = (type: string, target: EventTarget, x: number, y: number) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y })
    Object.defineProperty(event, 'pointerId', { value: 7 })
    target.dispatchEvent(event)
  }
  await act(async () => { pointer('pointerdown', rowA, 80, 116) })
  await act(async () => { pointer('pointermove', rowA, 80, 156) })
  expect(rowB.getAttribute('data-drop-position')).toBe('below')
  await act(async () => { pointer('pointerup', rowA, 80, 156) })
  expect(editor.state.doc.pages[0].children).toEqual([a.id, b.id])
  expect(startExportDrag).not.toHaveBeenCalled()
  expect(rowA.hasAttribute('draggable')).toBe(false)
})
