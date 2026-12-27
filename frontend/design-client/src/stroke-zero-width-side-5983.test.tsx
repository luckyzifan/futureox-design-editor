// @vitest-environment jsdom
// Issue #5983: Figma four-side single-side selection must survive a temporary
// zero main width, restore on a nonzero width, persist through FD history/JSON,
// and keep the dropdown synchronized after undo.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'
import { blank, node, stroke, validateDocument, type DesignDocument } from './model'
import { forma_decode_json, forma_encode_json } from './generated/design-kernel/design_kernel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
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
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function fixtureDocument(): DesignDocument {
  const doc = blank('Stroke zero width side')
  const shape = node('rectangle', 0, 0, 80, 40)
  shape.strokes = [stroke('#112233', 4)]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  return doc
}

async function renderInspector(doc: DesignDocument) {
  editor = new Editor(doc)
  const shapeId = doc.pages[0].children[0]
  editor.select([shapeId])
  const current = editor
  await act(async () => {
    root!.render(
      <PendingEditContext.Provider value={current}>
        <Inspector editor={current} />
      </PendingEditContext.Provider>,
    )
  })
  return shapeId
}

function trigger(label: string) {
  return host!.querySelector<HTMLButtonElement>(`button[role="combobox"][aria-label="${label}"]`)
}

async function choose(label: string, value: string) {
  const button = trigger(label)
  expect(button, `${label} trigger`).not.toBeNull()
  await act(async () => { button!.click() })
  const option = document.body.querySelector<HTMLButtonElement>(`[role="listbox"][aria-label="${label}"] [role="option"][data-value="${value}"]`)
  expect(option, `${label} option ${value}`).not.toBeNull()
  await act(async () => { option!.click() })
}

async function commitInput(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
}

test('#5983 Figma single-side top survives width 4 -> 0 -> 6, undo/redo and FD persistence', async () => {
  const shapeId = await renderInspector(fixtureDocument())
  const individualToggle = host!.querySelector<HTMLButtonElement>('[data-testid="figma-individual-strokes-toggle"]')!
  expect(individualToggle).not.toBeNull()
  await act(async () => { individualToggle.click() })
  expect(trigger('四边描边')?.dataset.value).toBe('all')
  await choose('四边描边', 'top')
  expect(editor!.state.doc.nodes[shapeId].strokeWeights).toEqual([4, 0, 0, 0])
  expect(editor!.state.doc.nodes[shapeId].strokes[0].strokeSide).toBe('top')

  const widthInput = () => host!.querySelector<HTMLInputElement>('input[aria-label="粗细"]')!
  await commitInput(widthInput(), '0')
  expect(editor!.state.doc.nodes[shapeId].strokes[0].width).toBe(0)
  expect(editor!.state.doc.nodes[shapeId].strokeWeights).toEqual([0, 0, 0, 0])
  expect(editor!.state.doc.nodes[shapeId].strokes[0].strokeSide).toBe('top')
  expect(trigger('四边描边')?.dataset.value).toBe('top')

  await commitInput(widthInput(), '6')
  expect(editor!.state.doc.nodes[shapeId].strokes[0].width).toBe(6)
  expect(editor!.state.doc.nodes[shapeId].strokeWeights).toEqual([6, 0, 0, 0])
  expect(editor!.state.doc.nodes[shapeId].strokes[0].strokeSide).toBe('top')
  expect(trigger('四边描边')?.dataset.value).toBe('top')

  // Undo/redo preserves the explicit side through the all-zero intermediate state.
  await act(async () => { editor!.undo() })
  expect(editor!.state.doc.nodes[shapeId].strokes[0].width).toBe(0)
  expect(editor!.state.doc.nodes[shapeId].strokeWeights).toEqual([0, 0, 0, 0])
  expect(editor!.state.doc.nodes[shapeId].strokes[0].strokeSide).toBe('top')
  await act(async () => { editor!.undo() })
  expect(editor!.state.doc.nodes[shapeId].strokes[0].width).toBe(4)
  expect(editor!.state.doc.nodes[shapeId].strokeWeights).toEqual([4, 0, 0, 0])
  await act(async () => { editor!.redo() })
  expect(editor!.state.doc.nodes[shapeId].strokeWeights).toEqual([0, 0, 0, 0])
  expect(editor!.state.doc.nodes[shapeId].strokes[0].strokeSide).toBe('top')
  await act(async () => { editor!.redo() })
  expect(editor!.state.doc.nodes[shapeId].strokeWeights).toEqual([6, 0, 0, 0])

  // FD binary authored-JSON round-trip keeps both all-zero weights and explicit side.
  const snapshot = structuredClone(editor!.state.doc)
  validateDocument(snapshot)
  const reopened = validateDocument(JSON.parse(forma_decode_json(forma_encode_json(JSON.stringify(snapshot)))))
  expect(reopened.nodes[shapeId].strokeWeights).toEqual([6, 0, 0, 0])
  expect(reopened.nodes[shapeId].strokes[0].strokeSide).toBe('top')
  await act(async () => { editor!.undo() })
  const zeroed = structuredClone(editor!.state.doc)
  validateDocument(zeroed)
  const reopenedZero = validateDocument(JSON.parse(forma_decode_json(forma_encode_json(JSON.stringify(zeroed)))))
  expect(reopenedZero.nodes[shapeId].strokeWeights).toEqual([0, 0, 0, 0])
  expect(reopenedZero.nodes[shapeId].strokes[0].strokeSide).toBe('top')

  const oldSchema = structuredClone(snapshot)
  oldSchema.schemaVersion = 37
  expect(() => validateDocument(oldSchema)).toThrow(/设计文件版本 38/)
  const orphanSide = structuredClone(snapshot)
  delete orphanSide.nodes[shapeId].strokeWeights
  expect(() => validateDocument(orphanSide)).toThrow(/独立四边描边参数无效/)
})

test('#5983 undo after custom -> bottom synchronizes sideSelection to custom', async () => {
  const shapeId = await renderInspector(fixtureDocument())
  const individualToggle = host!.querySelector<HTMLButtonElement>('[data-testid="figma-individual-strokes-toggle"]')!
  await act(async () => { individualToggle.click() })
  await choose('四边描边', 'custom')
  expect(editor!.state.doc.nodes[shapeId].strokeWeights).toEqual([4, 4, 4, 4])
  await choose('四边描边', 'bottom')
  expect(editor!.state.doc.nodes[shapeId].strokeWeights).toEqual([0, 0, 4, 0])
  expect(editor!.state.doc.nodes[shapeId].strokes[0].strokeSide).toBe('bottom')
  await act(async () => { editor!.undo() })
  expect(editor!.state.doc.nodes[shapeId].strokeWeights).toEqual([4, 4, 4, 4])
  expect(trigger('四边描边')?.dataset.value).toBe('custom')
  expect(host!.querySelector('input[aria-label="上边粗细"]')).not.toBeNull()
})
