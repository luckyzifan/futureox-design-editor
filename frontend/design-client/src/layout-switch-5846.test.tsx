// Focused layout-switch cleanup contracts for #5846. jsdom + real Editor only.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { batchRenameSnapshot, requestBatchRename } from './batch-rename-session'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import { installDom } from './test-dom'
import { requestTextLinkDialog, TextLinkDialog } from './TextLinkDialog'
import { reconcileUiModeTool, resetUiModeRuntime } from './ui-mode-switch-cleanup'
import { isVectorBranchArmed, setVectorBranchArmed } from './vector-editing-depth'

let dom: ReturnType<typeof installDom>
let root: Root
let editor: Editor

beforeEach(async () => {
  dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLTextAreaElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent',
    'FocusEvent', 'localStorage',
  ])
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const doc = blank('Layout cleanup')
  const text = node('text', 0, 0, 120, 24)
  text.text = 'Link'
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  editor = new Editor(doc)
  editor.select([text.id])
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  interfacePreference.reset()
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('TextLinkDialog dismisses on layout switch and reopens in either layout', async () => {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root.render(<TextLinkDialog editor={editor} />))
  await act(async () => { requestTextLinkDialog(editor, editor.state.selection, '') })
  expect(document.querySelector('.text-link-dialog')).not.toBeNull()

  await act(async () => { interfacePreference.set({ uiMode: 'sketch' }) })
  expect(document.querySelector('.text-link-dialog')).toBeNull()
  await act(async () => { requestTextLinkDialog(editor, editor.state.selection, '') })
  expect(document.querySelector('.text-link-dialog')).not.toBeNull()

  await act(async () => { interfacePreference.set({ uiMode: 'figma' }) })
  expect(document.querySelector('.text-link-dialog')).toBeNull()
})

test('layout runtime reset closes batch rename and Sketch rejects the Figma-only shape builder tool', () => {
  requestBatchRename(editor)
  expect(batchRenameSnapshot(editor)).not.toBeNull()
  resetUiModeRuntime(editor)
  expect(batchRenameSnapshot(editor)).toBeNull()

  editor.set({ tool: 'shape-builder' })
  reconcileUiModeTool(editor, 'figma')
  expect(editor.state.tool).toBe('shape-builder')
  reconcileUiModeTool(editor, 'sketch')
  expect(editor.state.tool).toBe('select')
})

test('#6103 layout runtime reset clears Sketch grid and vector branch armed state on Figma entry', () => {
  editor.set({ grid: true })
  setVectorBranchArmed(editor, true)
  expect(editor.state.grid).toBe(true)
  expect(isVectorBranchArmed(editor)).toBe(true)
  resetUiModeRuntime(editor, 'figma')
  expect(editor.state.grid).toBe(false)
  expect(isVectorBranchArmed(editor)).toBe(false)
})
