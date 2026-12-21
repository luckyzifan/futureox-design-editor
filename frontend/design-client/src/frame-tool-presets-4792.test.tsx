// @vitest-environment jsdom
// Issue #4792: frame-tool presets in Figma and Sketch, Sketch phone catalogue
// freshness/search width, and localized boolean layer naming/duplicate picker.
// Mounted React/DOM and stylesheet contracts only; no Electron acceptance claimed.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import postcss from 'postcss'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { blank, node, paint } from './model'
import { PendingEditContext } from './pending-edit-context'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

beforeEach(() => {
  interfacePreference.reset()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  document.body.replaceChildren()
  interfacePreference.reset()
})

async function mount(doc = blank('4792')) {
  editor = new Editor(doc)
  await act(async () => {
    root!.render(<PendingEditContext.Provider value={editor!}><Inspector editor={editor!} /></PendingEditContext.Provider>)
  })
  return editor
}

function presetButton(panel: HTMLElement, name: string) {
  return [...panel.querySelectorAll<HTMLButtonElement>('.sketch-frame-template-list button')]
    .find(button => button.querySelector('span')?.textContent === name)
}

test('#4792 Figma frame tool shows phone/tablet/desktop/watch presets with orientation and creates a frame', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const current = await mount()
  await act(async () => { current.set({ tool: 'frame', selection: [] }) })
  const panel = host!.querySelector<HTMLElement>('.inspector[aria-label="Frame templates"]')!
  expect(panel).not.toBeNull()
  const headings = [...panel.querySelectorAll('.sketch-frame-template-list h3')].map(heading => heading.textContent)
  expect(headings).toEqual(expect.arrayContaining(['Phone', 'Tablet', 'Desktop', 'Watch']))
  expect(panel.textContent).toContain('iPhone 16')
  expect(panel.textContent).toContain('iPhone 17')
  expect(panel.textContent).toContain('iPad Pro 11"')
  expect(panel.textContent).toContain('MacBook Pro 14"')
  const search = panel.querySelector<HTMLInputElement>('input[aria-label="Search frame presets"]')!
  expect(search.placeholder).toBe('Search name or size')

  expect(presetButton(panel, 'iPhone 16')?.querySelector('small')?.textContent).toBe('393 × 852')
  const swap = panel.querySelector<HTMLInputElement>('input[type="checkbox"]')!
  await act(async () => { swap.click() })
  expect(presetButton(panel, 'iPhone 16')?.querySelector('small')?.textContent).toBe('852 × 393')
  await act(async () => { presetButton(panel, 'iPhone 16')!.click() })
  const created = current.state.doc.nodes[current.state.selection[0]]
  expect(created).toMatchObject({ kind: 'frame', name: 'iPhone 16', width: 852, height: 393 })
  expect(current.state.tool).toBe('select')
  await act(async () => { current.undo() })
  expect(current.state.doc.pages[0].children).toEqual([])
})

test('#4792 Sketch frame tool shows current iPhone presets and the search field owns a full row', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const current = await mount()
  await act(async () => { current.set({ tool: 'frame', selection: [] }) })
  const panel = host!.querySelector<HTMLElement>('.inspector[aria-label="Frame templates"]')!
  expect(panel).not.toBeNull()
  const search = panel.querySelector<HTMLInputElement>('input[aria-label="Search frame presets"]')!
  expect(search.placeholder).toBe('Search name or size')
  const phoneButtons = [...panel.querySelectorAll<HTMLButtonElement>('[data-frame-category="phone"] button')]
    .map(button => button.querySelector('span')?.textContent)
  expect(phoneButtons.slice(0, 8)).toEqual([
    'iPhone 17', 'iPhone 17 Air', 'iPhone 17 Pro', 'iPhone 17 Pro Max',
    'iPhone 16', 'iPhone 16 Plus', 'iPhone 16 Pro', 'iPhone 16 Pro Max',
  ])
  expect(phoneButtons).toEqual(expect.arrayContaining(['iPhone 15', 'iPhone 15 Pro Max', 'iPhone 14', 'iPhone 14 Pro Max']))

  const css = postcss.parse(readFileSync(resolve(process.cwd(), 'src/sketch-variants.css'), 'utf8'))
  let inputDeclarations: Record<string, string> | undefined
  css.walkRules(rule => {
    if (!rule.selector.includes('.sketch-frame-template-tools input:not([type])')) return
    inputDeclarations = Object.fromEntries(rule.nodes
      .filter(node => node.type === 'decl')
      .map(node => [node.prop, node.value]))
  })
  expect(inputDeclarations).toMatchObject({ width: '100%', flex: '1 1 100%' })
})

test('#4792 English Figma booleans use localized names and show no duplicate operation dropdown', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const doc = blank('4792 boolean')
  doc.schemaVersion = 4
  const a = node('rectangle', 0, 0, 80, 80), b = node('ellipse', 30, 30, 80, 80)
  a.fills = [paint('#ff0000')]; b.fills = [paint('#0000ff')]
  doc.nodes = { [a.id]: a, [b.id]: b }
  doc.pages[0].children = [a.id, b.id]
  const current = await mount(doc)
  await act(async () => { current.select([a.id, b.id]); current.group(false, 'union') })
  const result = current.state.doc.nodes[current.state.selection[0]]
  expect(result).toMatchObject({ name: 'Union', booleanOperation: 'union' })
  const section = host!.querySelector<HTMLElement>('[data-testid="boolean-inspector-section"]')!
  expect(section.querySelector('button[role="combobox"]')).toBeNull()
  expect([...section.querySelectorAll('.boolean-op-strip button')].map(button => button.textContent)).toEqual([
    'Union', 'Subtract', 'Intersect', 'Exclude',
  ])
  await act(async () => { interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' }) })
  await act(async () => { current.undo(); current.select([a.id, b.id]); current.group(false, 'subtract') })
  expect(current.state.doc.nodes[current.state.selection[0]].name).toBe('减去')
})
