// @vitest-environment jsdom
import { useState } from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, defaultLayout, node, type AutoLayout } from './model'
import { interfacePreference } from './interface-preference'
import { requestRotateCopies } from './sketch-rotate-copies'
import { SketchRotateCopiesDialog } from './SketchRotateCopiesDialog'
import { SketchStackControls } from './SketchStackControls'

let root: Root | undefined
let editor: Editor | undefined
const host = () => {
  const element = document.createElement('div')
  document.body.append(element)
  root = createRoot(element)
  return element
}
afterEach(() => {
  if (root) act(() => root!.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  document.body.replaceChildren()
  interfacePreference.reset()
})

test('Rotate Copies dialog follows external selection changes through editor.subscribe', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('rotate hud')
  const shape = node('rectangle', 20, 20, 40, 40)
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  editor = new Editor(doc)
  editor.select([shape.id])
  host()
  await act(async () => { root!.render(<SketchRotateCopiesDialog editor={editor!} />) })
  await act(async () => { requestRotateCopies(editor!) })
  expect(document.querySelector('[data-testid="rotate-copies-dialog"]')).not.toBeNull()
  expect(document.querySelector('[role="alert"]')).toBeNull()
  await act(async () => { editor!.select([]) })
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('selection changed')
  expect(document.querySelector<HTMLInputElement>('input[aria-label="Copies"]')!.disabled).toBe(true)
})

test('disabling Sketch wrap clears the residual sketchWrapAlignment field', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  let current: AutoLayout = {
    ...defaultLayout(), mode: 'horizontal', wrap: true, sketchWrapAlignment: 'space-evenly',
  }
  function Harness() {
    const [layout, setLayout] = useState<AutoLayout>(current)
    current = layout
    return <SketchStackControls layout={layout} units={{ x: 1, y: 1 }} suggestions={null}
      update={patch => setLayout(previous => ({ ...previous, ...patch }))}
      setOrder={() => {}} remove={() => {}} />
  }
  host()
  await act(async () => { root!.render(<Harness />) })
  const wrap = document.querySelector<HTMLButtonElement>('button[aria-label="Wrap items in stack"]')!
  await act(async () => { wrap.click() })
  expect(current.wrap).toBe(false)
  expect(current.sketchWrapAlignment).toBeUndefined()
})
