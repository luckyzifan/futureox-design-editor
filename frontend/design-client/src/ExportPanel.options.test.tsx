// Headless React/DOM events plus real WASM; no GPU, GUI, server or sockets.
// @ts-expect-error jsdom is a test-only dependency
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import { gunzipSync } from 'fflate'
import { Editor } from './engine'
import { blank, defaultSizing, defaultTextStyle, effect, node, paint } from './model'
import { defaultColorSettings } from './color'
import { ExportPanel } from './ExportPanel'
import { canvasActions, CanvasAction, ActionOutcome } from './canvas-action-diagnostics'

test('UI SVG controls generate real bounded SVGZ with selected precision and scale', async () => {
  const dom = new JSDOM('<html><body><div id="root"></div></body></html>', { url: 'https://design.invalid' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'KeyboardEvent']) vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  ;(window as any).coreDesktop = { renderDiagnostics: true, renderDiagnosticsDetail: true }
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const doc = blank(), shape = node('text', 0, 0, 100.12345, 80.12345)
  doc.nodes[shape.id] = shape; doc.pages[0].children = [shape.id]
  const editor = new Editor(doc); editor.select([shape.id])
  const blobs: Blob[] = []
  vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => { blobs.push(blob as Blob); return 'blob:test' })
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  const root = createRoot(document.getElementById('root')!)
  try {
    await act(async () => root.render(<ExportPanel editor={editor} onClose={() => {}} />))
    async function select(label: string, value: string) {
      expect(document.querySelector(`select[aria-label="${label}"]`)).toBeNull()
      await act(async () => { document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click() })
      await act(async () => { document.querySelector<HTMLButtonElement>(`[role="listbox"][aria-label="${label}"] [role="option"][data-value="${value}"]`)!.click() })
    }
    await select('导出图像格式', 'svg'); await select('SVG 坐标精度', '2'); await select('SVG 压缩', 'gzip'); await select('SVG 文字模式', 'editable')
    await act(async () => [...document.querySelectorAll('button')].find(b => b.textContent === '生成 SVG')!.click())
    await act(async () => { await vi.waitFor(() => expect(blobs).toHaveLength(1)) })
    expect(blobs, document.querySelector('[role="status"]')?.textContent ?? '').toHaveLength(1)
    const content = new TextDecoder().decode(gunzipSync(new Uint8Array(await blobs[0].arrayBuffer())))
    expect(content).toContain('<text ')
    expect(content).toContain('data-editable-text="1"')
    expect(content).toContain('width="100.12"')
    expect(document.querySelector('a')?.download).toMatch(/\.svgz$/)
    expect(document.querySelector('[role="status"]')?.textContent).toContain('有损舍入')
    const rows = canvasActions(editor).snapshot().rows.filter(row => row.actionCode === CanvasAction.export && row.actionPhase === 2)
    expect(rows.at(-1)).toMatchObject({ commandCode: 356, actionOutcome: ActionOutcome.observed, committedChanged: 0 })
    expect(JSON.stringify(rows)).not.toContain(shape.text)
  } finally { await act(async () => root.unmount()); editor.dispose(); vi.restoreAllMocks(); vi.unstubAllGlobals(); dom.window.close() }
})


test.each([false, true, 'lossy', 'p3'] as const)('FIG exports only the active page and reviews format fidelity (%s)', async review => {
  const dom = new JSDOM('<html><body><div id="root"></div></body></html>', { url: 'https://design.invalid' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'KeyboardEvent']) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const [worker, persistence, kernel, picking] = await Promise.all([
    import('./import-file-worker'), import('./persistence'), import('./generated/design-kernel/design_kernel'), import('./kernel/picking'),
  ])
  await picking.initializePicking()
  vi.spyOn(worker, 'exportFigInWorker').mockImplementation(async (doc, _signal, page) => {
    const [bytes, omittedPresetFormats, fidelityNotes] = kernel.export_fig_report_json(JSON.stringify(doc), page)
    return { bytes, omittedPresetFormats, fidelityNotes }
  })
  vi.spyOn(worker, 'exportFigRelaxedInWorker').mockImplementation(async (doc, _signal, page) => {
    const [bytes, omittedPresetFormats, fidelityNotes, discardedFeatures] = kernel.export_fig_relaxed_report_json(JSON.stringify(doc), page)
    return { bytes, omittedPresetFormats, fidelityNotes, discardedFeatures }
  })
  const download = vi.spyOn(persistence, 'download').mockImplementation(() => {})
  const doc = blank('Two pages')
  doc.schemaVersion = 10
  const other = node('rectangle', 0, 0, 10, 10)
  other.exportSettings = [{ id: 'heic', format: 'heic', scale: 1, suffix: '' }]
  doc.nodes[other.id] = other
  doc.pages[0].children = [other.id]
  const rectangle = node('rectangle', 0, 0, 50, 40)
  rectangle.exportSettings = [
    { id: 'png', format: 'png', scale: 2, suffix: '@2x' },
    { id: 'webp', format: 'webp', scale: 1, suffix: '' },
  ]
  doc.nodes[rectangle.id] = rectangle
  doc.pages.push({ id: 'second', name: 'Other page', children: [rectangle.id], background: '#ffffff' })
  if (review === 'p3') {
    doc.rasterProfile = 'figma'
    doc.colorManagement = { ...defaultColorSettings(), documentSpace: 'display-p3', compositingSpace: 'display-p3' }
    rectangle.fills = [paint('color(display-p3 .79 .34 .26 / .66)')]
    const overlay = node('rectangle', 24, 0, 26, 40)
    overlay.fills = [paint('color(display-p3 .33 .52 .78 / .58)')]
    doc.nodes[overlay.id] = overlay
    doc.pages[1].children.push(overlay.id)
  }
  if (review && review !== 'p3') {
    doc.schemaVersion = 38
    const text = node('text', 0, 0, 78, 159)
    text.text = 'One two three four five six seven'
    text.textStyle = { ...defaultTextStyle(), wrap: false }
    text.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
    doc.nodes[text.id] = text
    doc.pages[1].children.push(text.id)
  }
  if (review === 'lossy') rectangle.effects = [effect('motion-blur'), effect('zoom-blur')]
  const editor = new Editor(doc)
  editor.switchPage('second')
  const root = createRoot(document.getElementById('root')!)
  try {
    await act(async () => root.render(<ExportPanel editor={editor} onClose={() => {}} />))
    expect(document.querySelector('select[aria-label="导出图像格式"]')).toBeNull()
    await act(async () => { document.querySelector<HTMLButtonElement>('button[aria-label="导出图像格式"]')!.click() })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="导出图像格式"] [role="option"][data-value="fig"]')!.click()
    })
    expect(document.querySelector<HTMLButtonElement>('button[aria-label="导出图像格式"] .app-select-label')?.textContent).toBe('Figma（原生 .fig）')
    await act(async () => [...document.querySelectorAll('button')].find(b => b.textContent === '导出为原生 .fig…')!.click())
    // Export and compatibility-copy clicks start async work. Flush React
    // between bounded polls for the specific dialog, not just any overlay.
    const dialog = (label: string) => document.querySelector(`[role="dialog"][aria-label="${label}"]`)
    const waitForDialog = (label: string) => vi.waitFor(async () => {
      await act(async () => {})
      const rendered = dialog(label)
      expect(rendered).not.toBeNull()
      return rendered!
    })
    const reviewLabel = '检查 FIG 导出差异'
    const chooseCopy = async () => {
      const refusal = await waitForDialog('原生 .fig 导出已被拒绝')
      await act(async () => refusal.querySelector<HTMLButtonElement>('.dialog-btn.primary')!.click())
      const report = await waitForDialog(reviewLabel)
      if (review !== 'p3') {
        expect(report.textContent).toContain('动态模糊')
        expect(report.textContent).toContain('缩放模糊')
        expect(download).not.toHaveBeenCalled()
      }
      return report
    }
    const startReview = () => review === 'lossy' || review === 'p3' ? chooseCopy() : waitForDialog(reviewLabel)
    if (review) {
      const report = await startReview()
      expect(report.textContent).toContain(review === 'p3' ? '重叠的半透明颜色可能变化' : '不换行文字')
      expect(download).not.toHaveBeenCalled()
      await act(async () => report.querySelector<HTMLButtonElement>('.dialog-btn:not(.primary)')!.click())
      expect(download).not.toHaveBeenCalled()
      expect(dialog(reviewLabel)).toBeNull()
      await act(async () => [...document.querySelectorAll('button')].find(b => b.textContent === '导出为原生 .fig…')!.click())
      const retryReport = await startReview()
      await act(async () => retryReport.querySelector<HTMLButtonElement>('.dialog-btn.primary')!.click())
    }
    await act(async () => { await vi.waitFor(() => expect(download).toHaveBeenCalledOnce()) })
    const [filename, blob] = download.mock.calls[0]
    expect(filename).toBe('Other page.fig')
    const { importFig } = await import('./import-fig')
    const reopened = importFig(new Uint8Array(await blob.arrayBuffer()), 'Reopened')
    expect(reopened.document.pages.map(page => page.name)).toEqual(['Other page'])
    const exported = Object.values(reopened.document.nodes).find(layer => layer.kind === 'rectangle' && layer.exportSettings?.length)
    expect(exported?.exportSettings).toEqual([{ id: 'fig-export-0', format: 'png', scale: 2, suffix: '@2x' }])
    expect(document.querySelector('[role="status"]')?.textContent).toContain('省略了 WEBP 导出预设')
    expect(document.querySelector('[role="status"]')?.textContent).not.toContain('HEIC')
    expect(editor.state.doc.nodes[rectangle.id].exportSettings).toHaveLength(2)
    if (review === 'lossy') {
      expect(editor.state.doc.nodes[rectangle.id].effects.map(e => e.kind)).toEqual(['motion-blur', 'zoom-blur'])
      expect(exported?.effects).toEqual([])
    }
  } finally {
    await act(async () => root.unmount())
    editor.dispose()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    dom.window.close()
  }
})
