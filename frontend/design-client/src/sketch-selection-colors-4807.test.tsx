// @vitest-environment jsdom
// Regression contracts for #4807: Sketch Selection Colors gear menu layout,
// one undo transaction per opacity slider drag, and spaced multi-select labels.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import postcss from 'postcss'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { MultiStylePanel } from './MultiStylePanel'
import { PendingEditContext } from './pending-edit-context'
import { SelectionColorsPanel } from './SelectionColorsPanel'
import { interfacePreference } from './interface-preference'
import { blank, node, paint } from './model'
import { stylePropertyLabel } from './property-interface-messages'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  interfacePreference.reset()
  document.body.replaceChildren()
})

function makeEditor() {
  const doc = blank('Selection colors 4807')
  const a = node('rectangle', 0, 0, 40, 40)
  a.fills = [{ ...paint('#ff0000'), opacity: 1 }]
  const b = node('rectangle', 60, 0, 40, 40)
  b.fills = [{ ...paint('#ff0000'), opacity: 0.5 }]
  doc.nodes[a.id] = a
  doc.nodes[b.id] = b
  doc.pages[0].children = [a.id, b.id]
  editor = new Editor(doc)
  editor.select([a.id, b.id])
  return { a, b, editor }
}

async function render(element: React.ReactElement) {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root?.render(element))
  return host
}

test('Sketch settings menu positions the container and leaves both labels independently clickable', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const css = readFileSync(new FileURL('./sketch-workspace.css', import.meta.url), 'utf8')
  const sheet = postcss.parse(css)
  const menuRules: postcss.Rule[] = []
  const labelRules: postcss.Rule[] = []
  sheet.walkRules(rule => {
    const selector = rule.selector.replace(/\s+/g, ' ').trim()
    if (selector.endsWith('.sketch-selection-color-settings-menu')) menuRules.push(rule)
    if (selector.endsWith('.sketch-selection-color-settings label') || selector.endsWith('.sketch-selection-color-settings-menu label')) labelRules.push(rule)
  })
  expect(menuRules.length).toBeGreaterThanOrEqual(2)
  for (const rule of menuRules) {
    const props = Object.fromEntries(rule.nodes.filter((item): item is postcss.Declaration => item.type === 'decl')
      .map(item => [item.prop, item.value]))
    expect(props).toMatchObject({ position: 'absolute', display: 'flex', 'flex-direction': 'column' })
    expect(props.background).toBeTruthy()
    expect(props.border).toBeTruthy()
  }
  expect(labelRules.length).toBeGreaterThanOrEqual(2)
  for (const rule of labelRules) {
    expect(rule.nodes.some(item => item.type === 'decl' && item.prop === 'position')).toBe(false)
  }

  const { editor: current } = makeEditor()
  const view = await render(
    <PendingEditContext.Provider value={current}><SelectionColorsPanel editor={current} /></PendingEditContext.Provider>,
  )
  const details = view.querySelector<HTMLDetailsElement>('.sketch-selection-color-settings')!
  details.open = true
  await act(async () => { details.dispatchEvent(new Event('toggle')) })
  const menu = document.body.querySelector<HTMLElement>('.sketch-selection-color-settings-menu')!
  expect(menu).not.toBeNull()
  expect(menu.parentElement).toBe(document.body)
  const labels = [...menu.querySelectorAll<HTMLLabelElement>('label')]
  expect(labels).toHaveLength(2)
  expect(labels.map(label => label.textContent?.trim())).toEqual(['合并不透明度', '自动折叠较长的颜色列表'])
  for (const label of labels) expect(label.querySelector('input[type="checkbox"]')).not.toBeNull()
  const combine = menu.querySelector<HTMLInputElement>('input[aria-label="合并不透明度"]')!
  await act(async () => { combine.click() })
  expect(interfacePreference.getSnapshot().sketchSelectionColorsCombineOpacity).toBe(true)
  // Re-open the portaled menu to toggle the second preference independently.
  details.open = true
  await act(async () => { details.dispatchEvent(new Event('toggle')) })
  const menu2 = document.body.querySelector<HTMLElement>('.sketch-selection-color-settings-menu')!
  const autoCollapse = [...menu2.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
    .find(input => input.getAttribute('aria-label') !== '合并不透明度')!
  await act(async () => { autoCollapse.click() })
  expect(interfacePreference.getSnapshot().sketchSelectionColorsAutoCollapse).toBe(false)
})

test('opacity slider drag commits one undo transaction and cancellation restores the starting values', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en', sketchSelectionColorsCombineOpacity: true })
  const { a, b, editor: current } = makeEditor()
  const view = await render(
    <PendingEditContext.Provider value={current}><SelectionColorsPanel editor={current} /></PendingEditContext.Provider>,
  )
  const before = current.state.doc
  const slider = () => view.querySelector<HTMLElement>('[role="slider"].sketch-selection-opacity-slider')!
  slider().getBoundingClientRect = () => ({
    left: 0, top: 0, right: 100, bottom: 18, width: 100, height: 18, x: 0, y: 0, toJSON() {},
  })
  const pointer = async (target: EventTarget, type: string, clientX = 75) => {
    await act(async () => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY: 9, button: 0 })
      Object.defineProperties(event, { pointerId: { value: 7 }, isPrimary: { value: true } })
      target.dispatchEvent(event)
    })
  }
  expect(Number(slider().getAttribute('aria-valuenow'))).toBe(75)
  await pointer(slider(), 'pointerdown', 75)
  await pointer(window, 'pointermove', 65)
  await pointer(window, 'pointermove', 55)
  await pointer(window, 'pointermove', 45)
  expect(current.canUndo).toBe(false)
  expect(current.state.version).toBe(0)
  expect(current.state.doc.nodes[a.id].fills[0].opacity).toBeCloseTo(0.7, 3)
  expect(current.state.doc.nodes[b.id].fills[0].opacity).toBeCloseTo(0.2, 3)
  await pointer(window, 'pointerup', 45)
  expect(current.canUndo).toBe(true)
  expect(current.state.version).toBe(1)
  expect(current.state.doc.nodes[a.id].fills[0].opacity).toBeCloseTo(0.7, 3)
  expect(current.state.doc.nodes[b.id].fills[0].opacity).toBeCloseTo(0.2, 3)
  await act(async () => current.undo())
  expect(current.state.doc).toBe(before)
  expect(current.canUndo).toBe(false)

  const stable = current.state.doc
  await pointer(slider(), 'pointerdown', 75)
  await pointer(window, 'pointermove', 25)
  await pointer(window, 'pointercancel', 25)
  expect(current.state.doc).toBe(stable)
  expect(current.canUndo).toBe(false)
})

test('multi-select fill blend labels keep a separating space in Chinese', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  expect(stylePropertyLabel('fills', 0, '混合模式', 'zh-CN')).toBe('填充 1 混合模式')
  const { a, b, editor: current } = makeEditor()
  const view = await render(
    <PendingEditContext.Provider value={current}>
      <MultiStylePanel editor={current} nodes={[current.state.doc.nodes[a.id], current.state.doc.nodes[b.id]]} field="fills" />
    </PendingEditContext.Provider>,
  )
  const trigger = view.querySelector<HTMLButtonElement>('button[aria-label="填充 1 混合模式"]')
  expect(trigger).not.toBeNull()
  expect(trigger?.closest('label')?.querySelector('span')?.textContent).toBe('填充 1 混合模式')
  expect(view.querySelector('button[aria-label="填充 1混合模式"]')).toBeNull()
})
