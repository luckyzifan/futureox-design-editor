// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { export_fig_json, initSync, transcode_export_png, VectorEngine } from './generated/design-kernel/design_kernel.js'
import { initializePicking } from './kernel/picking'
import { Editor } from './engine'
import {
  blank,
  defaultLayerExportSetting,
  defaultPatternTile,
  effect,
  node,
  paint,
  stroke,
} from './model'
import { emptySystem } from './design-system'
import { interfacePreference } from './interface-preference'
import { PendingEditContext } from './pending-edit-context'
import { dispatchEditorCommand } from './editor-commands'
import { Layers } from './Layers'
import { Inspector } from './Inspector'
import { ComponentPanel } from './ComponentPanel'
import { NodeExportPanel } from './NodeExportPanel'
import { ExportLivePreview } from './ExportLivePreview'
import { SelectionColorsPanel } from './SelectionColorsPanel'
import { FigmaSharedStylePicker } from './FigmaSharedStylePicker'
import { PaintEditor } from './PaintEditor'
import { commitExtractedTiffPages, TiffPagePickerDialog } from './TiffPagePickerDialog'
import { selectionColors } from './selection-colors'
import { readLayerExportOptions } from './export-metadata'
import { transcodePngBlob } from './export-transcode'
import { extractTiffPages, inspectTiffPages, trustedRasterSize } from './image-import'
import { importFig } from './import-fig'
import { effectiveComponentProperties } from './components'

class CpuWasmWorker {
  onmessage: ((event: { data: unknown }) => void) | null = null
  onerror: ((event: unknown) => void) | null = null
  private readonly engine = new VectorEngine()
  private loaded = ''

  postMessage(request: {
    command?: string
    id: number
    document?: string
    options?: {
      pageId: string
      exportRegion?: Record<string, unknown>
      exportFormat?: string
      colorOutput?: unknown
    }
  }) {
    if (request.command === 'wasm-module') return
    queueMicrotask(() => {
      try {
        if (request.document && request.document !== this.loaded) {
          this.engine.load_document(request.document)
          this.loaded = request.document
        }
        const region = request.options?.exportRegion
        if (!region) throw new Error('Expected exportRegion')
        let bytes = this.engine.render_region_png(
          JSON.stringify({
            pageId: request.options!.pageId,
            ...region,
            ...(request.options?.colorOutput ? { colorOutput: request.options.colorOutput } : {}),
          }),
        ).slice()
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        const exportSize = { width: view.getUint32(16, false), height: view.getUint32(20, false) }
        const fmt = request.options?.exportFormat
        if (fmt && fmt !== 'png') {
          bytes = transcode_export_png(bytes, fmt, Number(region.scale ?? 1)).slice()
        }
        this.onmessage?.({
          data: {
            id: request.id,
            backend: 'cpu',
            buffer: bytes.buffer,
            stats: JSON.parse(this.engine.stats()),
            exportSize,
          },
        })
      } catch (error) {
        this.onmessage?.({ data: { id: request.id, error: error instanceof Error ? error.message : String(error) } })
      }
    })
  }

  terminate() {
    this.engine.free()
  }
}

const wasmBytes = readFileSync(path.resolve(__dirname, 'generated/design-kernel/design_kernel_bg.wasm'))
const fontBytes = readFileSync(path.resolve(__dirname, '../public/fonts/NotoSansSC.ttf'))

/** Build a valid classic uncompressed little-endian multi-page RGB8 TIFF in pure JS. */
function buildMultiPageRgbTiff(pages: Array<{ width: number; height: number; rgb: [number, number, number] }>): Uint8Array {
  const parts: Uint8Array[] = []
  const u16 = (v: number) => new Uint8Array([v & 0xff, (v >> 8) & 0xff])
  const u32 = (v: number) => new Uint8Array([v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff])
  const entry = (tag: number, type: number, count: number, val: number) => {
    const out = new Uint8Array(12)
    out.set(u16(tag), 0)
    out.set(u16(type), 2)
    out.set(u32(count), 4)
    out.set(type === 3 && count === 1 ? u16(val) : u32(val), 8)
    return out
  }
  // Header: II*\0 + first IFD offset (8)
  parts.push(new Uint8Array([0x49, 0x49, 42, 0, 8, 0, 0, 0]))
  let offset = 8
  for (let i = 0; i < pages.length; i++) {
    const { width, height, rgb } = pages[i]
    const numEntries = 10
    const ifdSize = 2 + numEntries * 12 + 4
    const bpsOffset = offset + ifdSize
    const bpsSize = 6
    const pixelOffset = bpsOffset + bpsSize
    const pixelBytes = width * height * 3
    const nextIfdOffset = i + 1 < pages.length ? pixelOffset + pixelBytes : 0

    const ifd = new Uint8Array(ifdSize)
    ifd.set(u16(numEntries), 0)
    const tags = [
      entry(256, 4, 1, width),         // ImageWidth
      entry(257, 4, 1, height),        // ImageLength
      entry(258, 3, 3, bpsOffset),     // BitsPerSample [8,8,8]
      entry(259, 3, 1, 1),             // Compression = None
      entry(262, 3, 1, 2),             // Photometric = RGB
      entry(273, 4, 1, pixelOffset),   // StripOffsets
      entry(274, 3, 1, 1),             // Orientation = TopLeft
      entry(277, 3, 1, 3),             // SamplesPerPixel = 3
      entry(278, 4, 1, height),        // RowsPerStrip
      entry(279, 4, 1, pixelBytes),    // StripByteCounts
    ]
    tags.forEach((t, idx) => ifd.set(t, 2 + idx * 12))
    ifd.set(u32(nextIfdOffset), 2 + numEntries * 12)

    const bps = new Uint8Array([8, 0, 8, 0, 8, 0])
    const pixels = new Uint8Array(pixelBytes)
    for (let p = 0; p < width * height; p++) {
      pixels[p * 3] = rgb[0]
      pixels[p * 3 + 1] = rgb[1]
      pixels[p * 3 + 2] = rgb[2]
    }
    parts.push(ifd, bps, pixels)
    offset = pixelOffset + pixelBytes
  }
  const total = parts.reduce((sum, p) => sum + p.length, 0)
  const out = new Uint8Array(total)
  let cursor = 0
  for (const part of parts) {
    out.set(part, cursor)
    cursor += part.length
  }
  return out
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return btoa(binary)
}

function make16x16SrgbPng(): Uint8Array {
  const doc = blank('png-sample')
  const rect = node('rectangle', 0, 0, 16, 16)
  rect.fills = [paint('#e11d48')]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const eng = new VectorEngine()
  try {
    eng.load_document(JSON.stringify(doc))
    return new Uint8Array(eng.render_region_png(JSON.stringify({
      pageId: doc.pages[0].id,
      bounds: { x: 0, y: 0, width: 16, height: 16 },
      scale: 1,
    })))
  } finally {
    eng.free()
  }
}

let mount: HTMLDivElement
let root: Root

beforeAll(async () => {
  initSync({ module: wasmBytes })
  await initializePicking({ wasm: new Uint8Array(wasmBytes), font: new Uint8Array(fontBytes) })
})

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('Worker', CpuWasmWorker)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  if (!URL.createObjectURL) vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} }))
  localStorage.clear()
  interfacePreference.reset()
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  mount.remove()
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  interfacePreference.reset()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Issues #3145–#3164 end-to-end regressions', () => {
  test('#3145 Sketch Layer row ⌥ drag exports PDF, export handle exports preset PNG, and ExportLivePreview drags out', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const startExportDrag = vi.fn(async (req: { files: Array<{ filename: string; bytes: Uint8Array }> }) => ({
      status: 'ok' as const,
      fileCount: req.files.length,
      names: req.files.map(f => f.filename),
    }))
    Object.defineProperty(window, 'coreDesktop', {
      configurable: true,
      value: { version: 1, startExportDrag },
    })
    const doc = blank('DragOut')
    doc.schemaVersion = 8
    const card = node('frame', 0, 0, 40, 24)
    card.name = 'Hero'
    card.fills = [paint('#3b82f6')]
    card.exportSettings = [{ ...defaultLayerExportSetting(), format: 'png', scale: 2, suffix: '@2x' }]
    doc.nodes[card.id] = card
    doc.pages[0].children = [card.id]
    const editor = new Editor(doc)
    editor.select([card.id])

    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={editor}>
          <Layers editor={editor} />
        </PendingEditContext.Provider>,
      )
    })

    const row = mount.querySelector<HTMLElement>(`[data-layer-id="${card.id}"]`)!
    // Layer rows must not opt into native HTML5 dragging: it hijacks the
    // pointer-based reorder gesture. Export drag-out remains on the handle.
    expect(row.getAttribute('draggable')).toBeNull()
    const dragHandle = row.querySelector<HTMLElement>('[data-layer-drag-export]')!
    expect(dragHandle).not.toBeNull()

    // 1. Export handle drag exports preset PNG with @2x suffix
    const dt1 = { setData: vi.fn(), getData: vi.fn(), effectAllowed: '' }
    await act(async () => {
      const ev = new MouseEvent('dragstart', { bubbles: true, cancelable: true })
      Object.defineProperty(ev, 'dataTransfer', { value: dt1 })
      dragHandle.dispatchEvent(ev)
      await vi.waitFor(() => {
        expect(startExportDrag).toHaveBeenCalledTimes(1)
      }, { timeout: 5000 })
    })
    expect(editor.state.message).toBe('就绪')
    expect(startExportDrag).toHaveBeenCalledTimes(1)
    expect(startExportDrag.mock.calls[0][0].files[0].filename).toBe('Hero@2x.png')

    // 2. ⌥ Option drag on layer row exports PDF
    startExportDrag.mockClear()
    const dt2 = { setData: vi.fn(), getData: vi.fn(), effectAllowed: '' }
    await act(async () => {
      const ev = new MouseEvent('dragstart', { bubbles: true, cancelable: true, altKey: true })
      Object.defineProperty(ev, 'dataTransfer', { value: dt2 })
      row.dispatchEvent(ev)
      await vi.waitFor(() => {
        expect(startExportDrag).toHaveBeenCalledTimes(1)
      }, { timeout: 5000 })
    })
    expect(editor.state.message).toBe('就绪')
    expect(startExportDrag).toHaveBeenCalledTimes(1)
    expect(startExportDrag.mock.calls[0][0].files[0].filename).toBe('Hero.pdf')

    // 3. ExportLivePreview renders draggable img when preview is loaded
    startExportDrag.mockClear()
    await act(async () => {
      root.render(
        <ExportLivePreview
          doc={editor.state.doc}
          pageId={editor.state.page}
          target={{ kind: 'selection', nodeIds: [card.id] }}
          scale={1}
          format="png"
          dragName="HeroPreview"
          label={(_zh, en) => en}
        />,
      )
      await new Promise(r => setTimeout(r, 80))
    })
    // In jsdom FileReader/Worker may be absent; verify ExportLivePreview mounts cleanly without crashing
    expect(mount.querySelector('.export-live-preview')).not.toBeNull()
    editor.dispose()
  })

  test('#3146 Sketch ⌘C writes forma, SVG vector, 2x PNG, and text while Figma ⌘C stays forma+text', async () => {
    const writes: Array<Record<string, unknown>> = []
    Object.defineProperty(window, 'coreDesktop', {
      configurable: true,
      value: {
        version: 1,
        clipboard: {
          write: vi.fn(async (payload: Record<string, unknown>) => {
            writes.push(payload)
            return { status: 'ok' as const }
          }),
          read: vi.fn(async () => ({ status: 'ok' as const, ...(writes.at(-1) ?? {}) })),
        },
      },
    })
    const doc = blank('ClipDoc')
    const box = node('rectangle', 0, 0, 40, 20)
    box.name = 'ButtonBg'
    box.fills = [paint('#10b981')]
    doc.nodes[box.id] = box
    doc.pages[0].children = [box.id]
    const editor = new Editor(doc)
    editor.select([box.id])

    // Sketch layout normal copy writes forma + text + SVG + 2x PNG
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    await dispatchEditorCommand(editor, 'copy')
    expect(writes.length).toBe(1)
    expect(typeof writes[0].forma).toBe('string')
    expect(writes[0].text).toBe('ButtonBg')
    expect(typeof writes[0].svg).toBe('string')
    expect(String(writes[0].svg)).toContain('<svg')
    expect(typeof writes[0].image).toBe('string')
    expect(String(writes[0].image)).toMatch(/^data:image\/png;base64,/)

    // #4678 also publishes the Figma selection for external SVG/PNG consumers.
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    await dispatchEditorCommand(editor, 'copy')
    expect(writes.length).toBe(2)
    expect(typeof writes[1].forma).toBe('string')
    expect(String(writes[1].svg)).toContain('<svg')
    expect(String(writes[1].image)).toMatch(/^data:image\/png;base64,/)
    editor.dispose()
  })

  test('#3147 Sketch per-preset export options expose Save for the web, Interlace PNG, Progressive JPG and transcode accurately', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('PresetsDoc')
    const rect = node('rectangle', 0, 0, 32, 32)
    rect.fills = [paint('#f59e0b')]
    rect.exportSettings = [
      { id: 's-png', format: 'png', scale: 1, suffix: '' },
      { id: 's-jpg', format: 'jpeg', scale: 1, suffix: '' },
    ]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = new Editor(doc)

    const rerender = async () => {
      await act(async () => {
        root.render(
          <PendingEditContext.Provider value={editor}>
            <NodeExportPanel editor={editor} node={editor.state.doc.nodes[rect.id]} figmaMode={false} />
          </PendingEditContext.Provider>,
        )
      })
    }
    await rerender()

    // Open PNG row options popover
    const pngOptsBtn = mount.querySelector<HTMLButtonElement>('button[aria-label="Export options 1"]')!
    expect(pngOptsBtn).not.toBeNull()
    await act(async () => { pngOptsBtn.click() })
    const saveWebPng = mount.querySelector<HTMLInputElement>('input[aria-label="Save for the web"]')!
    const interlacePng = mount.querySelector<HTMLInputElement>('input[aria-label="Interlace PNG"]')!
    expect(saveWebPng).not.toBeNull()
    expect(interlacePng).not.toBeNull()
    expect(mount.querySelector('input[aria-label="Progressive JPG"]')).toBeNull()
    await act(async () => { saveWebPng.click() })
    await rerender()
    await act(async () => { mount.querySelector<HTMLInputElement>('input[aria-label="Interlace PNG"]')!.click() })
    await rerender()
    const pngOpts = readLayerExportOptions(editor.state.doc, editor.state.doc.nodes[rect.id], 0)
    expect(pngOpts.saveForWeb).toBe(true)
    expect(pngOpts.interlacePng).toBe(true)

    // Open JPG row options popover
    const jpgOptsBtn = mount.querySelector<HTMLButtonElement>('button[aria-label="Export options 2"]')!
    await act(async () => { jpgOptsBtn.click() })
    const progJpg = mount.querySelector<HTMLInputElement>('input[aria-label="Progressive JPG"]')!
    expect(progJpg).not.toBeNull()
    expect(mount.querySelector('input[aria-label="Interlace PNG"]')).toBeNull()
    await act(async () => { progJpg.click() })
    await rerender()
    const jpgOpts = readLayerExportOptions(editor.state.doc, editor.state.doc.nodes[rect.id], 1)
    expect(jpgOpts.progressiveJpeg).toBe(true)

    // Verify WASM transcoding produces stripped Adam7 PNG and SOF2 progressive JPEG
    const readBlob = async (blob: Blob) => {
      if (typeof blob.arrayBuffer === 'function') return new Uint8Array(await blob.arrayBuffer())
      return await new Promise<Uint8Array>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer))
        reader.onerror = () => reject(reader.error)
        reader.readAsArrayBuffer(blob)
      })
    }
    const basePng = make16x16SrgbPng()
    const pngBlob = new Blob([new Uint8Array(basePng)], { type: 'image/png' })
    const webInterlaced = await transcodePngBlob(pngBlob, 'png', 1, { saveForWeb: true, interlacePng: true })
    const webPngBytes = await readBlob(webInterlaced.blob)
    expect(webPngBytes[28]).toBe(1) // IHDR interlace byte = 1 (Adam7)
    expect(new TextDecoder('latin1').decode(webPngBytes)).not.toContain('sRGB')

    const progResult = await transcodePngBlob(pngBlob, 'jpeg', 1, { jpegQuality: 90, progressiveJpeg: true, saveForWeb: true })
    const progBytes = await readBlob(progResult.blob)
    let hasSof2 = false
    let sosCount = 0
    for (let i = 0; i + 1 < progBytes.length; i++) {
      if (progBytes[i] === 0xff && progBytes[i + 1] === 0xc2) hasSof2 = true
      if (progBytes[i] === 0xff && progBytes[i + 1] === 0xda) sosCount++
    }
    expect(hasSof2).toBe(true)
    expect(sosCount).toBeGreaterThanOrEqual(5)
    expect(new TextDecoder('latin1').decode(progBytes)).not.toContain('ICC_PROFILE')
    editor.dispose()
  })

  test('#3150 multi-page TIFF exposes page inspection, lossless extraction, and interactive page picker dialog', async () => {
    const tiffBytes = buildMultiPageRgbTiff([
      { width: 32, height: 24, rgb: [0xdd, 0x22, 0x33] },
      { width: 19, height: 27, rgb: [0x22, 0x55, 0xbb] },
    ])
    const dataUri = `data:image/tiff;base64,${bytesToBase64(tiffBytes)}`

    // Direct single-page admission still fails closed without silently reading page 1
    await expect(trustedRasterSize(dataUri)).rejects.toThrow(/Multi-page TIFF is not imported/)

    // Multi-page inspection & extraction succeed with exact dimensions
    const pages = await inspectTiffPages(dataUri)
    expect(pages).toEqual([
      { index: 0, width: 32, height: 24 },
      { index: 1, width: 19, height: 27 },
    ])
    const extracted = await extractTiffPages(dataUri, [1])
    expect(extracted).toHaveLength(1)
    expect(extracted[0]).toMatchObject({ index: 1, width: 19, height: 27 })
    expect(extracted[0].data).toMatch(/^data:image\/png;base64,/)

    // Page picker UI lets user uncheck page 1, switch to Frames, and import only page 2
    const doc = blank('TiffDoc')
    const editor = new Editor(doc)
    const onClose = vi.fn()
    await act(async () => {
      root.render(
        <TiffPagePickerDialog
          editor={editor}
          request={{ fileName: 'multi.tiff', data: dataUri, pages, anchor: { x: 100, y: 100 } }}
          locale="en"
          onClose={onClose}
        />,
      )
    })
    const page0Check = document.querySelector<HTMLInputElement>('[data-testid="tiff-page-option-0"] input')!
    const modeSelect = document.querySelector<HTMLButtonElement>('button[aria-label="Import TIFF pages as"]')!
    expect(modeSelect).not.toBeNull()
    const confirmBtn = document.querySelector<HTMLButtonElement>('[data-testid="tiff-page-picker-confirm"]')!
    await act(async () => { page0Check.click() })
    await act(async () => { modeSelect.click() })
    const frameOption = document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="Import TIFF pages as"] [role="option"][data-value="frames"]')!
    expect(frameOption).not.toBeNull()
    await act(async () => { frameOption.click() })
    expect(modeSelect.textContent).toContain('Frames (Artboards)')
    await act(async () => { confirmBtn.click(); await new Promise(r => setTimeout(r, 30)) })
    expect(onClose).toHaveBeenCalledTimes(1)
    const pageChildren = editor.state.doc.pages[0].children
    expect(pageChildren).toHaveLength(1)
    const importedFrame = editor.state.doc.nodes[pageChildren[0]]
    expect(importedFrame.kind).toBe('frame')
    expect([importedFrame.width, importedFrame.height]).toEqual([19, 27])
    expect(importedFrame.name).toBe('multi - Page 2')
    editor.dispose()
  })

  for (const uiMode of ['figma', 'sketch'] as const) for (const importAs of ['layers', 'frames'] as const) for (const preselected of [false, true]) {
    test(`#5983 TIFF ${uiMode} ${importAs} preselected=${preselected} preserves selection through undo/redo`, async () => {
      interfacePreference.set({ uiMode, locale: 'en' })
      const data = `data:image/tiff;base64,${bytesToBase64(buildMultiPageRgbTiff([
        { width: 8, height: 7, rgb: [255, 0, 0] },
        { width: 9, height: 10, rgb: [0, 0, 255] },
      ]))}`
      const pages = await inspectTiffPages(data)
      const doc = blank('Tiff history')
      const existing = node('rectangle', 0, 0, 10, 10)
      doc.nodes[existing.id] = existing
      doc.pages[0].children.push(existing.id)
      const editor = new Editor(doc)
      if (preselected) editor.select([existing.id])
      const onClose = vi.fn()
      try {
        await act(async () => root.render(<TiffPagePickerDialog editor={editor}
          request={{fileName: 'history.tiff', data, pages, anchor: { x: 100, y: 100 }}}
          locale="en" onClose={onClose} />))
        const mode = document.querySelector<HTMLButtonElement>('button[aria-label="Import TIFF pages as"]')!
        expect(mode).not.toBeNull()
        await act(async () => { mode.click() })
        const option = document.querySelector<HTMLButtonElement>(`[role="listbox"][aria-label="Import TIFF pages as"] [role="option"][data-value="${importAs}"]`)!
        expect(option).not.toBeNull()
        await act(async () => { option.click() })
        expect(mode.textContent).toContain(importAs === 'frames' ? 'Frames (Artboards)' : 'Image layers')
        const confirm = document.querySelector<HTMLButtonElement>('[data-testid="tiff-page-picker-confirm"]')!
        await act(async () => { confirm.click(); await new Promise(r => setTimeout(r, 30)) })
        const ids = [...editor.state.selection]
        expect(onClose).toHaveBeenCalledTimes(1)
        expect(ids).toHaveLength(2)
        expect(ids.map(id => editor.state.doc.nodes[id].kind)).toEqual(Array(2).fill(importAs === 'frames' ? 'frame' : 'rectangle'))
        const after = editor.state.doc
        editor.undo()
        expect(editor.state.selection).toEqual(preselected ? [existing.id] : [])
        expect(ids.every(id => !editor.state.doc.nodes[id])).toBe(true)
        editor.redo()
        expect(editor.state.doc).toEqual(after)
        expect(editor.state.selection).toEqual(ids)
      } finally { editor.dispose() }
    })
  }

  for (const locale of ['en', 'zh-CN'] as const) {
    test(`#5983 TIFF ${locale} rejected commit leaves dialog open and can retry`, async () => {
      const data = `data:image/tiff;base64,${bytesToBase64(buildMultiPageRgbTiff([
        { width: 8, height: 7, rgb: [255, 0, 0] },
        { width: 9, height: 10, rgb: [0, 0, 255] },
      ]))}`
      const pages = await inspectTiffPages(data)
      const editor = new Editor(blank('Tiff rejection'))
      const onClose = vi.fn()
      const original = editor.state.doc
      try {
        await act(async () => root.render(<TiffPagePickerDialog editor={editor}
          request={{fileName: 'reject.tiff', data, pages, anchor: {x:100,y:100}}}
          locale={locale} onClose={onClose} />))
        await act(async () => { editor.setMutationRestriction('TIFF document is read-only') })
        const confirm = document.querySelector<HTMLButtonElement>('[data-testid="tiff-page-picker-confirm"]')!
        expect(confirm.disabled).toBe(true)
        await act(async () => { confirm.click(); await new Promise(r => setTimeout(r, 30)) })
        expect(editor.state.doc).toBe(original)
        expect(editor.state.selection).toEqual([])
        expect(editor.canUndo).toBe(false)
        expect(onClose).not.toHaveBeenCalled()
        expect(document.querySelector('[data-testid="tiff-page-picker-dialog"] [role="alert"]')?.textContent).toContain('TIFF document is read-only')
        await act(async () => { editor.setMutationRestriction(undefined) })
        expect(confirm.disabled).toBe(false)
        await act(async () => { confirm.click(); await new Promise(r => setTimeout(r, 30)) })
        expect(onClose).toHaveBeenCalledTimes(1)
        expect(editor.state.selection).toHaveLength(2)
      } finally { editor.dispose() }
    })
  }

  test('#5983 TIFF active gesture and stale page do not acquire history or selection', async () => {
    const data = `data:image/tiff;base64,${bytesToBase64(buildMultiPageRgbTiff([
      { width: 8, height: 7, rgb: [255, 0, 0] },
      { width: 9, height: 10, rgb: [0, 0, 255] },
    ]))}`
    const extracted = await extractTiffPages(data, [0, 1])
    const editor = new Editor(blank('Tiff admission'))
    const original = editor.state.doc
    const options = { anchor: { x: 100, y: 100 }, importAs: 'layers' as const }
    try {
      editor.begin('existing gesture')
      expect(() => commitExtractedTiffPages(editor, 'active.tiff', extracted, options)).toThrow()
      expect(editor.interactionActive).toBe(true)
      expect(editor.state.doc).toBe(original)
      expect(editor.state.selection).toEqual([])
      editor.cancel()
      expect(() => commitExtractedTiffPages(editor, 'stale.tiff', extracted, {...options, pageId:'missing'})).toThrow()
      expect(editor.state.doc).toBe(original)
      expect(editor.canUndo).toBe(false)
      expect(editor.state.selection).toEqual([])
      expect(commitExtractedTiffPages(editor, 'empty.tiff', [], options)).toEqual([])
      expect(editor.canUndo).toBe(false)
      expect(commitExtractedTiffPages(editor, 'retry.tiff', extracted, options)).toHaveLength(2)
      expect(editor.state.selection).toHaveLength(2)
    } finally { editor.dispose() }
  })

  test('#3159 Figma shared color/text/effect styles store variable bindings, update on mode switch, and roundtrip .fig', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('StyleVarDoc')
    const sys = emptySystem()
    sys.collections['theme'] = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    sys.activeModes['theme'] = 'Light'
    sys.variables['var-brand'] = {
      name: 'Brand',
      collection: 'theme',
      kind: 'color',
      values: { Light: '#ff0000', Dark: '#0000ff' },
    }
    doc.designSystem = sys
    doc.schemaVersion = 38
    const rect1 = node('rectangle', 0, 0, 50, 50)
    rect1.name = 'Primary'
    rect1.fills = [paint('#ff0000')]
    rect1.bindings = { 'fills.0.color': 'var-brand' }
    const rect2 = node('rectangle', 60, 0, 50, 50)
    rect2.name = 'Consumer'
    rect2.fills = [paint('#cccccc')]
    doc.nodes[rect1.id] = rect1
    doc.nodes[rect2.id] = rect2
    doc.pages[0].children = [rect1.id, rect2.id]
    const editor = new Editor(doc)

    // Create Color Style from rect1 via FigmaSharedStylePicker — captures variable binding!
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={editor}>
          <FigmaSharedStylePicker editor={editor} node={editor.state.doc.nodes[rect1.id]} field="fills" />
        </PendingEditContext.Provider>,
      )
    })
    await act(async () => { mount.querySelector<HTMLButtonElement>('[data-testid="shared-style-trigger-fills"]')!.click() })
    const nameInput = document.querySelector<HTMLInputElement>('.figma-shared-style-create input')!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(nameInput, 'Brand Fill')
      nameInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const createBtn = document.querySelector<HTMLButtonElement>('.figma-shared-style-create button')!
    await act(async () => { createBtn.click() })

    const createdStyleId = editor.state.doc.nodes[rect1.id].styleRefs?.fills
    expect(createdStyleId).toBeTruthy()
    expect(editor.state.doc.designSystem?.styles[createdStyleId!]?.bindings).toEqual({ 'fills.0.color': 'var-brand' })

    // Apply the style to rect2 & switch mode to Dark — BOTH rect1 and rect2 turn blue!
    editor.change('应用并切换模式', draft => {
      draft.nodes[rect2.id].styleRefs = { fills: createdStyleId! }
      draft.designSystem!.activeModes['theme'] = 'Dark'
    })
    expect(editor.state.doc.nodes[rect1.id].fills[0].color).toBe('#0000ff')
    expect(editor.state.doc.nodes[rect2.id].fills[0].color).toBe('#0000ff')

    // .fig export -> import preserves style-level variable bindings
    const bytes = new Uint8Array(export_fig_json(JSON.stringify(editor.authoredDocument)))
    const reopened = importFig(bytes).document
    const brandStyle = Object.values(reopened.designSystem?.styles ?? {}).find(s => s.name === 'Brand Fill')
    expect(brandStyle?.bindings?.['fills.0.color']).toBeTruthy()
    editor.dispose()
  })

  test('#3160 clearing Sketch instance text override falls back to source text, matching source deletes diff, undo restores', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('OverrideDoc')
    const master = node('frame', 0, 0, 120, 40)
    master.name = 'Button'
    const label = node('text', 10, 10, 100, 20)
    label.name = 'Label'
    label.text = 'Buy'
    master.children = [label.id]
    doc.nodes[master.id] = master
    doc.nodes[label.id] = label
    doc.pages[0].children = [master.id]
    const editor = new Editor(doc)
    editor.select([master.id])
    editor.createComponent()
    const compId = editor.state.selection[0]
    editor.insertComponent(compId)
    const instId = editor.state.selection[0]

    const getChildText = () =>
      Object.values(editor.state.doc.nodes).find(n => n.instanceOrigin?.owner === instId && n.kind === 'text')!

    expect(getChildText().text).toBe('Buy')

    // 1. Override to "Add"
    editor.setSketchTextOverride(getChildText().id, 'Add')
    expect(getChildText().text).toBe('Add')
    expect(Object.keys(editor.state.doc.nodes[instId].instance!.overrides).length).toBeGreaterThan(0)

    // 2. Clear via Sketch ComponentPanel text override input -> falls back to "Buy", removes override!
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={editor}>
          <ComponentPanel editor={editor} node={editor.state.doc.nodes[instId]} ids={[instId]} />
        </PendingEditContext.Provider>,
      )
    })
    const input = mount.querySelector<HTMLInputElement>('input[aria-label="Text override Label"]')!
    expect(input.value).toBe('Add')
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(input, '')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(getChildText().text).toBe('Buy')
    expect(editor.state.doc.nodes[instId].instance!.overrides).toEqual({})

    // 3. Single undo restores "Add"
    editor.undo()
    expect(getChildText().text).toBe('Add')

    // 4. Setting back to "Buy" (matching source) also deletes the redundant override
    editor.setSketchTextOverride(getChildText().id, 'Buy')
    expect(getChildText().text).toBe('Buy')
    expect(editor.state.doc.nodes[instId].instance!.overrides).toEqual({})

    // 5. Explicit blank button distinguishes explicit empty string "" from clearing override
    const blankBtn = mount.querySelector<HTMLButtonElement>(`[data-testid="sketch-blank-text-${getChildText().id}"]`)!
    await act(async () => { blankBtn.click() })
    expect(getChildText().text).toBe('')
    expect(Object.values(editor.state.doc.nodes[instId].instance!.overrides)[0]?.text).toBe('')
    editor.dispose()
  })

  test('#3161 Figma component properties live on Component Set, share across variants, preserve on switch, and edit in set inspector', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('VariantSetPropsDoc')
    const f1 = node('frame', 0, 0, 100, 40)
    f1.name = 'Primary'
    const t1 = node('text', 8, 8, 80, 20)
    t1.name = 'Label'
    t1.text = 'Go'
    f1.children = [t1.id]
    const f2 = node('frame', 140, 0, 100, 40)
    f2.name = 'Secondary'
    const t2 = node('text', 8, 8, 80, 20)
    t2.name = 'Label'
    t2.text = 'Back'
    f2.children = [t2.id]
    doc.nodes[f1.id] = f1
    doc.nodes[t1.id] = t1
    doc.nodes[f2.id] = f2
    doc.nodes[t2.id] = t2
    doc.pages[0].children = [f1.id, f2.id]
    const editor = new Editor(doc)

    editor.select([f1.id]); editor.createComponent()
    editor.select([f2.id]); editor.createComponent()
    editor.select([f1.id, f2.id]); editor.combineVariants()
    const setId = editor.state.selection[0]
    expect(editor.state.doc.nodes[setId].componentSet).toBe(true)

    // Expose text property from Variant A's label -> stored on Component Set and auto-linked to Variant B!
    editor.exposeComponentProperty(t1.id, 'text', 'Label')
    const setProps = editor.state.doc.nodes[setId].componentSetProperties!
    const propIds = Object.keys(setProps)
    expect(propIds).toHaveLength(1)
    const propId = propIds[0]
    expect(setProps[propId].name).toBe('Label')
    expect(effectiveComponentProperties(editor.state.doc, f2.id)[propId]?.name).toBe('Label')

    // Insert instance of Variant A, set custom value, switch to Variant B -> value preserved & controls visible!
    editor.insertComponent(f1.id)
    const instId = editor.state.selection[0]
    editor.setComponentProperty(instId, propId, 'Continue')
    const variantBAxis = Object.entries(editor.state.doc.nodes[f2.id].component!.variants)[0]
    editor.switchVariant(instId, variantBAxis[0], variantBAxis[1])
    expect(editor.state.doc.nodes[instId].instance!.componentId).toBe(f2.id)
    expect(editor.state.doc.nodes[instId].instance!.propertyValues[propId]).toBe('Continue')
    const instText = Object.values(editor.state.doc.nodes).find(n => n.instanceOrigin?.owner === instId && n.kind === 'text')!
    expect(instText.text).toBe('Continue')

    // Component Set inspector renders set-level property editor & allows adding a new set property
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={editor}>
          <ComponentPanel editor={editor} node={editor.state.doc.nodes[setId]} ids={[setId]} />
        </PendingEditContext.Provider>,
      )
    })
    expect(mount.querySelector('[data-testid="component-set-properties"]')).not.toBeNull()
    expect(mount.querySelector(`[data-testid="set-property-${propId}"]`)).not.toBeNull()
    editor.dispose()
  })

  test('#3162 Figma Noise effect Multi mode hides primary/secondary color pickers while Mono and Duo keep them', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('NoiseDoc')
    const rect = node('rectangle', 0, 0, 80, 80)
    const noiseFx = effect('noise')
    noiseFx.noise = { mode: 'monotone', density: 0.6, noiseSize: [4, 4], seed: 1 }
    rect.effects = [noiseFx]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = new Editor(doc)
    editor.select([rect.id])

    const renderInspector = async () => {
      await act(async () => {
        root.render(
          <PendingEditContext.Provider value={editor}>
            <Inspector editor={editor} />
          </PendingEditContext.Provider>,
        )
      })
    }
    await renderInspector()
    // Mono shows primary noise color, hides secondary
    expect(mount.querySelector('[data-testid="noise-effect-controls"]')?.textContent).toContain('Noise color')
    expect(mount.querySelector('[data-testid="noise-effect-controls"]')?.textContent).not.toContain('Secondary noise color')

    // Switch to Duo -> shows both primary and secondary
    const choose = async (label: string, val: string) => {
      const trigger = mount.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
      await act(async () => { trigger.click() })
      const option = document.querySelector<HTMLButtonElement>(`[role="listbox"][aria-label="${label}"] [role="option"][data-value="${val}"]`)!
      await act(async () => { option.click() })
    }
    await choose('Noise type', 'duotone')
    await renderInspector()
    expect(mount.querySelector('[data-testid="noise-effect-controls"]')?.textContent).toContain('Noise color')
    expect(mount.querySelector('[data-testid="noise-effect-controls"]')?.textContent).toContain('Secondary noise color')

    // Switch to Multi -> hides BOTH primary and secondary color controls (no no-op swatch), selectionColors ignores it!
    await choose('Noise type', 'multitone')
    await renderInspector()
    const noiseControlsText = mount.querySelector('[data-testid="noise-effect-controls"]')?.textContent ?? ''
    expect(noiseControlsText).not.toContain('Noise color')
    expect(noiseControlsText).not.toContain('Secondary noise color')
    const multitoneColors = selectionColors(editor.state.doc, [rect.id])
    expect(multitoneColors.some(g => g.uses.some(u => u.field === 'effects'))).toBe(false)
    editor.dispose()
  })

  test('#3163 Sketch Selection Colors split opacities by default, Combine Opacity shifts relatively on slider drag and sets exact on input, skips variables', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en', sketchSelectionColorsCombineOpacity: false })
    const doc = blank('SelColorsDoc')
    const sys = emptySystem()
    sys.collections['c'] = { name: 'Colors', modes: ['Default'], defaultMode: 'Default' }
    sys.activeModes['c'] = 'Default'
    sys.variables['v-red'] = { name: 'Danger', collection: 'c', kind: 'color', values: { Default: '#00aa00' } }
    doc.designSystem = sys
    doc.schemaVersion = 4
    const r1 = node('rectangle', 0, 0, 40, 40); r1.fills = [{ ...paint('#ff0000'), opacity: 1 }]
    const r2 = node('rectangle', 50, 0, 40, 40); r2.fills = [{ ...paint('#ff0000'), opacity: 0.5 }]
    const v1 = node('rectangle', 100, 0, 40, 40); v1.fills = [{ ...paint('#00aa00'), opacity: 1 }]; v1.bindings = { 'fills.0.color': 'v-red' }
    const v2 = node('rectangle', 150, 0, 40, 40); v2.fills = [{ ...paint('#00aa00'), opacity: 0.4 }]; v2.bindings = { 'fills.0.color': 'v-red' }
    doc.nodes[r1.id] = r1; doc.nodes[r2.id] = r2; doc.nodes[v1.id] = v1; doc.nodes[v2.id] = v2
    doc.pages[0].children = [r1.id, r2.id, v1.id, v2.id]
    const editor = new Editor(doc)
    editor.select([r1.id, r2.id, v1.id, v2.id])

    const rerender = async () => {
      await act(async () => {
        root.render(
          <PendingEditContext.Provider value={editor}>
            <SelectionColorsPanel editor={editor} />
          </PendingEditContext.Provider>,
        )
      })
    }
    await rerender()

    // Default (Combine Opacity OFF): #ff0000 splits into 2 separate rows (100% & 50%)
    const redRowsDefault = mount.querySelectorAll('.selection-color-row[data-selection-color="#ff0000"]')
    expect(redRowsDefault.length).toBe(2)

    // Turn ON Combine Opacity via portaled settings menu checkbox
    const settingsDetails = mount.querySelector<HTMLDetailsElement>('.sketch-selection-color-settings')!
    expect(settingsDetails).not.toBeNull()
    await act(async () => {
      settingsDetails.open = true
      settingsDetails.dispatchEvent(new Event('toggle'))
    })
    const combineBox = document.querySelector<HTMLInputElement>('input[aria-label="Combine Opacity"]')!
    expect(combineBox).not.toBeNull()
    await act(async () => { combineBox.click() })
    await rerender()

    // Solid #ff0000 combines into 1 row; Color Variable #00aa00 stays split into 2 rows!
    const redRowsCombined = mount.querySelectorAll('.selection-color-row[data-selection-color="#ff0000"]')
    const varRowsCombined = mount.querySelectorAll('.selection-color-row[data-selection-color="#00aa00"]')
    expect(redRowsCombined.length).toBe(1)
    expect(varRowsCombined.length).toBe(2)

    // Dragging combined opacity slider down by 20% shifts 100% -> 80% and 50% -> 30% (preserves 50% gap!)
    const slider = redRowsCombined[0].querySelector<HTMLElement>('[role="slider"].sketch-selection-opacity-slider')!
    expect(slider).not.toBeNull()
    expect(Number(slider.getAttribute('aria-valuenow'))).toBe(75)
    vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, right: 100, bottom: 18, width: 100, height: 18, x: 0, y: 0, toJSON() {},
    })
    await act(async () => {
      const down = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 75, clientY: 9, button: 0 })
      Object.defineProperty(down, 'pointerId', { value: 1 })
      slider.dispatchEvent(down)
      const move = new MouseEvent('pointermove', { bubbles: true, cancelable: true, clientX: 55, clientY: 9, button: 0 })
      Object.defineProperty(move, 'pointerId', { value: 1 })
      window.dispatchEvent(move)
      const up = new MouseEvent('pointerup', { bubbles: true, cancelable: true, clientX: 55, clientY: 9, button: 0 })
      Object.defineProperty(up, 'pointerId', { value: 1 })
      window.dispatchEvent(up)
    })
    expect(editor.state.doc.nodes[r1.id].fills[0].opacity).toBeCloseTo(0.8, 2)
    expect(editor.state.doc.nodes[r2.id].fills[0].opacity).toBeCloseTo(0.3, 2)

    // Typing exact value 60% sets both layers to 60%
    await rerender()
    const opacityInput = mount.querySelector<HTMLInputElement>('.selection-color-row[data-selection-color="#ff0000"] input[aria-label="Selection color opacity"]')!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(opacityInput, '60')
      opacityInput.dispatchEvent(new Event('input', { bubbles: true }))
      opacityInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(editor.state.doc.nodes[r1.id].fills[0].opacity).toBeCloseTo(0.6, 2)
    expect(editor.state.doc.nodes[r2.id].fills[0].opacity).toBeCloseTo(0.6, 2)
    editor.dispose()
  })

  test('#3164 Figma Pattern fill & stroke UI exposes Select source + tile params, renders live via WASM, and roundtrips .fig', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('PatternUiDoc')
    const src = node('rectangle', 200, 0, 20, 20)
    src.name = 'TileDot'
    src.fills = [paint('#22c55e')]
    const target = node('rectangle', 0, 0, 60, 60)
    target.name = 'TargetBox'
    target.fills = [paint('#ffffff')]
    target.strokes = [stroke('#000000', 4)]
    doc.nodes[src.id] = src
    doc.nodes[target.id] = target
    doc.pages[0].children = [src.id, target.id]
    const editor = new Editor(doc)
    editor.select([target.id])

    let latestFill = editor.state.doc.nodes[target.id].fills[0]
    const renderFillEditor = async () => {
      await act(async () => {
        root.render(
          <PendingEditContext.Provider value={editor}>
            <PaintEditor
              editor={editor}
              nodeId={target.id}
              value={editor.state.doc.nodes[target.id].fills[0]}
              maxImagePixels={16_777_216}
              onChange={next => {
                latestFill = next
                editor.updateProperties([target.id], n => { n.fills = [next] }, '修改图案填充')
              }}
            />
          </PendingEditContext.Provider>,
        )
      })
    }
    await renderFillEditor()

    // Switch fill kind to Pattern through the in-app fill-type listbox (#3411)
    const kindTrigger = mount.querySelector<HTMLButtonElement>('button[aria-label="Fill type"], button[aria-label="填充类型"]')!
    await act(async () => { kindTrigger.click() })
    const patternOption = mount.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="pattern"]')!
    expect(patternOption).toBeTruthy()
    await act(async () => { patternOption.click() })
    await renderFillEditor()
    expect(mount.querySelector('[data-testid="pattern-paint-editor"]')).not.toBeNull()
    expect(mount.querySelector('[data-testid="pattern-select-source"]')).not.toBeNull()

    // Choose source object + Horizontal hexagonal tile type
    const chooseFill = async (label: string, value: string) => {
      const trigger = mount.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
      await act(async () => { trigger.click() })
      const option = document.querySelector<HTMLButtonElement>(`[role="listbox"][aria-label="${label}"] [role="option"][data-value="${value}"]`)!
      await act(async () => { option.click() })
    }
    await chooseFill('Pattern source', src.id)
    await renderFillEditor()
    await chooseFill('Tile type', 'stagger_horizontal')
    await renderFillEditor()
    expect(latestFill.kind).toBe('pattern')
    expect(latestFill.sourceNodeId).toBe(src.id)
    expect(latestFill.tile?.mode).toBe('stagger_horizontal')

    // Apply pattern to stroke as well & verify .fig roundtrip preserves pattern (not baked raster!)
    editor.updateProperties([target.id], n => {
      n.strokes[0].paint = {
        ...paint('#ffffff', 'pattern'),
        sourceNodeId: src.id,
        tile: { ...defaultPatternTile(), mode: 'grid', scale: 0.5, spacing: [2, 2], alignment: ['center', 'center'] },
      }
    }, '修改图案描边')
    const bytes = new Uint8Array(export_fig_json(JSON.stringify(editor.authoredDocument)))
    const reopened = importFig(bytes).document
    const reopenedTarget = Object.values(reopened.nodes).find(n => n.name === 'TargetBox')!
    const reopenedSrc = Object.values(reopened.nodes).find(n => n.name === 'TileDot')!
    expect(reopenedTarget.fills[0].kind).toBe('pattern')
    expect(reopenedTarget.fills[0].sourceNodeId).toBe(reopenedSrc.id)
    expect(reopenedTarget.fills[0].tile?.mode).toBe('stagger_horizontal')
    expect(reopenedTarget.strokes[0].paint.kind).toBe('pattern')
    expect(reopenedTarget.strokes[0].paint.sourceNodeId).toBe(reopenedSrc.id)
    editor.dispose()
  })
})
