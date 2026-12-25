import { readFileSync } from 'node:fs'
import { inflateSync } from 'node:zlib'
import { afterEach, describe, expect, test } from 'vitest'
import { exportRasterBatch } from './export'
import { exportFramesToPdfBook } from './export-frames-pdf'
import { setSketchFrameFillIncludedInExport } from './export-metadata'
import { emptySystem } from './design-system'
import type { KernelOptions } from './kernel/client'
import { blank, node, paint } from './model'
import { VectorEngine, transcode_export_png } from './generated/design-kernel/design_kernel'

const fontBytes = new Uint8Array(readFileSync(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)))

class ExportCpuWorker {
  onmessage?: (event: { data: Record<string, unknown> }) => void
  onerror?: (event: { message: string }) => void
  private engine = new VectorEngine()
  terminated = false
  constructor() {
    this.engine.load_font(fontBytes)
  }
  postMessage(request: { id: number; document?: string; options: KernelOptions; png?: boolean }) {
    queueMicrotask(() => {
      if (this.terminated) return
      try {
        if (request.document) this.engine.load_document(request.document)
        const region = request.options.exportRegion
        if (!region) throw new Error('export test worker only serves export regions')
        let bytes = this.engine.render_region_png(JSON.stringify({
          pageId: request.options.pageId,
          ...region,
          rasterProfile: request.options.rasterProfile,
          colorOutput: request.options.colorOutput,
        }))
        if (request.options.exportFormat) bytes = transcode_export_png(bytes, request.options.exportFormat, region.scale)
        const copy = bytes.slice()
        this.onmessage?.({ data: { id: request.id, buffer: copy.buffer, stats: JSON.parse(this.engine.stats()), backend: 'cpu' } })
      } catch (error) {
        this.onmessage?.({ data: { id: request.id, error: String(error) } })
      }
    })
  }
  terminate() {
    if (!this.terminated) {
      this.terminated = true
      this.engine.free()
    }
  }
}

let savedWorkerDescriptor: PropertyDescriptor | undefined
let workerPatched = false

function installExportWorker() {
  if (!workerPatched) {
    savedWorkerDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'Worker')
    workerPatched = true
  }
  Object.defineProperty(globalThis, 'Worker', { value: ExportCpuWorker, configurable: true, writable: true })
}

afterEach(() => {
  if (!workerPatched) return
  if (savedWorkerDescriptor) Object.defineProperty(globalThis, 'Worker', savedWorkerDescriptor)
  else Reflect.deleteProperty(globalThis, 'Worker')
  savedWorkerDescriptor = undefined
  workerPatched = false
})

function decodePngRgba(bytes: Uint8Array): { width: number; height: number; rgba: Uint8Array } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let width = 0
  let height = 0
  const idatParts: Uint8Array[] = []
  let offset = 8
  while (offset + 8 <= bytes.length) {
    const length = view.getUint32(offset)
    const type = String.fromCharCode(
      bytes[offset + 4],
      bytes[offset + 5],
      bytes[offset + 6],
      bytes[offset + 7],
    )
    const dataStart = offset + 8
    const dataEnd = dataStart + length
    if (type === 'IHDR') {
      width = view.getUint32(dataStart)
      height = view.getUint32(dataStart + 4)
    } else if (type === 'IDAT') {
      idatParts.push(bytes.subarray(dataStart, dataEnd))
    }
    offset = dataEnd + 4
  }
  const totalLen = idatParts.reduce((sum, part) => sum + part.length, 0)
  const joined = new Uint8Array(totalLen)
  let pos = 0
  for (const part of idatParts) {
    joined.set(part, pos)
    pos += part.length
  }
  const inflated = inflateSync(joined)
  const stride = width * 4
  const rgba = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    const filter = inflated[y * (stride + 1)]
    const rowIn = y * (stride + 1) + 1
    const rowOut = y * stride
    for (let x = 0; x < stride; x++) {
      const raw = inflated[rowIn + x]
      const left = x >= 4 ? rgba[rowOut + x - 4] : 0
      const up = y > 0 ? rgba[rowOut - stride + x] : 0
      const upLeft = y > 0 && x >= 4 ? rgba[rowOut - stride + x - 4] : 0
      let value = raw
      if (filter === 1) value = (raw + left) & 0xff
      else if (filter === 2) value = (raw + up) & 0xff
      else if (filter === 3) value = (raw + ((left + up) >> 1)) & 0xff
      else if (filter === 4) {
        const p = left + up - upLeft
        const pa = Math.abs(p - left)
        const pb = Math.abs(p - up)
        const pc = Math.abs(p - upLeft)
        const paeth = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft
        value = (raw + paeth) & 0xff
      }
      rgba[rowOut + x] = value
    }
  }
  return { width, height, rgba }
}

describe('#7128 export-frames-pdf rotated bitmap fallback and Sketch omitted artboard background', () => {
  test('rotated frame bitmap fallback projects into local axes instead of rendering a blank origin box', async () => {
    installExportWorker()
    const doc = blank('RotatedPdfFallback')
    doc.schemaVersion = 10
    const angle = (30 * Math.PI) / 180
    const cos = Math.cos(angle)
    const sin = Math.sin(angle)
    const rotated = node('frame', 0, 0, 200, 100)
    rotated.name = 'RotatedCard'
    rotated.transform = [cos, sin, -sin, cos, 500, 400]
    rotated.fills = [paint('#ff0000')]
    rotated.effects = [
      {
        id: 'fx-drop',
        kind: 'shadow',
        visible: true,
        x: 0,
        y: 8,
        radius: 12,
        spread: 0,
        color: '#000000',
        opacity: 0.4,
        amount: 0,
      },
    ]
    const empty = node('frame', 0, 0, 200, 100)
    empty.name = 'EmptyOrigin'
    empty.fills = []
    doc.nodes = { [rotated.id]: rotated, [empty.id]: empty }
    doc.pages[0].children = [rotated.id, empty.id]

    const [rotatedPng] = await exportRasterBatch(
      doc,
      doc.pages[0].id,
      [1],
      { kind: 'selection', nodeIds: [rotated.id], bounds: { x: 0, y: 0, width: 200, height: 100 }, localAxes: true },
      undefined,
      undefined,
      'png',
    )
    const [blankPng] = await exportRasterBatch(
      doc,
      doc.pages[0].id,
      [1],
      { kind: 'selection', nodeIds: [empty.id], boundsMode: 'layer-box' },
      undefined,
      undefined,
      'png',
    )
    const rotatedBytes = new Uint8Array(await rotatedPng.blob.arrayBuffer())
    const blankBytes = new Uint8Array(await blankPng.blob.arrayBuffer())
    expect(rotatedBytes).not.toEqual(blankBytes)

    const decoded = decodePngRgba(rotatedBytes)
    expect(decoded.width).toBe(200)
    expect(decoded.height).toBe(100)
    // Center pixel of the rotated red card must be opaque red, not transparent blank canvas.
    const center = (50 * decoded.width + 100) * 4
    expect(decoded.rgba[center]).toBeGreaterThan(220)
    expect(decoded.rgba[center + 1]).toBeLessThan(30)
    expect(decoded.rgba[center + 2]).toBeLessThan(30)
    expect(decoded.rgba[center + 3]).toBe(255)

    // Full PDF export book must embed the non-blank rotated frame raster.
    const book = await exportFramesToPdfBook(doc, {
      frameIds: [rotated.id],
      pageId: doc.pages[0].id,
      rasterScale: 1,
    })
    const blankBook = await exportFramesToPdfBook(doc, {
      frameIds: [empty.id],
      pageId: doc.pages[0].id,
      renderAsBitmaps: true,
      rasterScale: 1,
    })
    expect(book.rasterFallbackCount).toBe(1)
    expect(book.vectorCount).toBe(0)
    const pdfBytes = new Uint8Array(await book.blob.arrayBuffer())
    const blankPdfBytes = new Uint8Array(await blankBook.blob.arrayBuffer())
    expect(pdfBytes).not.toEqual(blankPdfBytes)
  })

  test('Sketch omitted frame fill (both direct and shared-style) is excluded in bitmap fallback PDF pages', async () => {
    installExportWorker()
    const doc = blank('SketchOmitFillPdf')
    doc.schemaVersion = 10
    const system = (doc.designSystem = emptySystem())
    system.styles.greenBg = { name: 'Green BG', kind: 'paint', value: [paint('#00ff00')] }

    const omitted = node('frame', 0, 0, 120, 80)
    omitted.name = 'OmittedBoard'
    omitted.fills = [paint('#00ff00')]
    const chip = node('rectangle', 20, 20, 30, 30)
    chip.fills = [paint('#0000ff')]
    omitted.children = [chip.id]

    const styledOmitted = node('frame', 200, 0, 120, 80)
    styledOmitted.name = 'StyledOmittedBoard'
    styledOmitted.styleRefs = { fills: 'greenBg' }
    const chipStyled = node('rectangle', 20, 20, 30, 30)
    chipStyled.fills = [paint('#0000ff')]
    styledOmitted.children = [chipStyled.id]

    const transparent = node('frame', 400, 0, 120, 80)
    transparent.name = 'TransparentBoard'
    transparent.fills = []
    const chip2 = node('rectangle', 20, 20, 30, 30)
    chip2.fills = [paint('#0000ff')]
    transparent.children = [chip2.id]

    doc.nodes = {
      [omitted.id]: omitted,
      [chip.id]: chip,
      [styledOmitted.id]: styledOmitted,
      [chipStyled.id]: chipStyled,
      [transparent.id]: transparent,
      [chip2.id]: chip2,
    }
    doc.pages[0].children = [omitted.id, styledOmitted.id, transparent.id]
    setSketchFrameFillIncludedInExport(doc, omitted, false)
    setSketchFrameFillIncludedInExport(doc, styledOmitted, false)

    const [omittedPng] = await exportRasterBatch(
      doc,
      doc.pages[0].id,
      [1],
      { kind: 'selection', nodeIds: [omitted.id], boundsMode: 'layer-box', transparentBackground: true },
      undefined,
      undefined,
      'png',
    )
    const decoded = decodePngRgba(new Uint8Array(await omittedPng.blob.arrayBuffer()))
    // Corner pixel outside the blue chip must be fully transparent (not #00ff00).
    expect(decoded.rgba[3]).toBe(0)
    // Inside the blue chip must be opaque blue.
    const chipPixel = (30 * decoded.width + 30) * 4
    expect(decoded.rgba[chipPixel + 2]).toBeGreaterThan(220)
    expect(decoded.rgba[chipPixel + 3]).toBe(255)

    const omittedBook = await exportFramesToPdfBook(doc, {
      frameIds: [omitted.id],
      pageId: doc.pages[0].id,
      renderAsBitmaps: true,
      rasterScale: 1,
    })
    const styledOmittedBook = await exportFramesToPdfBook(doc, {
      frameIds: [styledOmitted.id],
      pageId: doc.pages[0].id,
      renderAsBitmaps: true,
      rasterScale: 1,
    })
    const transparentBook = await exportFramesToPdfBook(doc, {
      frameIds: [transparent.id],
      pageId: doc.pages[0].id,
      renderAsBitmaps: true,
      rasterScale: 1,
    })
    expect(omittedBook.rasterFallbackCount).toBe(1)
    expect(styledOmittedBook.rasterFallbackCount).toBe(1)
    expect(transparentBook.rasterFallbackCount).toBe(1)
    const expectedPdf = new Uint8Array(await transparentBook.blob.arrayBuffer())
    expect(new Uint8Array(await omittedBook.blob.arrayBuffer())).toEqual(expectedPdf)
    expect(new Uint8Array(await styledOmittedBook.blob.arrayBuffer())).toEqual(expectedPdf)
  })
})
