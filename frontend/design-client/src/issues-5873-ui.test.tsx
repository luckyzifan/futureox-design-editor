// @vitest-environment jsdom
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { MultiSelectionLayoutControls } from './MultiSelectionLayoutControls'
import { blank, defaultLayout, node } from './model'
import { PendingEditContext } from './pending-edit-context'
import { sketchReservesSpace } from './sketch-container-sizing'

let root: Root | undefined
let editor: Editor | undefined
let host: HTMLDivElement | undefined

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  interfacePreference.reset()
  document.body.replaceChildren()
})

function Harness({ target, ids }: { target: Editor; ids: string[] }) {
  const doc = useSyncExternalStore(target.subscribe, () => target.state.doc)
  const nodes = ids.map(id => doc.nodes[id]).filter(Boolean)
  return <PendingEditContext.Provider value={target}>
    <MultiSelectionLayoutControls editor={target} nodes={nodes} sketch />
  </PendingEditContext.Provider>
}

test('#5873 Sketch multi-selection inspector toggles preserve space when hidden on all stack items', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const doc = blank('Multi preserve space')
  const stack = node('frame', 0, 0, 200, 40)
  stack.layout = { ...defaultLayout(), mode: 'horizontal', gap: 0 }
  const a = node('rectangle', 0, 0, 40, 20)
  const b = node('rectangle', 40, 0, 40, 20)
  stack.children = [a.id, b.id]
  doc.nodes = { [stack.id]: stack, [a.id]: a, [b.id]: b }
  doc.pages[0].children = [stack.id]
  editor = new Editor(doc)
  editor.select([a.id, b.id])
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root!.render(<Harness target={editor!} ids={[a.id, b.id]} />) })
  const toggle = host.querySelector<HTMLInputElement>('input[aria-label="隐藏时保留空间"]')!
  expect(toggle).not.toBeNull()
  expect(toggle.checked).toBe(false)
  await act(async () => { toggle.click() })
  expect(sketchReservesSpace(editor.state.doc, editor.state.doc.nodes[a.id])).toBe(true)
  expect(sketchReservesSpace(editor.state.doc, editor.state.doc.nodes[b.id])).toBe(true)
  expect(toggle.checked).toBe(true)
  await act(async () => { toggle.click() })
  expect(sketchReservesSpace(editor.state.doc, editor.state.doc.nodes[a.id])).toBe(false)
  expect(sketchReservesSpace(editor.state.doc, editor.state.doc.nodes[b.id])).toBe(false)
})
