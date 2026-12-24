// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import { PendingEditContext } from './pending-edit-context'

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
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
})

test('#6246 multi-selection inspector rotates only the top-selected parent, not its selected child twice', async () => {
  const doc = blank('Parent child inspector')
  const parent = node('frame', 0, 0, 200, 200)
  const child = node('rectangle', 20, 20, 40, 40)
  parent.children = [child.id]
  doc.nodes = { [parent.id]: parent, [child.id]: child }
  doc.pages[0].children = [parent.id]
  editor = new Editor(doc)
  editor.select([parent.id, child.id])
  expect(editor.topSelection()).toEqual([parent.id])
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const errors: unknown[][] = []
  const error = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); error(...args) })
  await act(async () => {
    root!.render(
      <PendingEditContext.Provider value={editor!}>
        <Inspector editor={editor!} />
      </PendingEditContext.Provider>,
    )
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  const input = host.querySelector<HTMLInputElement>('input[aria-label="旋转 °"]')
  expect(input).not.toBeNull()
  await act(async () => {
    input!.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '-45')
    input!.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
  const parentTransform = editor.state.doc.nodes[parent.id].transform
  expect(parentTransform).not.toEqual(parent.transform)
  expect(editor.state.doc.nodes[child.id].transform).toEqual(child.transform)
  const { decomposeLayerMatrix } = await import('./rotation-field')
  const parentState = decomposeLayerMatrix(parentTransform)
  const childWorld = decomposeLayerMatrix([...parentTransform])
  expect(Math.abs(parentState.rotation)).toBeCloseTo(45, 6)
  expect(Math.abs(childWorld.rotation)).toBeCloseTo(Math.abs(parentState.rotation), 6)
  expect(Math.abs(childWorld.rotation)).not.toBeCloseTo(90, 3)
  expect(errors).toEqual([])
})
