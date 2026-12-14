// @vitest-environment jsdom
// Issue #2909: the Figma inspector listed Drop shadow / Inner shadow but every
// parameter box stayed blank, and the Layer blur popover lost its blur value.
// The values were bound; the Figma effect grid collapsed its inputs to their
// padding. These tests keep the binding, the editing and the CSS contract.
import { afterEach, beforeEach, expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import postcss from 'postcss'
import { Inspector } from './Inspector'
import { Editor } from './engine'
import { blank, effect, node, paint } from './model'
import { interfacePreference } from './interface-preference'
import { VectorEngine } from './generated/design-kernel/design_kernel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let editor: Editor | undefined
let host: HTMLDivElement | undefined

beforeEach(() => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as typeof ResizeObserver
  }
})
afterEach(() => {
  act(() => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  interfacePreference.reset()
})

function documentWithRectangle(x = 10, y = 20, width = 228, height = 201) {
  const doc = blank('Effect parameters')
  const rect = node('rectangle', x, y, width, height)
  rect.name = '矩形'
  rect.fills = [paint('#b8b8b8')]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  return { doc, rect }
}

async function mount() {
  const { doc } = documentWithRectangle()
  editor = new Editor(doc)
  editor.select([editor.state.doc.pages[0].children[0]])
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root!.render(<Inspector editor={editor!} />) })
  return editor
}

/** Add an effect through the real Figma effect menu. */
async function addEffect(kind: string) {
  const button = document.querySelector<HTMLButtonElement>('button.figma-effects-add-select')!
  expect(button).toBeTruthy()
  await act(async () => { button.click() })
  const item = document.querySelector<HTMLButtonElement>(`[role="menuitem"][data-effect-kind="${kind}"]`)!
  expect(item, kind).toBeTruthy()
  await act(async () => { item.click() })
}

function effectRow(title: string) {
  const row = [...document.querySelectorAll<HTMLElement>('[data-paint-row][data-paint-field="effects"]')]
    .find(candidate => candidate.querySelector('.property-title b, .blur-settings-trigger')?.textContent?.includes(title))
  expect(row, `effect row ${title}`).toBeTruthy()
  return row!
}

/** Effect parameter boxes: accessible name, shown value and the value the control publishes. */
function fields(scope: ParentNode) {
  return [...scope.querySelectorAll<HTMLInputElement>('.effect-fields input:not([type=range])')]
    .map(input => ({ input, label: input.getAttribute('aria-label'), value: input.value, now: input.getAttribute('aria-valuenow') }))
}

async function commit(input: HTMLInputElement, text: string) {
  await act(async () => {
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
}

test('#2909 drop shadow and inner shadow show their authored blur, X, Y, spread and opacity', async () => {
  await mount()
  await addEffect('shadow')
  await addEffect('inner-shadow')
  const shadow = effectRow('投影').querySelector('.effect-fields')!
  const inner = effectRow('内阴影').querySelector('.effect-fields')!
  // Authored defaults in inspector units; opacity is shown in percent.
  expect(fields(shadow).map(field => [field.label, field.value, field.now])).toEqual([
    ['模糊', '8', '8'], ['偏移 X', '0', '0'], ['偏移 Y', '8', '8'], ['扩展', '0', '0'], ['不透明度 %', '25', '25'],
  ])
  expect(fields(inner).map(field => [field.label, field.value, field.now])).toEqual([
    ['模糊', '8', '8'], ['偏移 X', '0', '0'], ['偏移 Y', '0', '0'], ['扩展', '0', '0'], ['不透明度 %', '25', '25'],
  ])
})

test('#2909 every shadow parameter is editable and writes the authored effect', async () => {
  const instance = await mount()
  await addEffect('shadow')
  const box = effectRow('投影').querySelector('.effect-fields')!
  const byLabel = (label: string) => fields(box).find(field => field.label === label)!.input
  await commit(byLabel('模糊'), '12')
  await commit(byLabel('偏移 X'), '-3')
  await commit(byLabel('偏移 Y'), '6')
  await commit(byLabel('扩展'), '2')
  await commit(byLabel('不透明度 %'), '40')
  const id = instance.state.selection[0]
  expect(instance.state.doc.nodes[id].effects).toHaveLength(1)
  expect(instance.state.doc.nodes[id].effects[0]).toMatchObject({ kind: 'shadow', radius: 12, x: -3, y: 6, spread: 2, opacity: 0.4 })
  // The boxes follow the authored values after the edits.
  expect(fields(box).map(field => [field.label, field.value])).toEqual([
    ['模糊', '12'], ['偏移 X', '-3'], ['偏移 Y', '6'], ['扩展', '2'], ['不透明度 %', '40'],
  ])
})

test('#2909 the layer blur popover shows its blur value and edits it', async () => {
  const instance = await mount()
  await addEffect('blur')
  const popover = effectRow('图层模糊').querySelector<HTMLElement>('.blur-settings-popover')!
  expect(popover.hidden).toBe(false)
  const shown = fields(popover.querySelector('.effect-fields')!)
  expect(shown.map(field => [field.label, field.value, field.now])).toEqual([['模糊', '4', '4']])
  await commit(shown[0].input, '9')
  const id = instance.state.selection[0]
  expect(instance.state.doc.nodes[id].effects[0]).toMatchObject({ kind: 'blur', radius: 9 })
  expect(fields(popover.querySelector('.effect-fields')!)[0].value).toBe('9')
})

test('#2909 the Figma effect grid gives its inputs a real width instead of collapsing them', () => {
  const read = (file: string) => postcss.parse(readFileSync(new FileURL(file, import.meta.url), 'utf8'))
  const figma = read('./figma-editor-workspace.css')
  const shared = read('./styles.css')
  const rules = (sheet: postcss.Root, pattern: RegExp) => sheet.nodes
    .filter((node): node is postcss.Rule => node.type === 'rule' && pattern.test(node.selector.replace(/\s+/g, ' ')))
    .map(rule => ({ selector: rule.selector.replace(/\s+/g, ' '), decls: Object.fromEntries(rule.nodes.filter(node => node.type === 'decl').map(decl => [decl.prop, decl.value])) }))
  const single = (sheet: postcss.Root, pattern: RegExp) => {
    const found = rules(sheet, pattern)
    expect(found, String(pattern)).toHaveLength(1)
    return found[0].decls
  }
  // The shared input is written for a flex row: width 0, min-width carries the size.
  const sharedInput = rules(shared, /^\.properties-content \.number-field input$/)
  expect(sharedInput.map(rule => rule.decls.width).filter(Boolean)).toEqual(['0'])
  expect(sharedInput.map(rule => rule.decls['min-width']).filter(Boolean)).toEqual(['48px'])
  // The effect field is a grid with the label above the input and a unit column.
  expect(single(shared, /^\.properties-content \.effect-fields \.number-field$/)).toMatchObject({ display: 'grid', 'grid-template-columns': 'minmax(0, 1fr) auto' })
  // Figma drops that min-width so the input fits narrow popover cells. It has to
  // fill the label's track itself; `min-width: 0` alone leaves the input 0 wide.
  const input = single(figma, / \.inspector \.effect-fields \.number-field input$/)
  expect(input).toMatchObject({ 'min-width': '0', width: '100%' })
  expect(input.height).toBe('22px')
  // No other rule re-zeroes the width of an effect input.
  for (const { selector, decls } of [...rules(figma, /\.effect-fields .number-field input$/), ...rules(shared, /\.effect-fields .number-field input$/)])
    expect(decls.width ?? '100%', selector).not.toBe('0')
})

test('#2909 control: the CPU kernel draws a listed drop shadow (#2086 stays closed)', () => {
  const { doc, rect } = documentWithRectangle(8, 8, 40, 30)
  const page = doc.pages[0]
  page.background = '#ffffff'
  // The Figma inspector's authored shape: hard-edged shadow, 6px down, 25% ink.
  rect.effects = [{ ...effect('shadow'), radius: 0, x: 0, y: 6, spread: 0, color: '#172033', opacity: 0.25, showShadowBehindNode: false }]
  const engine = new VectorEngine()
  engine.load_document(JSON.stringify(doc))
  const size = 64
  const rgba = engine.render_rgba(JSON.stringify({ pageId: page.id, width: size, height: size, view: { x: 0, y: 0, zoom: 1 } }))
  const pixel = (x: number, y: number) => [...rgba.subarray((y * size + x) * 4, (y * size + x) * 4 + 4)]
  // 3px below the rectangle's bottom edge (y = 38) the shadow is a 25% ink over white.
  const below = pixel(28, 41)
  expect(below[3]).toBe(255)
  expect(below[0]).toBeLessThan(215)
  expect(below[0]).toBeGreaterThan(180)
  // Outside the 6px offset the page stays untouched.
  expect(pixel(28, 46)).toEqual([255, 255, 255, 255])
  expect(pixel(4, 30)).toEqual([255, 255, 255, 255])
})

test('#2984 the Figma effect menu keeps every row reachable in a scrollable viewport panel', async () => {
  await mount()
  const button = document.querySelector<HTMLButtonElement>('button.figma-effects-add-select')!
  await act(async () => { button.click() })
  const menu = document.querySelector<HTMLElement>('.figma-effects-add-menu[role="menu"]')!
  expect(menu).toBeTruthy()
  expect(menu.style.overflowY).toBe('auto')
  expect(Number.parseInt(menu.style.maxHeight)).toBeGreaterThan(0)
  expect(Number.parseInt(menu.style.maxHeight)).toBeLessThanOrEqual(360)
  expect(Number.parseInt(menu.style.left)).toBeGreaterThanOrEqual(8)
  expect(Number.parseInt(menu.style.top)).toBeGreaterThanOrEqual(8)
  const items = [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
  expect(items.length).toBeGreaterThanOrEqual(10)
  const perspective = menu.querySelector<HTMLButtonElement>('[data-effect-kind="perspective"]')!
  expect(perspective.textContent).toBe('透视')
  await act(async () => { menu.querySelector<HTMLButtonElement>('[data-effect-kind="shadow"]')!.click() })
  expect(document.querySelector('.figma-effects-add-menu')).toBeNull()
  expect(effectRow('投影')).toBeTruthy()
})
