// @vitest-environment jsdom
// Regression coverage for #4774 (Figma minimap clearance and 240px export row
// width) and #4777 (live preview JPEG/WebP options, JPG quality label wrapping,
// and pre-export lazy thumbnails in All Assets). Pure component/CSS checks in
// jsdom; no real Electron or GPU acceptance is claimed.
import { readFileSync } from 'node:fs'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { AllAssetsExport } from './AllAssetsExport'
import { Editor } from './engine'
import * as exportApi from './export'
import { transcodePngBlob } from './export-transcode'
import { NodeExportPanel } from './NodeExportPanel'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, uid } from './model'

vi.mock('./export-transcode', async importOriginal => {
  const actual = await importOriginal<typeof import('./export-transcode')>()
  return {
    ...actual,
    transcodePngBlob: vi.fn(async () => ({
      blob: new Blob(['transcoded-preview'], { type: 'image/jpeg' }),
      lossyApplied: true,
      usedLosslessFallback: false,
    })),
  }
})

const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8')
const mockedTranscode = vi.mocked(transcodePngBlob)

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let editor: Editor | undefined

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  interfacePreference.reset()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  mockedTranscode.mockClear()
})

async function mount(element: React.ReactNode) {
  if (root) await act(async () => root?.unmount())
  document.body.innerHTML = '<div id="root"></div>'
  root = createRoot(document.getElementById('root')!)
  await act(async () => root?.render(element))
}

test('#4774 Figma minimap clears the bottom tool pill and view capsule, and the format select is not squashed to 22px', () => {
  const styles = read('./styles.css')
  expect(styles).toMatch(/\.editor-shell\[data-ui-mode="figma"\] \.canvas-overview \{[^}]*right: 16px;[^}]*bottom: 68px;[^}]*z-index: 9;/)
  expect(styles).toMatch(/\.floating-toolbar \{[^}]*z-index: 20;/)
  expect(styles).toContain('.node-export-quality-row > span { flex: none; white-space: nowrap; }')

  const figma = read('./figma-editor-workspace.css')
  expect(figma).toMatch(/\.node-export-panel\[data-ui-mode="figma"\] \.node-export-setting > button:not\(\.menu-select-trigger\) \{[^}]*width: 20px;/)
  expect(figma).toMatch(/\.node-export-panel\[data-ui-mode="figma"\] \.node-export-setting > \.menu-select-trigger:not\(\.node-export-scale-preset\) \{[^}]*width: auto;[^}]*min-width: 46px;/)
  expect(figma).not.toMatch(/\.node-export-panel\[data-ui-mode="figma"\] \.node-export-setting > button \{[^}]*width: (?:20|22)px;/)
})

test('#4774/#4777 Figma export row keeps MenuSelect as a button and the Sketch JPG quality label stays on one line', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  const doc = blank('Export row')
  doc.schemaVersion = 10
  const card = node('rectangle', 0, 0, 80, 60)
  card.name = 'Card'
  card.exportSettings = [
    { id: uid(), format: 'jpeg', scale: 1, suffix: '' },
    { id: uid(), format: 'webp', scale: 1, suffix: '-w' },
  ]
  doc.nodes[card.id] = card
  doc.pages[0].children = [card.id]
  editor = new Editor(doc)
  try {
    await mount(<NodeExportPanel editor={editor} node={editor.state.doc.nodes[card.id]} figmaMode />)
    const setting = document.querySelector<HTMLElement>('.node-export-setting')!
    const format = setting.querySelector<HTMLButtonElement>('button[aria-label="Export format 1"]')!
    expect(format.classList.contains('menu-select-trigger')).toBe(true)
    expect(format.textContent).toContain('JPG')
    const iconButtons = [...setting.querySelectorAll<HTMLButtonElement>('button:not(.menu-select-trigger)')]
    expect(iconButtons).toHaveLength(2)

    interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
    await mount(<NodeExportPanel editor={editor} node={editor.state.doc.nodes[card.id]} figmaMode={false} />)
    const labels = [...document.querySelectorAll<HTMLElement>('.node-export-quality-row > span:first-child')]
    expect(labels).toHaveLength(1)
    expect(labels[0]?.textContent).toBe('JPG 质量')
    expect(labels[0]?.style.whiteSpace).toBe('nowrap')
    expect(labels[0]?.style.flexShrink).toBe('0')
    expect(labels[0]?.style.flexGrow).toBe('0')
  } finally {
    await act(async () => root?.unmount())
    root = undefined
    editor?.dispose()
    editor = undefined
  }
})

test('#4777 JPEG live preview renders JPEG with matte/quality matching the layer export', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const doc = blank('JPEG preview')
  doc.schemaVersion = 10
  const ellipse = node('ellipse', 0, 0, 140, 140)
  ellipse.name = 'Orange'
  ellipse.fills = [paint('#f97316')]
  ellipse.exportSettings = [{ id: uid(), format: 'jpeg', scale: 1, suffix: '' }]
  doc.nodes[ellipse.id] = ellipse
  doc.pages[0].children = [ellipse.id]
  editor = new Editor(doc)
  editor.select([ellipse.id])
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:preview')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  const exportImage = vi.spyOn(exportApi, 'exportImage').mockImplementation(async (_doc, _page, format) => ({
    name: `preview.${format}`,
    blob: new Blob([format], { type: format === 'jpeg' ? 'image/jpeg' : 'image/png' }),
    width: 140,
    height: 140,
  }))
  try {
    await mount(<NodeExportPanel editor={editor} node={editor.state.doc.nodes[ellipse.id]} figmaMode />)
    // JPEG's default white matte at quality 100 stays on the direct JPEG path.
    await act(async () => {
      const details = document.querySelector<HTMLDetailsElement>('details.node-export-live-preview')!
      details.open = true
      details.dispatchEvent(new Event('toggle', { bubbles: true }))
    })
    await vi.waitFor(() => expect(exportImage).toHaveBeenCalled())
    let call = exportImage.mock.calls.at(-1)
    expect(call?.[2]).toBe('jpeg')
    expect(call?.[7]).toMatchObject({ jpegQuality: 100 })
    expect(mockedTranscode).not.toHaveBeenCalled()

    // Changing quality or matte must rerender the preview through the same
    // PNG -> transcoded JPEG path used by "Preview and export layer".
    await act(async () => {
      const quality = document.querySelector<HTMLInputElement>('input[aria-label="图层 JPEG 质量"]')!
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(quality, '42')
      quality.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await vi.waitFor(() => expect(mockedTranscode.mock.calls.at(-1)?.[3]).toMatchObject({
      jpegQuality: 42,
      jpegMatteColor: '#ffffff',
    }))
    call = exportImage.mock.calls.at(-1)
    expect(call?.[2]).toBe('png')
    expect(mockedTranscode.mock.calls.at(-1)?.[1]).toBe('jpeg')
    await vi.waitFor(() => expect(document.querySelector('[data-testid="node-export-live-preview-img"]')).toBeTruthy())

    await act(async () => {
      document.querySelector<HTMLButtonElement>('button[aria-label="图层 JPEG 底色"]')!.click()
    })
    const hex = document.querySelector<HTMLInputElement>('.property-color-popover input[aria-label="填充颜色值"]')!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(hex, '#102030')
      hex.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      hex.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    await vi.waitFor(() => expect(mockedTranscode.mock.calls.at(-1)?.[3]).toMatchObject({
      jpegQuality: 42,
      jpegMatteColor: '#102030',
    }))
  } finally {
    await act(async () => root?.unmount())
    root = undefined
    editor?.dispose()
    editor = undefined
  }
})

test('#4777 WebP live preview honors lossy quality options', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const doc = blank('WebP preview')
  doc.schemaVersion = 10
  const shape = node('rectangle', 0, 0, 64, 48)
  shape.name = 'Tile'
  shape.fills = [paint('#2563eb')]
  shape.exportSettings = [{ id: uid(), format: 'webp', scale: 1, suffix: '' }]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  editor = new Editor(doc)
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:webp-preview')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  const exportImage = vi.spyOn(exportApi, 'exportImage').mockImplementation(async (_doc, _page, format) => ({
    name: `preview.${format}`,
    blob: new Blob([format], { type: format === 'webp' ? 'image/webp' : 'image/png' }),
    width: 64,
    height: 48,
  }))
  try {
    await mount(<NodeExportPanel editor={editor} node={editor.state.doc.nodes[shape.id]} figmaMode />)
    await act(async () => {
      const details = document.querySelector<HTMLDetailsElement>('details.node-export-live-preview')!
      details.open = true
      details.dispatchEvent(new Event('toggle', { bubbles: true }))
    })
    await vi.waitFor(() => expect(exportImage).toHaveBeenCalled())
    expect(exportImage.mock.calls.at(-1)?.[2]).toBe('webp')
    expect(mockedTranscode).not.toHaveBeenCalled()

    await act(async () => {
      document.querySelector<HTMLInputElement>('input[aria-label="WebP 无损编码"]')!.click()
    })
    await vi.waitFor(() => expect(document.querySelector<HTMLInputElement>('input[aria-label="图层 WebP 质量"]')).toBeTruthy())
    await act(async () => {
      const quality = document.querySelector<HTMLInputElement>('input[aria-label="图层 WebP 质量"]')!
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(quality, '35')
      quality.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await vi.waitFor(() => expect(mockedTranscode.mock.calls.at(-1)?.[3]).toMatchObject({
      webpLossless: false,
      webpQuality: 35,
    }))
    expect(exportImage.mock.calls.at(-1)?.[2]).toBe('png')
    expect(mockedTranscode.mock.calls.at(-1)?.[1]).toBe('webp')
  } finally {
    await act(async () => root?.unmount())
    root = undefined
    editor?.dispose()
    editor = undefined
  }
})

function assetEditor() {
  const doc = blank('Assets thumbnails')
  doc.schemaVersion = 10
  const rect = node('rectangle', 0, 0, 40, 30)
  const ellipse = node('ellipse', 80, 10, 20, 16)
  rect.name = 'Rect'
  ellipse.name = 'Ellipse'
  rect.fills = [paint('#e11d48')]
  ellipse.fills = [paint('#2563eb')]
  rect.exportSettings = [{ id: 'rect-png', format: 'png', scale: 1, suffix: '' }]
  ellipse.exportSettings = [{ id: 'ellipse-png', format: 'png', scale: 1, suffix: '' }]
  doc.nodes = { [rect.id]: rect, [ellipse.id]: ellipse }
  doc.pages[0].children = [rect.id, ellipse.id]
  const next = new Editor(doc)
  return { editor: next, rect, ellipse }
}

type TestObserver = {
  callback: IntersectionObserverCallback
  target?: Element
  disconnected: boolean
  trigger: () => void
}

function installIntersectionObserver() {
  const previous = (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver
  const observers: TestObserver[] = []
  class PreviewObserver {
    root = null
    rootMargin = ''
    thresholds = []
    private entry: TestObserver
    constructor(callback: IntersectionObserverCallback) {
      this.entry = {
        callback,
        disconnected: false,
        trigger: () => {
          if (!this.entry.target || this.entry.disconnected) return
          const item = { isIntersecting: true, intersectionRatio: 1, target: this.entry.target } as IntersectionObserverEntry
          this.entry.callback([item], this as unknown as IntersectionObserver)
        },
      }
      observers.push(this.entry)
    }
    observe(target: Element) { this.entry.target = target }
    unobserve() {}
    disconnect() { this.entry.disconnected = true }
    takeRecords() { return [] }
  }
  ;(globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = PreviewObserver
  return {
    observers,
    restore: () => {
      if (previous === undefined) delete (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver
      else (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = previous
    },
  }
}

function installPreviewFileReader() {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'FileReader')
  class PreviewFileReader {
    result: string | null = null
    onload: (() => void) | null = null
    abort() {}
    readAsDataURL(blob: Blob) {
      void Promise.resolve().then(() => {
        this.result = `data:${blob.type};base64,AA==`
        this.onload?.()
      })
    }
  }
  Object.defineProperty(globalThis, 'FileReader', { configurable: true, writable: true, value: PreviewFileReader })
  return () => {
    if (previous) Object.defineProperty(globalThis, 'FileReader', previous)
    else delete (globalThis as { FileReader?: unknown }).FileReader
  }
}

test('#4777 All Assets lazily previews visible layer thumbnails before export and falls back on failure', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const { editor: current, rect, ellipse } = assetEditor()
  editor = current
  const io = installIntersectionObserver()
  const restoreFileReader = installPreviewFileReader()
  const exportImage = vi.spyOn(exportApi, 'exportImage').mockImplementation(async (_doc, _page, _format, _scale, _color, _signal, target) => {
    const nodeId = target && target.kind === 'selection' ? target.nodeIds[0] : ''
    if (nodeId === rect.id) throw new Error('render failed')
    return { name: 'thumb.png', blob: new Blob(['thumb'], { type: 'image/png' }), width: 20, height: 16 }
  })
  try {
    await mount(<AllAssetsExport editor={current} encode={async () => ({ bytes: new Uint8Array([137, 80, 78, 71]), width: 20, height: 16 })} />)
    expect(document.querySelectorAll('.all-assets-thumb')).toHaveLength(2)
    expect(document.querySelectorAll('.all-assets-thumb img')).toHaveLength(0)
    expect(document.querySelectorAll('.all-assets-thumb-tag')).toHaveLength(2)
    expect(io.observers).toHaveLength(2)
    expect(exportImage).not.toHaveBeenCalled()

    // Only the intersecting row is rendered; the offscreen row keeps its tag.
    await act(async () => { io.observers[1]?.trigger() })
    await vi.waitFor(() => expect(document.querySelectorAll('.all-assets-thumb img')).toHaveLength(1))
    expect(document.querySelectorAll('.all-assets-thumb-tag')).toHaveLength(1)
    expect(exportImage).toHaveBeenCalledTimes(1)
    expect(exportImage.mock.calls[0]?.[2]).toBe('png')
    expect(exportImage.mock.calls[0]?.[6]).toEqual({ kind: 'selection', nodeIds: [ellipse.id] })

    // A failed render falls back to the format tag instead of an empty image.
    await act(async () => { io.observers[0]?.trigger() })
    await vi.waitFor(() => expect(exportImage).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(document.querySelectorAll('.all-assets-thumb img')).toHaveLength(1))
    expect(document.querySelectorAll('.all-assets-thumb-tag')).toHaveLength(1)
  } finally {
    await act(async () => root?.unmount())
    root = undefined
    editor?.dispose()
    editor = undefined
    restoreFileReader()
    io.restore()
  }
})

test('#4867 All Assets thumbnails share one 64px Blob URL per layer revision, ignore unrelated edits, and revoke on refresh/unmount', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const doc = blank('Thumb cache')
  doc.schemaVersion = 10
  const target = node('rectangle', 0, 0, 40, 30)
  target.name = 'Target'
  target.fills = [paint('#e11d48')]
  target.exportSettings = [
    { id: 'target-1x', format: 'png', scale: 1, suffix: '@1x' },
    { id: 'target-2x', format: 'png', scale: 2, suffix: '@2x' },
    { id: 'target-svg', format: 'svg', scale: 1, suffix: '' },
  ]
  const other = node('rectangle', 80, 0, 40, 30)
  other.name = 'Other'
  other.fills = [paint('#2563eb')]
  other.exportSettings = [{ id: 'other-png', format: 'png', scale: 1, suffix: '' }]
  doc.nodes = { [target.id]: target, [other.id]: other }
  doc.pages[0].children = [target.id, other.id]
  const current = new Editor(doc)
  editor = current
  const io = installIntersectionObserver()
  const blobs: Blob[] = []
  let sequence = 0
  const create = vi.spyOn(URL, 'createObjectURL').mockImplementation(value => {
    blobs.push(value as Blob)
    return `blob:thumb-${++sequence}`
  })
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  const exportImage = vi.spyOn(exportApi, 'exportImage').mockResolvedValue({
    name: 'thumb.png', blob: new Blob(['thumb'], { type: 'image/png' }), width: 40, height: 30,
  })
  try {
    await mount(<AllAssetsExport editor={current} encode={async () => ({ bytes: new Uint8Array([137, 80, 78, 71]), width: 40, height: 30 })} />)
    expect(document.querySelectorAll('.all-assets-thumb')).toHaveLength(4)
    expect(io.observers).toHaveLength(4)
    await act(async () => {
      io.observers[0]?.trigger()
      io.observers[1]?.trigger()
      io.observers[2]?.trigger()
      await Promise.resolve()
      await Promise.resolve()
    })
    await vi.waitFor(() => expect(document.querySelectorAll('.all-assets-thumb img')).toHaveLength(3))
    expect(exportImage).toHaveBeenCalledTimes(1)
    expect(create).toHaveBeenCalledTimes(1)
    expect(blobs[0]).toBeInstanceOf(Blob)
    const scale = exportImage.mock.calls[0]?.[3] as number
    expect(scale).toBeGreaterThan(0)
    expect(Math.max(40, 30) * scale).toBeLessThanOrEqual(64 + 1e-6)
    const sources = [...document.querySelectorAll<HTMLImageElement>('.all-assets-thumb img')].map(img => img.getAttribute('src'))
    expect(sources.every(src => src === 'blob:thumb-1')).toBe(true)

    // An unrelated layer edit keeps the cached thumbnail and does not re-export.
    await act(async () => {
      current.updateProperties([other.id], next => { next.fills = [paint('#16a34a')] })
      await Promise.resolve()
    })
    expect(exportImage).toHaveBeenCalledTimes(1)
    expect(document.querySelectorAll('.all-assets-thumb img')).toHaveLength(3)

    // Editing the layer changes its revision hash, revokes the old URL, and exports once.
    await act(async () => {
      current.updateProperties([target.id], next => { next.fills = [paint('#f97316')] })
      await Promise.resolve()
    })
    expect(revoke).toHaveBeenCalledWith('blob:thumb-1')
    const refreshed = io.observers.slice(io.observers.length - 3)
    await act(async () => {
      for (const observer of refreshed) observer.trigger()
      await Promise.resolve()
      await Promise.resolve()
    })
    await vi.waitFor(() => expect(document.querySelectorAll('.all-assets-thumb img')).toHaveLength(3))
    expect(exportImage).toHaveBeenCalledTimes(2)
    expect(create).toHaveBeenCalledTimes(2)
    expect([...document.querySelectorAll<HTMLImageElement>('.all-assets-thumb img')].every(img => img.getAttribute('src') === 'blob:thumb-2')).toBe(true)

    await act(async () => { await root?.unmount(); root = undefined })
    expect(revoke).toHaveBeenCalledWith('blob:thumb-2')
  } finally {
    await act(async () => root?.unmount())
    root = undefined
    editor?.dispose()
    editor = undefined
    io.restore()
  }
})
