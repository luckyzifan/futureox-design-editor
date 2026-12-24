// @vitest-environment jsdom
// Focused #5849 regression: a Libraries shared-style apply must not be blocked
// by an invalid live property-preview draft in the color picker.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Inspector } from './Inspector'
import { Editor } from './engine'
import { blank, node, paint } from './model'
import { emptySystem } from './design-system'
import { interfacePreference } from './interface-preference'
import { PendingEditContext } from './pending-edit-context'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined
let nodeId = ''

beforeEach(() => {
  document.body.replaceChildren()
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const doc = blank('Libraries invalid preview')
  doc.schemaVersion = 6
  const rect = node('rectangle', 0, 0, 80, 60)
  rect.fills[0].color = '#123456'
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const system = doc.designSystem = emptySystem()
  system.collections.colors = { name: 'Colors', defaultMode: 'Light', modes: ['Light'] }
  system.styles.brand = { name: 'Brand Blue', kind: 'paint', value: [paint('#0055ff')] }
  nodeId = rect.id
  editor = new Editor(doc)
  editor.select([nodeId])
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  host?.remove()
  host = undefined
  editor?.dispose()
  editor = undefined
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

async function click(element: Element) {
  await act(async () => element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })))
}

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function button(label: string) {
  return [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find(item => item.textContent === label || item.getAttribute('aria-label') === label)!
}

test('#5849 Libraries shared-style apply cancels an invalid property preview draft before applying', async () => {
  const current = editor!
  await act(async () => {
    root!.render(<PendingEditContext.Provider value={current}><Inspector editor={current} /></PendingEditContext.Provider>)
  })
  await click(button('颜色'))
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')
  expect(dialog()).toBeTruthy()
  await type(document.querySelector<HTMLInputElement>('input[aria-label="填充颜色值"]')!, '#zz')
  expect(current.propertyPreviewActive).toBe(true)
  expect(current.state.doc.nodes[nodeId].fills[0].color).toBe('#123456')

  await click(button('资料库'))
  const swatch = [...document.querySelectorAll<HTMLButtonElement>('.property-color-libraries button')]
    .find(item => item.getAttribute('title') === 'Brand Blue')!
  expect(swatch).toBeTruthy()
  await click(swatch)
  expect(current.propertyPreviewActive).toBe(false)
  expect(current.state.doc.nodes[nodeId].styleRefs?.fills).toBe('brand')
  expect(current.authoredDocument.nodes[nodeId].styleRefs?.fills).toBe('brand')
})
