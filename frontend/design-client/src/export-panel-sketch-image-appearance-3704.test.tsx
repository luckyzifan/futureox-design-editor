// @vitest-environment jsdom
// Regression coverage for #3704: exporting a Sketch selection with image
// adjustments from the export panel routes the refusal into the localized
// review dialog (the same flow used by the File menu), instead of showing the
// raw English kernel error. Cancelling keeps the export fail-closed.
//
// jsdom/DOM and a mocked codec worker boundary only: no Linux Electron GUI run.
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { ExportPanel } from './ExportPanel'
import { SketchImageAppearanceDialog, type SketchImageAppearancePrompt } from './SketchImageAppearanceDialog'
import * as workers from './import-file-worker'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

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
  document.body.replaceChildren()
})

function mountEditor() {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const doc = blank('Export review')
  const shape = node('rectangle', 0, 0, 64, 52)
  shape.name = 'image 23'
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  editor = new Editor(doc)
  editor.select([shape.id])
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
}

const panel = () => host!.querySelector<HTMLElement>('[role="dialog"][aria-label="导出图像"]')!
const reviewDialog = () => document.querySelector<HTMLElement>('[role="dialog"][aria-label="Sketch 无法无损保留图片调整"]')
const buttonByText = (element: ParentNode, text: string) => [...element.querySelectorAll<HTMLButtonElement>('button')]
  .find(button => button.textContent?.trim() === text)!

async function chooseSketchFormat() {
  await act(async () => { panel().querySelector<HTMLButtonElement>('button[aria-label="导出图像格式"]')!.click() })
  await act(async () => {
    panel().querySelector<HTMLButtonElement>('[role="listbox"][aria-label="导出图像格式"] [role="option"][data-value="sketch"]')!.click()
  })
  expect(panel().querySelector('button[aria-label="导出图像格式"] .app-select-label')?.textContent).toBe('Sketch（可编辑）')
}

test('#3704 panel Sketch selection export offers the localized preserve-appearance review or cancel', async () => {
  mountEditor()
  vi.spyOn(workers, 'exportSketchReportInWorker').mockRejectedValue(new Error(
    'unsupported lossless conversion: Sketch cannot preserve image transform/adjust; save FD or explicitly bake the image',
  ))
  const appearanceExport = vi.spyOn(workers, 'exportSketchImageAppearanceInWorker')

  let confirmed: SketchImageAppearancePrompt | undefined
  const cancelled = vi.fn()
  function Harness() {
    const [prompt, setPrompt] = useState<SketchImageAppearancePrompt | null>(null)
    return <>
      <ExportPanel editor={editor!} onClose={() => {}} onSketchImageAppearanceRefusal={setPrompt} />
      {prompt && <SketchImageAppearanceDialog prompt={prompt} busy={false}
        onCancel={() => { cancelled(); setPrompt(null) }}
        onConfirm={() => { confirmed = prompt }} />}
    </>
  }
  await act(async () => { root!.render(<Harness />) })
  await chooseSketchFormat()

  const before = JSON.stringify(editor!.state.doc)
  await act(async () => { buttonByText(panel(), '导出选区为 Sketch…').click() })
  await vi.waitFor(() => expect(reviewDialog()).not.toBeNull())

  expect(panel().querySelector('footer [role="status"]')?.textContent).toBe('Sketch 无法无损保留图片调整，请选择处理方式。')
  expect(panel().textContent).not.toContain('unsupported lossless conversion')
  expect(reviewDialog()!.textContent).toContain('默认导出已拒绝')
  expect(reviewDialog()!.textContent).toContain('保留外观并导出')
  expect(reviewDialog()!.textContent).toContain('取消')
  expect(appearanceExport).not.toHaveBeenCalled()
  expect(confirmed).toBeUndefined()

  // Cancel returns to the panel without exporting or mutating the document.
  await act(async () => { buttonByText(reviewDialog()!, '取消').click() })
  expect(reviewDialog()).toBeNull()
  expect(cancelled).toHaveBeenCalledTimes(1)
  expect(confirmed).toBeUndefined()
  expect(appearanceExport).not.toHaveBeenCalled()
  expect(JSON.stringify(editor!.state.doc)).toBe(before)

  // The explicit continue choice hands the selected Sketch document to the
  // same appearance-preserving export prompt used by the File menu.
  await act(async () => { buttonByText(panel(), '导出选区为 Sketch…').click() })
  await vi.waitFor(() => expect(reviewDialog()).not.toBeNull())
  await act(async () => { buttonByText(reviewDialog()!, '保留外观并导出').click() })
  expect(confirmed?.document.nodes[Object.keys(confirmed.document.nodes)[0]]?.name).toBe('image 23')
  expect(appearanceExport).not.toHaveBeenCalled()
  expect(JSON.stringify(editor!.state.doc)).toBe(before)
})

test.each(['discard', 'bake'] as const)('Sketch %s exposes the secondary refusal without leaving a retry loop', async fallback => {
  mountEditor()
  const id = editor!.state.selection[0]
  const detail = fallback === 'discard' ? 'Sketch export cannot preserve the clipping component set' : 'Sketch export cannot represent scaled or sheared affine placement'
  const failure = new Error(detail + ' on layer `' + id + '`')
  const report = vi.spyOn(workers, 'exportSketchReportInWorker').mockRejectedValue(failure)
  const secondary = new Error('Sketch export cannot preserve the clipping component set on layer `' + id + '`')
  const bake = vi.spyOn(workers, 'exportSketchBakedInWorker').mockRejectedValue(secondary)
  await act(async () => root!.render(<ExportPanel editor={editor!} onClose={vi.fn()} />))
  await chooseSketchFormat()
  const before = editor!.authoredDocument
  await act(async () => { buttonByText(panel(), '导出选区为 Sketch…').click() })
  const dialog = () => document.querySelector<HTMLElement>('[aria-label="Sketch 导出已被拒绝"]')
  await vi.waitFor(() => expect(dialog()).toBeTruthy())
  await act(async () => { dialog()!.querySelector<HTMLButtonElement>('button.primary')!.click() })
  expect(report).toHaveBeenCalledTimes(fallback === 'discard' ? 2 : 1)
  expect(bake).toHaveBeenCalledTimes(fallback === 'bake' ? 1 : 0)
  expect(dialog()).toBeNull()
  const message = panel().querySelector('footer [role="status"]')?.textContent
  expect(message).toContain('兼容副本')
  expect(message).toContain('组件集')
  expect(message).not.toContain('缩放或斜切')
  expect(message).not.toContain('也可以选择')
  expect(editor!.authoredDocument).toBe(before)
})
