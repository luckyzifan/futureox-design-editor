// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { ExportPanel } from './ExportPanel'
import { Editor } from './engine'
import { blank, node } from './model'
import { interfacePreference } from './interface-preference'

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let editor: Editor | undefined
const mount = () => {
  const host = document.createElement('div')
  host.id = 'root'
  document.body.append(host)
  return host
}

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  document.body.innerHTML = ''
  interfacePreference.reset()
  vi.restoreAllMocks()
})

async function renderPanel(onClose = vi.fn()) {
  const doc = blank('Export Escape')
  const shape = node('rectangle', 0, 0, 80, 60)
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  editor = new Editor(doc)
  editor.select([shape.id])
  const host = mount()
  root = createRoot(host)
  const activeEditor = editor
  function Harness() {
    const [open, setOpen] = useState(true)
    return open ? <ExportPanel editor={activeEditor!} onClose={() => { onClose(); setOpen(false) }} /> : null
  }
  await act(async () => root!.render(<Harness />))
  return { onClose }
}

function escape(target: EventTarget) {
  const event = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })
  target.dispatchEvent(event)
  return event
}

test('#4388 ExportPanel first Escape closes an open format dropdown, second Escape closes the dialog', async () => {
  const { onClose } = await renderPanel()
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"][aria-label="导出图像"]')
  expect(dialog()).not.toBeNull()
  const formatTrigger = () => document.querySelector<HTMLButtonElement>('button[aria-label="导出图像格式"]')!
  await act(async () => { formatTrigger().click() })
  expect(document.querySelector('[role="listbox"][aria-label="导出图像格式"]')).not.toBeNull()
  formatTrigger().focus()
  const first = await act(async () => escape(formatTrigger()))
  expect(first.defaultPrevented).toBe(true)
  expect(document.querySelector('[role="listbox"][aria-label="导出图像格式"]')).toBeNull()
  expect(dialog()).not.toBeNull()
  expect(onClose).not.toHaveBeenCalled()
  await act(async () => { escape(formatTrigger()) })
  expect(dialog()).toBeNull()
  expect(onClose).toHaveBeenCalledTimes(1)
})

test('#4388 ExportPanel Escape with no open child still closes the dialog (negative control)', async () => {
  const { onClose } = await renderPanel()
  const close = document.querySelector<HTMLButtonElement>('button[aria-label="关闭切图"]')!
  close.focus()
  await act(async () => { escape(close) })
  expect(document.querySelector('[role="dialog"][aria-label="导出图像"]')).toBeNull()
  expect(onClose).toHaveBeenCalledTimes(1)
})

test('#4388 ExportPanel window-level Escape fallback still closes when focus fell back to body', async () => {
  const { onClose } = await renderPanel()
  document.body.focus()
  await act(async () => { escape(window) })
  expect(document.querySelector('[role="dialog"][aria-label="导出图像"]')).toBeNull()
  expect(onClose).toHaveBeenCalledTimes(1)
})

test('#4388 ExportPanel first Escape closes an open color popover before the export dialog', async () => {
  const { onClose } = await renderPanel()
  await act(async () => { document.querySelector<HTMLButtonElement>('button[aria-label="导出图像格式"]')!.click() })
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="导出图像格式"] [role="option"][data-value="jpeg"]')!.click()
  })
  const swatch = document.querySelector<HTMLButtonElement>('button[aria-label="JPEG 底色选择器"]')!
  expect(swatch).not.toBeNull()
  await act(async () => { swatch.click() })
  const popover = document.querySelector<HTMLElement>('.property-color-popover')!
  expect(popover).not.toBeNull()
  const input = popover.querySelector<HTMLInputElement>('input')!
  input.focus()
  await act(async () => { escape(input) })
  expect(document.querySelector('.property-color-popover')).toBeNull()
  expect(document.querySelector('[role="dialog"][aria-label="导出图像"]')).not.toBeNull()
  expect(onClose).not.toHaveBeenCalled()
  await act(async () => { escape(swatch) })
  expect(document.querySelector('[role="dialog"][aria-label="导出图像"]')).toBeNull()
  expect(onClose).toHaveBeenCalledTimes(1)
})
