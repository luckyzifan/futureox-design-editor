// @ts-expect-error jsdom is a test-only dependency
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'

const bootstrap = await vi.hoisted(async () => {
  // @ts-expect-error jsdom is a test-only dependency
  const { JSDOM: HoistedJsdom } = await import('jsdom')
  const dom = new HoistedJsdom('<!doctype html><html><body></body></html>')
  for (const name of ['window', 'document', 'navigator'] as const) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  }
  return dom
})
bootstrap.window.close()

vi.mock('./kernel/Surface', () => ({
  KernelSurface(props: { document: DesignDocument; pageId: string }) {
    return React.createElement('div', {
      'data-testid': 'surface-boundary',
      'data-page-id': props.pageId,
    })
  },
}))
import { Editor } from './engine'
import {
  blank,
  defaultSizing,
  formatGridTrackTemplate,
  node,
  paint,
  parseGridTrackTemplate,
  validateDocument,
  type DesignDocument,
} from './model'
import { LayoutPanel } from './LayoutPanel'
import { initializePicking, kernelLayout } from './kernel/picking'

function withJsdom(run: (dom: JSDOM) => Promise<void>) {
  const dom = new JSDOM('<html><body><div id="root"></div></body></html>', { url: 'https://design.invalid' })
  ;(dom.window as any).matchMedia = (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })
  const keys = ['window', 'document', 'navigator', 'HTMLElement', 'HTMLVideoElement', 'HTMLMediaElement', 'HTMLInputElement', 'HTMLSelectElement', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent'] as const
  for (const name of keys) {
    vi.stubGlobal(name, name === 'window' ? dom.window : (dom.window as any)[name])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  return run(dom).finally(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    dom.window.close()
  })
}

test('1. Non-uniform Grid auto-layout tracks (120px 1fr 2fr, 60px hug 1fr) and explicit cell placement resolve exact WASM geometry and edit cleanly in LayoutPanel', async () => {
  await initializePicking()
  expect(parseGridTrackTemplate('120px 1fr 2fr')).toEqual([
    { mode: 'fixed', value: 120 },
    { mode: 'flex', value: 1 },
    { mode: 'flex', value: 2 },
  ])
  expect(formatGridTrackTemplate([
    { mode: 'fixed', value: 60 },
    { mode: 'hug' },
    { mode: 'flex', value: 1 },
  ])).toBe('60px hug 1fr')

  const doc = blank()
  doc.schemaVersion = 38
  const grid = node('frame', 0, 0, 520, 320)
  grid.name = 'Heterogeneous Grid'
  grid.layout = {
    mode: 'grid',
    columns: 3,
    gap: 10,
    lineGap: 10,
    padding: [10, 10, 10, 10],
    align: 'stretch',
    justify: 'start',
    wrap: false,
    fillRows: false,
    gridColumns: parseGridTrackTemplate('120px 1fr 2fr')!,
    gridRows: parseGridTrackTemplate('60px hug 1fr')!,
  }

  const sidebar = node('rectangle', 0, 0, 50, 50)
  sidebar.name = 'Sidebar'
  sidebar.sizing = { ...defaultSizing(), width: 'fill', height: 'fill', columnStart: 1, rowStart: 1, rowSpan: 3 }

  const header = node('rectangle', 0, 0, 80, 44)
  header.name = 'Header'
  header.sizing = { ...defaultSizing(), width: 'fill', height: 'fill', columnStart: 2, rowStart: 1, columnSpan: 2 }

  const hugCard = node('rectangle', 0, 0, 90, 90)
  hugCard.name = 'Intrinsic Card'
  hugCard.sizing = { ...defaultSizing(), width: 'fill', height: 'fixed', columnStart: 2, rowStart: 2 }

  const mainPanel = node('rectangle', 0, 0, 100, 100)
  mainPanel.name = 'Main Panel'
  mainPanel.sizing = { ...defaultSizing(), width: 'fill', height: 'fill', columnStart: 3, rowStart: 2, rowSpan: 2 }

  grid.children = [sidebar.id, header.id, hugCard.id, mainPanel.id]
  for (const item of [grid, sidebar, header, hugCard, mainPanel]) doc.nodes[item.id] = item
  doc.pages[0].children = [grid.id]

  validateDocument(doc)
  const resolved = kernelLayout(doc)
  // Inner width = 520 - 20 = 500; gaps = 20 => available = 480; fixed 120 => 360 split 1:2 => [120, 120, 240]
  // Inner height = 320 - 20 = 300; gaps = 20 => available = 280; fixed 60 + hug 90 = 150 => flex 1fr = 130 => [60, 90, 130]
  const box = (id: string) => {
    const n = resolved.nodes[id]
    return { x: n.transform[4], y: n.transform[5], width: n.width, height: n.height }
  }
  expect(box(sidebar.id)).toEqual({ x: 10, y: 10, width: 120, height: 300 })
  expect(box(header.id)).toEqual({ x: 140, y: 10, width: 370, height: 60 })
  expect(box(hugCard.id)).toEqual({ x: 140, y: 80, width: 120, height: 90 })
  expect(box(mainPanel.id)).toEqual({ x: 270, y: 80, width: 240, height: 230 })

  await withJsdom(async () => {
    const editor = new Editor(doc)
    editor.select([grid.id])
    const root = createRoot(document.getElementById('root')!)
    try {
      await act(async () => root.render(<LayoutPanel editor={editor} node={editor.state.doc.nodes[grid.id]} ids={[grid.id]} />))
      const colInput = document.querySelector<HTMLInputElement>('input[aria-label="列轨道模板"]')!
      expect(colInput.value).toBe('120px 1fr 2fr')
      await act(async () => {
        colInput.focus()
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
        setter.call(colInput, '100px 1fr 3fr')
        colInput.dispatchEvent(new Event('input', { bubbles: true }))
        colInput.dispatchEvent(new Event('change', { bubbles: true }))
      })
      await act(async () => {
        colInput.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      })
      expect(editor.state.doc.nodes[grid.id].layout?.gridColumns).toEqual([
        { mode: 'fixed', value: 100 },
        { mode: 'flex', value: 1 },
        { mode: 'flex', value: 3 },
      ])
      editor.undo()
      expect(editor.state.doc.nodes[grid.id].layout?.gridColumns?.[0]).toEqual({ mode: 'fixed', value: 120 })
      editor.redo()
      expect(editor.state.doc.nodes[grid.id].layout?.gridColumns?.[0]).toEqual({ mode: 'fixed', value: 100 })
    } finally {
      await act(async () => root.unmount())
      editor.dispose()
    }
  })
})
