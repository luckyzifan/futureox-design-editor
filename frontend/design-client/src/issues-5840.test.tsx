// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, defaultSizing, defaultTextStyle, node } from './model'
import { SketchMakeGridDialog } from './SketchMakeGridDialog'
import { adjustMakeGridPreview, requestMakeGrid } from './sketch-make-grid'
import { sizeSelectionToFill } from './sketch-sizing-commands'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
const editors: Editor[] = []
afterEach(async () => {
  if (root) await act(async () => { root?.unmount() })
  root = null
  document.body.replaceChildren()
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})

test('#5840 Make Grid dialog subscribes to canvas preview values before submitting', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Mock grid dialog')
  const item = node('rectangle', 30, 40, 40, 30)
  doc.nodes = { [item.id]: item }
  doc.pages[0].children = [item.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([item.id])
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root!.render(<SketchMakeGridDialog editor={editor} />) })
  await act(async () => { requestMakeGrid(editor) })
  const dialog = document.querySelector('[data-testid="make-grid-dialog"]')!
  expect(dialog).not.toBeNull()
  expect(dialog.querySelector('input[type="number"]')).toBeNull()
  const inputs = () => [...dialog.querySelectorAll<HTMLInputElement>('input[role="spinbutton"]')]
  const ime = new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})
  Object.defineProperty(ime,'keyCode',{value:229})
  await act(async()=>{inputs()[0].dispatchEvent(ime)})
  expect(dialog.isConnected).toBe(true)
  expect(inputs().map(input => input.value)).toEqual(['2', '2', '16', '16'])

  await act(async () => {
    expect(adjustMakeGridPreview(editor, { rows: 3, columns: 4, gapX: 5, gapY: 7 })).toBe(true)
  })
  expect(inputs().map(input => input.value)).toEqual(['3', '4', '5', '7'])

  await act(async () => {
    dialog.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
  expect(editor.state.selection).toHaveLength(12)
  expect(editor.state.doc.pages[0].children).toHaveLength(12)
})

test('#5840 stack fill/relative width on text sets wrap through applyWholeTextStyle', () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('Text stack sizing')
  doc.schemaVersion = 38
  const stack = node('frame', 0, 0, 320, 120)
  stack.layout = { ...defaultLayout(), mode: 'horizontal', wrap: false }
  const text = node('text', 0, 0, 80, 30)
  text.text = 'Hello world'
  text.textStyle = { ...defaultTextStyle(), wrap: false }
  text.sizing = { ...defaultSizing(), width: 'relative', widthRatio: 0.25, height: 'fixed' }
  stack.children = [text.id]
  doc.nodes = { [stack.id]: stack, [text.id]: text }
  doc.pages[0].children = [stack.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([text.id])
  expect(sizeSelectionToFill(editor, ['height'])).toBe(true)
  expect(editor.state.doc.nodes[text.id].sizing?.width).toBe('relative')
  expect(editor.state.doc.nodes[text.id].textStyle?.wrap).toBe(true)
  expect(sizeSelectionToFill(editor, ['width'])).toBe(true)
  expect(editor.state.doc.nodes[text.id].sizing?.width).toBe('fill')
  expect(editor.state.doc.nodes[text.id].textStyle?.wrap).toBe(true)
})
