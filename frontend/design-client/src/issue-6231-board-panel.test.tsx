// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { BoardPanel } from './BoardPanel'
import { boardObjects } from './board-tools'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank } from './model'

let mount: HTMLDivElement
let root: Root
let editor: Editor | undefined

beforeEach(() => {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor?.dispose()
  editor = undefined
  mount.remove()
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('#6231 BoardPanel rounds fractional table row input before resizing', async () => {
  const doc = blank('Table')
  doc.schemaVersion = 10
  const table = boardObjects('table', { x: 0, y: 0, width: 320, height: 160 }, 'en', { rows: 2, columns: 2 })
  for (const n of table.nodes) doc.nodes[n.id] = n
  doc.pages[0].children = [table.root]
  editor = new Editor(doc)
  const notify = vi.spyOn(editor, 'notify')
  await act(async () => {
    root.render(<BoardPanel editor={editor!} node={editor!.state.doc.nodes[table.root]} />)
  })
  const rows = mount.querySelector<HTMLInputElement>('input[aria-label="Rows"]')!
  expect(rows).not.toBeNull()
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    setter.call(rows, '2.5')
    rows.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => {
    rows.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }))
  })
  expect(notify).not.toHaveBeenCalled()
  expect(editor.state.doc.nodes[table.root].board).toEqual({ kind: 'table', rows: 3, columns: 2 })
  expect(editor.state.doc.nodes[table.root].children).toHaveLength(6)
})
