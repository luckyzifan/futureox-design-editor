// @ts-expect-error jsdom is a test-only dependency
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank } from './model'
import { ExportPanel } from './ExportPanel'
import { canvasActions, CanvasAction, ActionOutcome } from './canvas-action-diagnostics'
const exporter = vi.hoisted(() => ({ run: vi.fn() }))
vi.mock('./export', () => ({ exportRasterBatch: (...args: unknown[]) => exporter.run(...args) }))
test('the top export offers TIFF and explains bit depth and transparency', async () => {
  const dom = new JSDOM('<html><body><div id="root"></div></body></html>', { url: 'https://design.invalid' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'KeyboardEvent']) vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const editor = new Editor(blank())
  const root = createRoot(document.getElementById('root')!)
  try {
    await act(async () => root.render(<ExportPanel editor={editor} onClose={() => {}} />))
    expect(document.querySelector('select[aria-label="导出图像格式"]')).toBeNull()
    const formatTrigger = () => document.querySelector<HTMLButtonElement>('button[aria-label="导出图像格式"]')!
    expect(formatTrigger().getAttribute('role')).toBe('combobox')
    const openFormatMenu = async () => {
      await act(async () => { formatTrigger().click() })
      return document.querySelector<HTMLElement>('[role="listbox"][aria-label="导出图像格式"]')!
    }
    const chooseFormat = async (value: string) => {
      const menu = await openFormatMenu()
      const option = menu.querySelector<HTMLButtonElement>(`[role="option"][data-value="${value}"]`)!
      await act(async () => { option.click() })
    }
    let menu = await openFormatMenu()
    expect(menu.className).toContain('app-select-menu')
    const options = [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    expect(options.map(option => option.dataset.value)).toEqual(['png', 'jpeg', 'webp', 'avif', 'svg', 'pdf-vector', 'pdf', 'tiff', 'heic', 'fig', 'sketch'])
    expect(options.find(option => option.dataset.value === 'tiff')?.textContent).toBe('TIFF')
    expect(options.find(option => option.dataset.value === 'heic')?.textContent).toBe('HEIC')
    await act(async () => { options.find(option => option.dataset.value === 'tiff')!.click() })
    expect(formatTrigger().querySelector('.app-select-label')?.textContent).toBe('TIFF')
    expect(document.body.textContent).toContain('8 位图像')
    expect(document.body.textContent).toContain('透明度')
    await chooseFormat('heic')
    expect(formatTrigger().querySelector('.app-select-label')?.textContent).toBe('HEIC')
    expect(document.body.textContent).toContain('无损 HEVC')
    expect(document.body.textContent).toContain('4:4:4')
    expect(document.body.textContent).toContain('直线透明度')
  } finally { await act(async () => root.unmount()); editor.dispose(); vi.restoreAllMocks(); vi.unstubAllGlobals(); dom.window.close() }
})
test('changing export target, scale or range drops the previous download links (#2433)', async () => {
  const dom = new JSDOM('<html><body><div id="root"></div></body></html>', { url: 'https://design.invalid' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'KeyboardEvent']) vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1 })
  vi.stubGlobal('cancelAnimationFrame', () => {})
  let blob = 0
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:stale-${blob++}`)
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  const editor = new Editor(blank('Export'))
  const ellipse = editor.add('ellipse', { x: 0, y: 0, width: 96, height: 72 })
  editor.select([ellipse])
  exporter.run.mockImplementation(async (_doc: unknown, _page: unknown, scales: number[], target: { kind: string }) =>
    scales.map(scale => ({
      name: `${target.kind}@${scale}x.png`,
      blob: new Blob([`${target.kind}:${scale}`]),
      width: 96 * scale,
      height: 72 * scale,
      scale,
      backend: 'cpu',
    })))
  const root = createRoot(document.getElementById('root')!)
  try {
    await act(async () => root.render(<ExportPanel editor={editor} onClose={() => {}} />))
    const generate = () => [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '生成 PNG')!
    await act(async () => { generate().click() })
    await vi.waitFor(() => expect(document.querySelectorAll('.export-assets a')).toHaveLength(3))
    expect(document.body.textContent).toContain('已生成 3 个 PNG 文件')

    const scaleInput = (label: string) => [...document.querySelectorAll<HTMLElement>('.dialog-pill-check')]
      .find(node => node.textContent?.trim() === label)!.querySelector('input')!
    await act(async () => { scaleInput('1x').click() })
    await act(async () => { scaleInput('3x').click() })
    expect(document.querySelectorAll('.export-assets a')).toHaveLength(0)
    expect(document.body.textContent).not.toContain('已生成 3 个 PNG 文件')

    await act(async () => { generate().click() })
    await vi.waitFor(() => expect(document.querySelectorAll('.export-assets a')).toHaveLength(1))
    expect(exporter.run.mock.calls.at(-1)![2]).toEqual([2])

    const pageRadio = [...document.querySelectorAll<HTMLInputElement>('input[name="export-target"]')]
      .find(input => input.parentElement?.textContent?.includes('整页'))!
    await act(async () => { pageRadio.click() })
    expect(document.querySelectorAll('.export-assets a')).toHaveLength(0)
    expect(document.body.textContent).not.toContain('已生成 1 个 PNG 文件')

    await act(async () => { generate().click() })
    await vi.waitFor(() => expect(document.querySelectorAll('.export-assets a')).toHaveLength(1))
    expect(exporter.run.mock.calls.at(-1)![3]).toMatchObject({ kind: 'page' })
  } finally {
    await act(async () => root.unmount())
    editor.dispose()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    dom.window.close()
  }
})
test('an awaited export reports generation, not an unrelated concurrent document commit', async () => {
  const dom = new JSDOM('<html><body><div id="root"></div></body></html>', { url: 'https://design.invalid' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'KeyboardEvent']) vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  ;(window as any).coreDesktop = { renderDiagnostics: true, renderDiagnosticsDetail: true }
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test'); vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  const editor = new Editor(blank('DO_NOT_LOG_EXPORT_DOCUMENT')); editor.add('rectangle', { x: 0, y: 0, width: 20, height: 20 })
  let complete!: (assets: unknown[]) => void
  exporter.run.mockImplementation(() => new Promise(resolve => { complete = resolve }))
  const root = createRoot(document.getElementById('root')!)
  try {
    await act(async () => root.render(<ExportPanel editor={editor} onClose={() => {}} />))
    await act(async () => [...document.querySelectorAll('button')].find(b => b.textContent === '生成 PNG')!.click())
    await vi.waitFor(() => expect(exporter.run).toHaveBeenCalled())
    expect(canvasActions(editor).snapshot().rows.filter(r => r.actionCode === CanvasAction.export && r.actionPhase === 2)).toHaveLength(0)
    await act(async () => { editor.add('ellipse', { x: 30, y: 0, width: 20, height: 20 }) })
    await act(async () => { complete([{ name: 'DO_NOT_LOG_ASSET.png', blob: new Blob(['test']), width: 20, height: 20, scale: 1 }]) })
    const rows = canvasActions(editor).snapshot().rows.filter(r => r.actionCode === CanvasAction.export && r.actionPhase === 2)
    expect(rows.at(-1)).toMatchObject({ actionOutcome: ActionOutcome.observed, committedChanged: 0 })
    expect(JSON.stringify(rows)).not.toContain('DO_NOT_LOG')
  } finally { await act(async () => root.unmount()); editor.dispose(); vi.restoreAllMocks(); vi.unstubAllGlobals(); dom.window.close() }
})
