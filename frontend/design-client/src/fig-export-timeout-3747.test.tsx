// Headless React/DOM only; the worker boundary is mocked and no GUI claim is made.
// @ts-expect-error jsdom is a test-only dependency
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank } from './model'
import { ExportPanel } from './ExportPanel'

vi.mock('./export', () => ({ filename: (label: string) => label, supportsAvifEncode: () => false }))
vi.mock('./sketch-selection-export', () => ({
  selectedSketchDocument: () => { throw new Error('selection export is not used') },
  selectedFigDocument: () => { throw new Error('selection export is not used') },
}))
vi.mock('./import-file-worker', () => ({
  exportFigInWorker: vi.fn(async () => { throw new Error('FIG 导出 处理超过 120 秒预算；请拆分文件') }),
}))

test('#3747 a timed out FIG export clears busy progress and shows the localized error', async () => {
  const dom = new JSDOM('<html><body><div id="root"></div></body></html>', { url: 'https://design.invalid' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'KeyboardEvent']) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  ;(window as any).coreDesktop = { renderDiagnostics: true, renderDiagnosticsDetail: true }
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const editor = new Editor(blank('Timeout'))
  const root = createRoot(document.getElementById('root')!)
  try {
    await act(async () => root.render(<ExportPanel editor={editor} onClose={() => {}} />))
    await act(async () => { document.querySelector<HTMLButtonElement>('button[aria-label="导出图像格式"]')!.click() })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="导出图像格式"] [role="option"][data-value="fig"]')!.click()
    })
    const exportButton = () =>
      [...document.querySelectorAll('button')].find(button => button.textContent === '导出为原生 .fig…') as HTMLButtonElement
    await act(async () => exportButton().click())
    await act(async () => {
      await vi.waitFor(() => expect(document.querySelector('[role="status"]')?.textContent).toContain('无法导出原生 .fig'), { timeout: 5000 })
    })
    const status = document.querySelector('[role="status"]')?.textContent ?? ''
    expect(status).toContain('生成时间超过 120 秒预算')
    expect(status).not.toContain('正在生成 FIG')
    expect(exportButton().disabled).toBe(false)
  } finally {
    await act(async () => root.unmount())
    editor.dispose()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    dom.window.close()
  }
})
