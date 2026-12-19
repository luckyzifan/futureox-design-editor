// @vitest-environment jsdom
import { parseDocumentJson } from './document-compact-json'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { gunzipSync, gzipSync } from 'fflate'
import { describe, expect, test } from 'vitest'
import {
  export_fig_json,
  export_sketch_json,
  forma_decode_json,
  forma_encode_json,
  import_pdf_report_json,
  import_sketch_json,
  transcode_export_png,
  VectorEngine,
} from './generated/design-kernel/design_kernel'
import { figArchive } from './import-fig-archive'
import { importSvg } from './import-svg'
import { blank, node, paint, uid, validateDocument, type DesignDocument } from './model'

const FIXTURE_ROOT = path.resolve(__dirname, '../../../testing/fixtures')
const readFixture = (rel: string) => new Uint8Array(readFileSync(path.join(FIXTURE_ROOT, rel)))

function buildRichDocument() {
  const doc = blank('all-formats-probe')
  const frame = node('frame', 0, 0, 240, 160)
  frame.name = 'Artboard 1'
  frame.fills = [paint('#ffffff')]
  const rect = node('rectangle', 20, 20, 100, 60)
  rect.name = 'Hero Rect'
  rect.fills = [paint('#1a73e8')]
  const circle = node('ellipse', 140, 40, 64, 64)
  circle.name = 'Accent Dot'
  circle.fills = [paint('#ea4335')]
  frame.children = [rect.id, circle.id]
  doc.nodes = { [frame.id]: frame, [rect.id]: rect, [circle.id]: circle }
  doc.pages[0].children = [frame.id]
  return doc
}

describe('comprehensive file format coverage (#2319)', () => {
  test('.fd native binary encode/decode round-trip and corrupt-bytes rejection', () => {
    const doc = buildRichDocument()
    const encoded = forma_encode_json(JSON.stringify(doc))
    expect(encoded.byteLength).toBeGreaterThan(32)
    const decoded = validateDocument(parseDocumentJson(forma_decode_json(encoded)))
    expect(decoded.name).toBe(doc.name)
    expect(Object.keys(decoded.nodes)).toHaveLength(3)
    expect(decoded.pages[0].children).toEqual(doc.pages[0].children)

    // Corrupt .fd fails closed
    expect(() => forma_decode_json(new Uint8Array([0, 1, 2, 3, 4, 5]))).toThrow()
  })

  test('.sketch export/import round-trip, real fixture import, and corrupt archive rejection', () => {
    const doc = buildRichDocument()
    const sketchBytes = export_sketch_json(JSON.stringify(doc))
    // ZIP signature PK\x03\x04
    expect(sketchBytes[0]).toBe(0x50)
    expect(sketchBytes[1]).toBe(0x4b)

    const reimported = validateDocument(parseDocumentJson(import_sketch_json(sketchBytes)).document)
    expect(Object.keys(reimported.nodes).length).toBeGreaterThanOrEqual(2)

    // Real Sketch fixture imports cleanly
    const realSketch = readFixture('regression/sketch-explicit-clipped-group.sketch')
    const parsedReal = validateDocument(parseDocumentJson(import_sketch_json(realSketch)).document)
    expect(parsedReal.pages.length).toBeGreaterThanOrEqual(1)
    expect(Object.keys(parsedReal.nodes).length).toBeGreaterThan(0)

    // Corrupt .sketch fails closed
    expect(() => import_sketch_json(new Uint8Array([0x50, 0x4b, 0x00, 0xff]))).toThrow()
  })

  test('.fig export/archive decode, real fixture archive validation, and corrupt archive rejection', () => {
    const doc = buildRichDocument()
    const figBytes = export_fig_json(JSON.stringify(doc), doc.pages[0].id, null)
    expect(figBytes.byteLength).toBeGreaterThan(32)
    const archive = figArchive(figBytes)
    expect(Object.keys(archive).length).toBeGreaterThan(0)

    // Real .fig fixture decodes archive entries cleanly
    const realFig = readFixture('design/fig-interop-v106.fig')
    const realArchive = figArchive(realFig)
    expect(Object.keys(realArchive).length).toBeGreaterThan(0)

    // Corrupt .fig fails closed
    expect(() => figArchive(new Uint8Array([0x00, 0xde, 0xad, 0xbe, 0xef]))).toThrow()
  })

  test('.svg and .svgz (gzipped SVG) import and malformed SVG rejection', () => {
    const svgSource = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect x="10" y="10" width="50" height="30" fill="#0d99ff"/><circle cx="90" cy="40" r="20" fill="#ff5500"/></svg>'
    const imported = importSvg(svgSource, 'sample.svg')
    expect(Object.keys(imported.document.nodes).length).toBeGreaterThanOrEqual(2)

    // .svgz gzip round-trip
    const svgz = gzipSync(new TextEncoder().encode(svgSource))
    expect(svgz[0]).toBe(0x1f)
    expect(svgz[1]).toBe(0x8b)
    const unzippedSvg = new TextDecoder().decode(gunzipSync(svgz))
    const importedSvgz = importSvg(unzippedSvg, 'sample.svgz')
    expect(Object.keys(importedSvgz.document.nodes).length).toBe(Object.keys(imported.document.nodes).length)

    // Malformed XML fails closed
    expect(() => importSvg('<svg><rect></svg>', 'broken.svg')).toThrow()
  })

  test('.pdf vector export -> import round-trip and corrupt PDF rejection', () => {
    const doc = buildRichDocument()
    const engine = new VectorEngine()
    try {
      engine.load_document(JSON.stringify(doc))
      const pdfBytes = engine.export_pdf_vector(JSON.stringify({
        pageId: doc.pages[0].id,
        width: 240,
        height: 160,
        view: { x: 0, y: 0, zoom: 1 },
      }))
      expect(new TextDecoder().decode(pdfBytes.subarray(0, 5))).toBe('%PDF-')
      const { document: pdfDoc } = parseDocumentJson(import_pdf_report_json(pdfBytes)) as { document: DesignDocument }
      pdfDoc.id = uid()
      const ids = new Map<string, string>(Object.keys(pdfDoc.nodes).map(id => [id, uid()]))
      pdfDoc.nodes = Object.fromEntries(Object.entries(pdfDoc.nodes).map(([id, value]) => {
        const next = { ...value, id: ids.get(id)!, children: value.children.map(child => ids.get(child)!) }
        return [next.id, next]
      }))
      pdfDoc.pages = pdfDoc.pages.map(page => ({ ...page, id: uid(), children: page.children.map(child => ids.get(child)!) }))
      const importedPdf = validateDocument(pdfDoc)
      expect(importedPdf.pages.length).toBeGreaterThanOrEqual(1)
      expect(Object.keys(importedPdf.nodes).length).toBeGreaterThan(0)
    } finally {
      engine.free()
    }

    // Corrupt PDF fails closed
    expect(() => import_pdf_report_json(new TextEncoder().encode('not-a-pdf'))).toThrow()
  })

  test('raster formats (PNG, JPEG w/ EXIF, WebP, TIFF, GIF) decode metadata & transcode cleanly, rejecting corrupt data', () => {
    const fixtures: Array<[string, string, number, number]> = [
      ['design/io/display-p3-mid-icc.png', 'image/png', 4, 4],
      ['design/io/orientation-6.jpg', 'image/jpeg', 4, 8],
      ['design/io/lossless.webp', 'image/webp', 3, 2],
      ['design/io/red-64x48.tiff', 'image/tiff', 64, 48],
      ['design/io/two-frame-64x48.gif', 'image/gif', 64, 48],
    ]
    const engine = new VectorEngine()
    try {
      for (const [rel, mime, expectedW, expectedH] of fixtures) {
        const bytes = readFixture(rel)
        const b64 = Buffer.from(bytes).toString('base64')
        const [width, height] = JSON.parse(engine.image_info(`data:${mime};base64,${b64}`)) as [number, number]
        expect(width).toBe(expectedW)
        expect(height).toBe(expectedH)
      }

      // Export transcoding PNG -> JPEG / WebP / TIFF / HEIC produces valid format headers
      const pngBytes = readFixture('design/io/display-p3-mid-icc.png')
      const jpgOut = transcode_export_png(pngBytes, 'jpeg', 1)
      expect(jpgOut[0]).toBe(0xff)
      expect(jpgOut[1]).toBe(0xd8)

      const webpOut = transcode_export_png(pngBytes, 'webp', 1)
      expect(new TextDecoder().decode(webpOut.subarray(0, 4))).toBe('RIFF')
      expect(new TextDecoder().decode(webpOut.subarray(8, 12))).toBe('WEBP')

      const tiffOut = transcode_export_png(pngBytes, 'tiff', 1)
      const tiffHeader = new TextDecoder().decode(tiffOut.subarray(0, 2))
      expect(['II', 'MM']).toContain(tiffHeader)

      const heicOut = transcode_export_png(pngBytes, 'heic', 1)
      expect(heicOut.byteLength).toBeGreaterThan(16)
      expect(new TextDecoder().decode(heicOut.subarray(4, 8))).toBe('ftyp')

      // Unsupported encoder and corrupt image fail closed
      expect(() => transcode_export_png(pngBytes, 'eps', 1)).toThrow()
      expect(() => engine.image_info('data:image/png;base64,AAAA')).toThrow()
    } finally {
      engine.free()
    }
  })
})
