// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { ExportPanel } from './ExportPanel'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import { MultiSelectionExportPanel } from './MultiSelectionExportPanel'

let root: Root
let editor: Editor

beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div>'
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
})

afterEach(async () => {
  await act(async () => root?.unmount())
  editor?.dispose()
  interfacePreference.reset()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

test('#5262 MultiSelectionExportPanel Sketch exposes WebP/TIFF/HEIC/PDF vector formats', async () => {
  const doc = blank('Multi formats')
  const a = node('rectangle', 0, 0, 40, 40)
  const b = node('rectangle', 50, 0, 40, 40)
  a.exportSettings = [{ id: 'a', format: 'png', scale: 1, suffix: '' }]
  b.exportSettings = [{ id: 'b', format: 'png', scale: 1, suffix: '' }]
  doc.nodes = { [a.id]: a, [b.id]: b }
  doc.pages[0].children = [a.id, b.id]
  editor = new Editor(doc)
  root = createRoot(document.getElementById('root')!)
  await act(async () => {
    root.render(<MultiSelectionExportPanel editor={editor} nodes={[a, b]} sketch removeStacks={false} />)
  })
  const trigger = document.querySelector<HTMLButtonElement>('[data-testid="multi-export-format-0"]')!
  await act(async () => { trigger.click() })
  const menu = document.body.querySelector<HTMLElement>('[data-testid="multi-export-format-menu-0"]')!
  expect([...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(option => option.dataset.value))
    .toEqual(expect.arrayContaining(['png', 'jpeg', 'webp', 'svg', 'pdf-vector', 'pdf', 'tiff', 'heic']))
})

test('#5262 ExportPanel artboard export applies only to page scope and JPEG slice keeps background controls', async () => {
  const doc = blank('Export scope')
  doc.schemaVersion = 10
  const frame = node('frame', 0, 0, 100, 80)
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  editor = new Editor(doc)
  root = createRoot(document.getElementById('root')!)
  await act(async () => { root.render(<ExportPanel editor={editor} initialTarget="page" onClose={() => {}} />) })
  expect(document.body.textContent).toContain('分别导出勾选的画板')
  const radios = [...document.querySelectorAll<HTMLInputElement>('input[name="export-target"]')]
  await act(async () => { radios[2].click() })
  expect(document.body.textContent).not.toContain('分别导出勾选的画板')
  const formatTrigger = document.querySelector<HTMLButtonElement>('button[aria-label="导出图像格式"]')!
  await act(async () => { formatTrigger.click() })
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="导出图像格式"] [role="option"][data-value="jpeg"]')!.click()
  })
  expect(document.querySelector('input[aria-label="使用切片背景色"]')).not.toBeNull()
})
