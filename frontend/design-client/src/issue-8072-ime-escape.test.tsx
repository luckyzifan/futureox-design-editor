// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, paint } from './model'
import { PendingEditContext } from './pending-edit-context'
import { SketchLayerStyle } from './SketchLayerStyle'
import { SketchMultiLayerStylePicker } from './SketchMultiLayerStylePicker'

let host: HTMLDivElement
let root: Root
const editors: Editor[] = []

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root.unmount())
  host.remove()
  for (const editor of editors.splice(0)) editor.dispose()
  localStorage.clear()
  interfacePreference.reset()
  document.body.replaceChildren()
})

function makeEditor() {
  const doc = blank('Issue 8072 IME Escape')
  doc.schemaVersion = 38
  doc.designSystem = emptySystem()
  const rect = node('rectangle', 0, 0, 40, 40)
  rect.fills = [paint('#ff0000')]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = new Editor(doc)
  editors.push(editor)
  return { editor, rect }
}

async function render(element: React.ReactNode) {
  await act(async () => { root.render(element) })
  await act(async () => { await Promise.resolve() })
}

function dispatchEscape(target: HTMLElement, options: { isComposing?: boolean; keyCode?: number } = {}) {
  const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, isComposing: options.isComposing ?? false })
  if (options.keyCode !== undefined) Object.defineProperty(event, 'keyCode', { value: options.keyCode })
  target.dispatchEvent(event)
}

function styleNameInput() {
  return host.querySelector<HTMLInputElement>('input[aria-label="Layer style name"]')
}

async function openCreateForm() {
  const createButton = [...host.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Create')
  expect(createButton).toBeTruthy()
  await act(async () => { createButton!.click() })
  const input = styleNameInput()
  expect(input).not.toBeNull()
  return input!
}

describe('#8072 inline style create form IME Escape', () => {
  test('does not close the inline style create form on IME composition Escape', async () => {
    const cases: Array<{ name: string; element: (editor: Editor, rect: ReturnType<typeof node>) => React.ReactNode }> = [
      {
        name: 'SketchLayerStyle',
        element: (editor, rect) => (
          <PendingEditContext.Provider value={editor}>
            <SketchLayerStyle editor={editor} node={rect} />
          </PendingEditContext.Provider>
        ),
      },
      {
        name: 'SketchMultiLayerStylePicker',
        element: (editor, rect) => (
          <PendingEditContext.Provider value={editor}>
            <SketchMultiLayerStylePicker editor={editor} nodes={[rect]} />
          </PendingEditContext.Provider>
        ),
      },
    ]

    for (const { name, element } of cases) {
      const { editor, rect } = makeEditor()
      await render(element(editor, rect))
      const input = await openCreateForm()

      // IME candidate cancellation: Escape during composition must keep the form open.
      for (const options of [{ isComposing: true }, { keyCode: 229 }]) {
        await act(async () => { dispatchEscape(input, options) })
        expect(styleNameInput(), `${name} closed on composition Escape ${JSON.stringify(options)}`).toBe(input)
      }

      // Control: a non-composing Escape still closes the form.
      await act(async () => { dispatchEscape(input) })
      expect(styleNameInput(), `${name} did not close on plain Escape`).toBeNull()
    }
  })
})
