// @vitest-environment jsdom
import { afterEach, expect, test } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Inspector } from './Inspector'
import { VectorEditBar } from './VectorEditOverlay'
import { Editor } from './engine'
import { dispatchEditorCommand } from './editor-commands'
import { editableNetwork } from './editable-network'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
let host: HTMLDivElement | null = null
const editors: Editor[] = []

afterEach(() => {
  if (root) act(() => root!.unmount())
  root = null
  host?.remove()
  host = null
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})

function mount(editor: Editor) {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const active = editor.state.doc.nodes[editor.state.selection[0]]
  act(() => { root!.render(<><Inspector editor={editor} />
    {active && editor.state.tool === 'vector' && <VectorEditBar editor={editor} node={active} tool="vector" locale="zh-CN" />}
  </>) })
  return host
}

test('Figma vector edit shows the anchor panel and commits a mirrored point', () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const doc = blank('figma-points')
  const rect = node('rectangle', 20, 30, 80, 60)
  doc.nodes = { [rect.id]: rect }
  doc.pages[0].children = [rect.id]
  const editor = new Editor(doc)
  editors.push(editor)
  const draft = editableNetwork(rect, true)
  editor.select([rect.id])
  editor.set({ tool: 'vector', editingVertex: draft.vertices[0].id, editingVertices: [draft.vertices[0].id] })
  const view = mount(editor)
  expect(view.querySelector('[data-testid="vector-point-controls"]')).not.toBeNull()
  expect(view.querySelector('[data-testid="vector-network-stats"]')?.textContent).toMatch(/4 点/)
  const mirror = view.querySelector('button[data-testid="vector-point-mode-mirrored"]') as HTMLButtonElement
  expect(mirror.disabled).toBe(false)
  act(() => { mirror.click() })
  const network = editor.state.doc.nodes[rect.id].network
  expect(network?.curveModes?.[draft.vertices[0].id]).toBe('mirrored')
  const scissors = view.querySelector('[role="toolbar"][data-testid="vector-edit-toolbar"] [data-tool="cut"]') as HTMLButtonElement
  act(() => { scissors.click() })
  expect(editor.state.tool).toBe('cut')
})

test('boolean strip switches the live operation, selects an operand, and undoes', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const doc = blank('boolean-ux')
  const back = node('rectangle', 0, 0, 80, 80)
  const front = node('rectangle', 30, 20, 70, 70)
  back.name = '底'
  front.name = '盖'
  doc.nodes = { [back.id]: back, [front.id]: front }
  doc.pages[0].children = [back.id, front.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([back.id, front.id])
  await act(async () => { await dispatchEditorCommand(editor, 'boolean-union') })
  const booleanId = editor.state.selection[0]
  expect(editor.state.doc.nodes[booleanId].booleanOperation).toBe('union')
  const before = editor.state.doc
  const view = mount(editor)
  const subtract = view.querySelector('[data-boolean-op="subtract"]') as HTMLButtonElement
  act(() => { subtract.click() })
  expect(editor.state.doc.nodes[booleanId].booleanOperation).toBe('subtract')
  expect(view.querySelector('[data-testid="boolean-inspector-section"]')?.getAttribute('data-boolean-operation')).toBe('subtract')
  const child = view.querySelector('[data-testid="boolean-child"]') as HTMLButtonElement
  const childId = child.getAttribute('data-node-id')!
  act(() => { child.click() })
  expect(editor.state.selection).toEqual([childId])
  expect(view.querySelector('[data-testid="boolean-parent-banner"]')?.getAttribute('data-parent-id')).toBe(booleanId)
  const x = editor.state.doc.nodes[childId].transform[4]
  act(() => { editor.update([childId], target => { target.transform[4] = x + 15 }, '移动布尔子层') })
  expect(editor.state.doc.nodes[booleanId].booleanOperation).toBe('subtract')
  expect(editor.state.doc.nodes[booleanId].children).toContain(childId)
  expect(editor.state.doc.nodes[childId].transform[4]).toBe(x + 15)
  act(() => { editor.undo(); editor.undo() })
  expect(editor.state.doc.nodes[booleanId].booleanOperation).toBe('union')
  expect(editor.state.doc.nodes[childId].transform[4]).toBe(x)
  expect(editor.state.doc).toEqual(before)
})
