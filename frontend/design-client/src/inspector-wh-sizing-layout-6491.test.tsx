// @vitest-environment jsdom
// Regression contract for #6491: inside the default 241px Figma inspector,
// W/H numeric inputs must stay on their own `.geometry-dimensions` row without
// inline `FigmaSizingModeField` selects squeezing them or duplicating W/H
// prefixes. Assertions cover React DOM structure, editing, sizing-mode state,
// and production PostCSS rules; jsdom does not run a real browser layout
// engine or Electron GPU window.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import postcss from 'postcss'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, defaultSizing, node, type DesignDocument } from './model'
import { PendingEditContext } from './pending-edit-context'
import { installTestGlobals } from './test-dom'

const source = (file: string) => readFileSync(new FileURL(file, import.meta.url), 'utf8')
const sheet = (file: string) => postcss.parse(source(file))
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
let host: HTMLDivElement | undefined
let editor: Editor | undefined

beforeEach(() => {
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  installTestGlobals({ requestAnimationFrame: () => 1, cancelAnimationFrame: () => {}, IS_REACT_ACT_ENVIRONMENT: true })
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  host?.remove()
  editor?.dispose()
  root = undefined
  host = undefined
  editor = undefined
  interfacePreference.reset()
  document.body.replaceChildren()
})

async function renderInspector(doc: DesignDocument, selection: string) {
  editor = new Editor(doc)
  editor.select([selection])
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<PendingEditContext.Provider value={editor!}><Inspector editor={editor!} /></PendingEditContext.Provider>)
  })
  return host
}

function commitInput(input: HTMLInputElement, nextValue: string) {
  act(() => {
    input.focus()
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, nextValue)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
}

test('#6491 non-text layers keep W/H numeric inputs free of inline sizing dropdowns and duplicate W/H labels', async () => {
  const cases = [
    { kind: 'rectangle' as const, name: 'CardRect', width: 240, height: 160 },
    { kind: 'frame' as const, name: 'ScreenFrame', width: 375, height: 812 },
    { kind: 'vector' as const, name: 'PolyVec', width: 120, height: 100 },
  ]
  for (const item of cases) {
    const doc = blank(item.name)
    const layer = node(item.kind, 20, 30, item.width, item.height)
    layer.name = item.name
    doc.nodes[layer.id] = layer
    doc.pages[0].children = [layer.id]
    const rendered = await renderInspector(doc, layer.id)

    const dimRow = rendered.querySelector<HTMLElement>('.geometry-dimensions')!
    expect(dimRow, item.name).not.toBeNull()
    expect(dimRow.querySelector('.figma-size-composite'), item.name).toBeNull()
    expect(dimRow.querySelector('.figma-sizing-mode-field'), item.name).toBeNull()
    expect(dimRow.querySelector('button[aria-label="宽度模式"]'), item.name).toBeNull()
    expect(dimRow.querySelector('button[aria-label="高度模式"]'), item.name).toBeNull()

    const wInput = dimRow.querySelector<HTMLInputElement>('input[aria-label="W"]')!
    const hInput = dimRow.querySelector<HTMLInputElement>('input[aria-label="H"]')!
    expect(wInput.value, item.name).toBe(String(item.width))
    expect(hInput.value, item.name).toBe(String(item.height))
    // Each axis renders exactly one W / H label inside the dimension row.
    const labels = [...dimRow.querySelectorAll('.number-field > span')].map(el => el.textContent)
    expect(labels, item.name).toEqual(['W', 'H'])

    // Editing W directly updates the layer width.
    commitInput(wInput, String(item.width + 20))
    expect(editor!.state.doc.nodes[layer.id].width, item.name).toBe(item.width + 20)

    // Plain non-auto-layout layers tuck sizing modes inside Layout Options disclosure, not row 1.
    const disclosure = rendered.querySelector('details.layout-options')
    expect(disclosure, item.name).not.toBeNull()
    expect(disclosure?.querySelector('.field-grid.figma-sizing-modes button[aria-label="宽度模式"]'), item.name).not.toBeNull()
    expect(disclosure?.querySelector('.field-grid.figma-sizing-modes button[aria-label="高度模式"]'), item.name).not.toBeNull()

    await act(async () => root!.unmount())
    host?.remove()
    editor?.dispose()
    root = undefined
    host = undefined
    editor = undefined
    document.body.replaceChildren()
  }
})

test('#6491 auto-layout frames and flow children place W/H sizing modes on their own row directly below W/H inputs', async () => {
  const doc = blank('Auto layout two-row sizing')
  const parent = node('frame', 0, 0, 340, 280)
  parent.layout = { ...defaultLayout(), mode: 'horizontal' }
  parent.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
  const child = node('rectangle', 0, 0, 120, 64)
  child.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
  const textChild = node('text', 0, 0, 96, 24)
  parent.children = [child.id, textChild.id]
  doc.nodes[parent.id] = parent
  doc.nodes[child.id] = child
  doc.nodes[textChild.id] = textChild
  doc.pages[0].children = [parent.id]

  // 1. Auto-layout parent frame.
  let rendered = await renderInspector(doc, parent.id)
  expect(rendered.querySelector('.geometry-dimensions .figma-sizing-mode-field')).toBeNull()
  expect(rendered.querySelectorAll('.layout-panel .figma-sizing-modes')).toHaveLength(1)
  const parentRow = rendered.querySelector('.geometry-dimensions + .field-grid.figma-sizing-modes')!
  expect(parentRow).not.toBeNull()
  const parentWMode = parentRow.querySelector<HTMLButtonElement>('button[aria-label="宽度模式"]')!
  const parentHMode = parentRow.querySelector<HTMLButtonElement>('button[aria-label="高度模式"]')!
  expect(parentWMode.dataset.value).toBe('fixed')
  expect(parentHMode.dataset.value).toBe('fixed')
  // Switching to hug works from the separated row.
  act(() => { parentWMode.click() })
  act(() => {
    document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="宽度模式"] [role="option"][data-value="hug"]')!.click()
  })
  expect(editor!.authoredDocument.nodes[parent.id].sizing?.width).toBe('hug')

  // 2. Child rectangle inside auto-layout parent.
  await act(async () => { editor!.select([child.id]) })
  expect(rendered.querySelector('.geometry-dimensions .figma-sizing-mode-field')).toBeNull()
  expect(rendered.querySelectorAll('.layout-panel .figma-sizing-modes')).toHaveLength(1)
  const childRow = rendered.querySelector('.geometry-dimensions + .field-grid.figma-sizing-modes')!
  expect(childRow).not.toBeNull()
  const childWMode = childRow.querySelector<HTMLButtonElement>('button[aria-label="宽度模式"]')!
  act(() => { childWMode.click() })
  act(() => {
    document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="宽度模式"] [role="option"][data-value="fill"]')!.click()
  })
  expect(editor!.authoredDocument.nodes[child.id].sizing?.width).toBe('fill')

  // 3. Text child inside auto-layout parent also gets one separated sizing mode row without squeezing W/H.
  await act(async () => { editor!.select([textChild.id]) })
  expect(rendered.querySelector('.geometry-dimensions .figma-sizing-mode-field')).toBeNull()
  expect(rendered.querySelectorAll('.layout-panel .figma-sizing-modes')).toHaveLength(1)
  expect(rendered.querySelector('.geometry-dimensions + .field-grid.figma-sizing-modes')).not.toBeNull()
})

test('#6491 slice layers do not render sizing mode selects inside the W/H row', async () => {
  const doc = blank('Slice dimensions')
  const slice = node('slice', 10, 10, 200, 120)
  doc.nodes[slice.id] = slice
  doc.pages[0].children = [slice.id]
  const rendered = await renderInspector(doc, slice.id)
  expect(rendered.querySelector('.geometry-dimensions input[aria-label="W"]')).not.toBeNull()
  expect(rendered.querySelector('.geometry-dimensions input[aria-label="H"]')).not.toBeNull()
  expect(rendered.querySelector('button[aria-label="宽度模式"]')).toBeNull()
  expect(rendered.querySelector('button[aria-label="高度模式"]')).toBeNull()
})

test('#6491 production CSS removes horizontal .figma-size-composite squeeze and preserves 2-column sizing rows', () => {
  const stylesText = source('./styles.css')
  expect(stylesText).not.toContain('.figma-size-composite')
  const styles = sheet('./styles.css')
  expect(declarations(styles, '.geometry-dimensions')).toMatchObject({
    'grid-template-columns': 'repeat(2, minmax(0, 1fr)) auto',
  })
  expect(declarations(styles, '.field-grid.figma-sizing-modes')).toMatchObject({
    'grid-template-columns': 'repeat(2, minmax(0, 1fr))',
  })
  const figma = sheet('./figma-editor-workspace.css')
  expect(declarations(figma, '.figma-sizing-modes > .figma-sizing-mode-field')).toMatchObject({
    'margin-top': '0',
  })
})
