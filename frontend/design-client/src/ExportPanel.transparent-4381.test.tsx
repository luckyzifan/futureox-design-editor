// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { ExportPanel } from './ExportPanel'
import * as exportApi from './export'
import { blank, node, paint } from './model'
import { interfacePreference } from './interface-preference'

afterEach(() => {
  document.body.innerHTML = ''
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('#4381 transparent background reaches the export target without writing an invalid page background', async () => {
  document.body.innerHTML = '<div id="root"></div>'
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:preview')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  const saveExportFile = vi.fn().mockResolvedValue({
    status: 'ok', saved: true, displayName: 'Transparent.png', revealToken: 'token',
  })
  ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = { version: 1, saveExportFile }

  const doc = blank('Transparent')
  doc.pages[0].background = '#f2f2f2'
  const shape = node('rectangle', 20, 15, 30, 20)
  shape.fills = [paint('#ff0000')]
  doc.nodes = { [shape.id]: shape }
  doc.pages[0].children = [shape.id]
  const editor = new Editor(doc)
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  vi.spyOn(exportApi, 'exportImage').mockResolvedValue({
    name: 'preview.png',
    blob: new Blob([pngBytes], { type: 'image/png' }),
    width: 50,
    height: 40,
    scale: 1,
  })
  const rasterSpy = vi.spyOn(exportApi, 'exportRasterBatch').mockResolvedValue([
    { name: 'Transparent@1x.png', blob: new Blob([pngBytes], { type: 'image/png' }), backend: 'cpu', width: 50, height: 40, scale: 1 },
  ])
  const root = createRoot(document.getElementById('root')!)
  try {
    await act(async () => { root.render(<ExportPanel editor={editor} onClose={() => {}} />) })
    const transparent = document.querySelector<HTMLInputElement>('input[aria-label="透明背景"]')!
    await act(async () => { transparent.click() })
    expect(transparent.checked).toBe(true)
    const generate = [...document.querySelectorAll('button')].find(button => button.textContent === '生成 PNG')!
    await act(async () => { generate.click() })
    await vi.waitFor(() => expect(rasterSpy).toHaveBeenCalledTimes(1))
    const [exportedDoc, , , target] = rasterSpy.mock.calls[0]
    expect(exportedDoc.pages[0].background).toBe('#f2f2f2')
    expect(target).toMatchObject({ kind: 'page', transparentBackground: true })
    expect(editor.state.doc.pages[0].background).toBe('#f2f2f2')
  } finally {
    await act(async () => root.unmount())
    editor.dispose()
  }
})
