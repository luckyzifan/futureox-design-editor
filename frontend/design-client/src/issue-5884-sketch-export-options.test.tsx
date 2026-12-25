// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, uid } from './model'
import { NodeExportPanel } from './NodeExportPanel'
import { MultiSelectionExportPanel } from './MultiSelectionExportPanel'
import { ExportPanel } from './ExportPanel'
import { PendingEditContext } from './pending-edit-context'
import {
  readLayerExportOptions,
  setLayerExportOptions,
  setSketchExportTrim,
  sketchTrimsExport,
} from './export-metadata'
import * as exportApi from './export'
import { buildMultiSelectionExportFiles } from './multi-selection-export'

const transcodeMock = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => ({
  blob: new Blob(['encoded'], { type: 'image/webp' }),
  usedLosslessFallback: false,
})))

vi.mock('./export-transcode', async importOriginal => {
  const actual = await importOriginal<typeof import('./export-transcode')>()
  return { ...actual, transcodePngBlob: transcodeMock }
})

let root: Root | undefined
let editor: Editor | undefined

beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div>'
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:issue-5884')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  transcodeMock.mockClear()
})

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  interfacePreference.reset()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

function addNode(doc: ReturnType<typeof blank>, item: ReturnType<typeof node>) {
  doc.nodes[item.id] = item
  doc.pages[0].children.push(item.id)
  return item
}

test('#5884 Sketch WebP lossless/quality persists in sketchExportFormatFields across selected layers and exports lossy', async () => {
  const doc = blank('WebP persistence')
  doc.schemaVersion = 10
  const first = node('rectangle', 0, 0, 40, 40)
  first.name = 'First'
  first.exportSettings = [{ id: uid(), format: 'webp', scale: 1, suffix: '' }]
  const second = node('rectangle', 60, 0, 40, 40)
  second.name = 'Second'
  second.exportSettings = [{ id: uid(), format: 'webp', scale: 1, suffix: '' }]
  addNode(doc, first)
  addNode(doc, second)
  editor = new Editor(doc)
  root = createRoot(document.getElementById('root')!)
  const render = async (id: string) => act(async () => {
    root!.render(<NodeExportPanel editor={editor!} node={editor!.state.doc.nodes[id]} figmaMode={false} />)
  })
  const lossless = () => document.querySelector<HTMLInputElement>('input[aria-label="Lossless WebP"]')
  const quality = () => document.querySelector<HTMLInputElement>('input[aria-label="Layer WebP quality"]')

  await render(first.id)
  expect(lossless()?.checked).toBe(true)
  expect(quality()).toBeNull()
  await act(async () => { lossless()!.click() })
  await render(first.id)
  expect(lossless()?.checked).toBe(false)
  expect(quality()?.value).toBe('90')
  await act(async () => {
    const input = quality()!
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
    setter.call(input, '73')
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  await render(first.id)
  expect(quality()?.value).toBe('73')
  expect(readLayerExportOptions(editor.state.doc, editor.state.doc.nodes[first.id], 0)).toMatchObject({
    webpLossless: false, webpQuality: 73,
  })
  const fields = JSON.parse((editor.state.doc.designSystem?.sketchContainers?.nodeMetadata as
    Record<string, { bindings?: Record<string, string> }>) [first.id].bindings!.sketchExportFormatFields)
  expect(fields).toEqual([{ index: 0, fields: { webpLossless: false, webpQuality: 73 } }])

  await render(second.id)
  expect(lossless()?.checked).toBe(true)
  expect(quality()).toBeNull()
  await render(first.id)
  expect(lossless()?.checked).toBe(false)
  expect(quality()?.value).toBe('73')

  const exportImage = vi.spyOn(exportApi, 'exportImage').mockResolvedValue({
    name: 'First.png',
    blob: new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' }),
    width: 40, height: 40, scale: 1, backend: 'cpu',
  })
  transcodeMock.mockResolvedValueOnce({
    blob: new Blob(['lossy-webp'], { type: 'image/webp' }),
    usedLosslessFallback: false,
  })
  const generate = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => button.textContent === 'Preview and export this layer')!
  expect(generate).toBeTruthy()
  await act(async () => { generate.click() })
  await vi.waitFor(() => expect(transcodeMock).toHaveBeenCalledTimes(1))
  expect(exportImage).toHaveBeenCalledTimes(1)
  expect(exportImage.mock.calls[0][2]).toBe('png')
  expect(transcodeMock.mock.calls[0][1]).toBe('webp')
  expect(transcodeMock.mock.calls[0][3]).toMatchObject({ webpLossless: false, webpQuality: 73 })
})

test('#5884 multi-selection export exposes persisted trim and honors per-layer lossy WebP options', async () => {
  const doc = blank('Multi export options')
  doc.schemaVersion = 10
  const first = node('rectangle', 0, 0, 40, 40)
  first.name = 'First'
  first.exportSettings = [{ id: uid(), format: 'webp', scale: 1, suffix: '' }]
  const second = node('rectangle', 60, 0, 40, 40)
  second.name = 'Second'
  second.exportSettings = [{ id: uid(), format: 'webp', scale: 1, suffix: '' }]
  addNode(doc, first)
  addNode(doc, second)
  editor = new Editor(doc)
  editor.select([first.id, second.id])
  const exportImage = vi.spyOn(exportApi, 'exportImage').mockResolvedValue({
    name: 'First.png',
    blob: new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' }),
    width: 40, height: 40, scale: 1, backend: 'cpu',
  })
  transcodeMock.mockResolvedValue({
    blob: new Blob(['lossy-webp'], { type: 'image/webp' }),
    usedLosslessFallback: false,
  })
  root = createRoot(document.getElementById('root')!)
  const render = async (sketch: boolean) => act(async () => {
    root!.render(
      <PendingEditContext.Provider value={editor!}>
        <MultiSelectionExportPanel editor={editor!} nodes={[editor!.state.doc.nodes[first.id], editor!.state.doc.nodes[second.id]]} sketch={sketch} removeStacks={false} />
      </PendingEditContext.Provider>,
    )
  })
  await render(false)
  expect(document.querySelector('input[aria-label="Trim transparent pixels"]')).toBeNull()
  await render(true)
  const trim = () => document.querySelector<HTMLInputElement>('input[aria-label="Trim transparent pixels"]')
  expect(trim()?.checked).toBe(false)
  await act(async () => { trim()!.click() })
  expect(sketchTrimsExport(editor.state.doc, editor.state.doc.nodes[first.id])).toBe(true)
  expect(sketchTrimsExport(editor.state.doc, editor.state.doc.nodes[second.id])).toBe(true)
  expect(trim()?.checked).toBe(true)
  await act(async () => { trim()!.click() })
  expect(sketchTrimsExport(editor.state.doc, editor.state.doc.nodes[first.id])).toBe(false)
  expect(sketchTrimsExport(editor.state.doc, editor.state.doc.nodes[second.id])).toBe(false)

  await act(async () => {
    editor!.updateProperties([first.id], (target, current) => setSketchExportTrim(current, target, true))
  })
  await render(true)
  expect(trim()?.checked).toBe(false)
  expect(trim()?.indeterminate).toBe(true)
  expect(trim()?.getAttribute('aria-checked')).toBe('mixed')
  await act(async () => { trim()!.click() })
  expect(sketchTrimsExport(editor.state.doc, editor.state.doc.nodes[first.id])).toBe(true)
  expect(sketchTrimsExport(editor.state.doc, editor.state.doc.nodes[second.id])).toBe(true)

  setLayerExportOptions(editor.state.doc, editor.state.doc.nodes[first.id], 0, { webpLossless: false, webpQuality: 73 })
  const files = await buildMultiSelectionExportFiles(editor.state.doc, editor.state.doc.pages[0].id, [first.id], {
    figmaMode: false, encoding: '',
  })
  expect(files[0].name).toBe('First.webp')
  expect(exportImage.mock.calls.at(-1)?.[2]).toBe('png')
  expect(transcodeMock.mock.calls.at(-1)?.[1]).toBe('webp')
  expect(transcodeMock.mock.calls.at(-1)?.[3]).toMatchObject({ webpLossless: false, webpQuality: 73 })
})

test('#5884 Sketch export dialog exposes Trim transparent pixels and applies it to the export target', async () => {
  const doc = blank('Export dialog trim')
  doc.schemaVersion = 10
  const frame = node('frame', 0, 0, 80, 60)
  frame.name = 'Frame'
  frame.fills = []
  frame.exportSettings = [{ id: uid(), format: 'png', scale: 1, suffix: '' }]
  const ink = node('rectangle', 10, 15, 40, 30)
  ink.fills = [paint('#ff0000')]
  frame.children = [ink.id]
  addNode(doc, frame)
  doc.nodes[ink.id] = ink
  editor = new Editor(doc)
  editor.select([frame.id])
  vi.spyOn(exportApi, 'exportImage').mockResolvedValue({
    name: 'preview.png',
    blob: new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' }),
    width: 80, height: 60, scale: 1,
  })
  const raster = vi.spyOn(exportApi, 'exportRasterBatch').mockResolvedValue([
    { name: 'Frame.png', blob: new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' }), backend: 'cpu', width: 40, height: 30, scale: 1 },
  ])
  ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = {
    version: 1,
    saveExportFile: vi.fn().mockResolvedValue({ status: 'ok', saved: true, displayName: 'Frame.png' }),
  }
  const onClose = vi.fn()
  root = createRoot(document.getElementById('root')!)
  await act(async () => { root!.render(<ExportPanel editor={editor!} onClose={onClose} />) })
  const trim = () => document.querySelector<HTMLInputElement>('input[aria-label="Trim transparent pixels"]')
  expect(trim()).not.toBeNull()
  expect(trim()?.checked).toBe(false)
  await act(async () => { trim()!.click() })
  expect(sketchTrimsExport(editor.state.doc, editor.state.doc.nodes[frame.id])).toBe(true)
  expect(trim()?.checked).toBe(true)
  const generate = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => button.textContent === 'Preview PNG')!
  await act(async () => { generate.click() })
  await vi.waitFor(() => expect(raster).toHaveBeenCalledTimes(1))
  const target = raster.mock.calls[0][3]
  expect(target).toMatchObject({ kind: 'selection', nodeIds: [frame.id], trimTransparentPixels: true })

  interfacePreference.set({ uiMode: 'figma' })
  await act(async () => { root!.render(<ExportPanel editor={editor!} onClose={onClose} />) })
  expect(trim()).toBeNull()
})
