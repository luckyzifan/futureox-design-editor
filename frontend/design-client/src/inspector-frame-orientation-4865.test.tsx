// @vitest-environment jsdom
// Issue #4865: Figma Inspector exposes the frame portrait/landscape swap.
// Mounted React/DOM contract only; no real Electron acceptance is claimed.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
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

test('#4865 Figma Inspector swaps a selected frame between portrait and landscape', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const doc = blank('Orientation')
  const frame = node('frame', 0, 0, 402, 874)
  frame.name = 'Mobile Frame'
  doc.nodes = { [frame.id]: frame }
  doc.pages[0].children = [frame.id]
  editor = new Editor(doc)
  editor.select([frame.id])
  const current = editor
  await act(async () => {
    root!.render(<PendingEditContext.Provider value={current}><Inspector editor={current} /></PendingEditContext.Provider>)
  })
  const button = host!.querySelector<HTMLButtonElement>('[data-testid="geometry-change-orientation"]')!
  expect(button).not.toBeNull()
  expect(button.getAttribute('aria-label')).toBe('Change Orientation')
  expect(button.disabled).toBe(false)
  await act(async () => { button.click() })
  expect(current.state.doc.nodes[frame.id]).toMatchObject({ width: 874, height: 402 })
  await act(async () => { host!.querySelector<HTMLButtonElement>('[data-testid="geometry-change-orientation"]')!.click() })
  expect(current.state.doc.nodes[frame.id]).toMatchObject({ width: 402, height: 874 })
})

test('#4865 Figma Inspector keeps the swap unavailable for non-frame layers', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const doc = blank('Orientation rect')
  const rect = node('rectangle', 0, 0, 120, 80)
  doc.nodes = { [rect.id]: rect }
  doc.pages[0].children = [rect.id]
  editor = new Editor(doc)
  editor.select([rect.id])
  const current = editor
  await act(async () => {
    root!.render(<PendingEditContext.Provider value={current}><Inspector editor={current} /></PendingEditContext.Provider>)
  })
  expect(host!.querySelector('[data-testid="geometry-change-orientation"]')).toBeNull()
})
