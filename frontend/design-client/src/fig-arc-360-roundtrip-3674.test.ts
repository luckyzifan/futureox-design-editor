import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { compileSchema, decodeBinarySchema } from 'kiwi-schema'
import { deflateSync, inflateSync } from 'fflate'
import { figArchive, importFig } from './import-fig'
import { figArcData } from './import-fig-properties'
import { blank, node, paint, validateDocument, type DesignDocument } from './model'
import { export_fig_json, VectorEngine } from './generated/design-kernel/design_kernel'

const TAU = Math.PI * 2
const native = new Uint8Array(readFileSync(new URL(
  '../../../testing/fixtures/design/figma-materials-native-2026-10-08.fig', import.meta.url,
)))
const canvas = figArchive(native)['canvas.fig']
const schemaLength = new DataView(canvas.buffer, canvas.byteOffset, canvas.byteLength).getUint32(12, true)
const schemaPart = canvas.slice(16, 16 + schemaLength)
const encoder = compileSchema(decodeBinarySchema(inflateSync(schemaPart)))
const guid = (localID: number) => ({ sessionID: 1, localID })

function rawEllipse(arcData: Record<string, unknown>): Uint8Array {
  const message = encoder.encodeMessage({ nodeChanges: [
    { guid: guid(1), type: 'DOCUMENT', name: 'Document', documentColorProfile: 'SRGB' },
    { guid: guid(2), type: 'CANVAS', name: 'Page', parentIndex: { guid: guid(1), position: 'a' } },
    {
      guid: guid(3), type: 'ELLIPSE', name: 'Arc', parentIndex: { guid: guid(2), position: 'a' },
      size: { x: 64, y: 64 },
      fillPaints: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 } }],
      arcData,
    },
  ] })
  const parts = [schemaPart, deflateSync(message)]
  const bytes = new Uint8Array(12 + parts.reduce((sum, part) => sum + 4 + part.length, 0))
  const view = new DataView(bytes.buffer)
  bytes.set(new TextEncoder().encode('fig-kiwi'))
  view.setUint32(8, 15, true)
  let offset = 12
  for (const part of parts) {
    view.setUint32(offset, part.length, true)
    bytes.set(part, offset + 4)
    offset += part.length + 4
  }
  return bytes
}

function renderRgba(document: DesignDocument): Uint8Array {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(document))
    return engine.render_rgba(JSON.stringify({
      pageId: document.pages[0].id, width: 96, height: 96,
      view: { x: 0, y: 0, zoom: 1 }, transparent: true,
    }))
  } finally {
    engine.free()
  }
}

test('#3674 full-circle FIG arc with nonzero start reopens valid and renders in WASM', () => {
  for (const [start, sweep] of [
    [0.31, TAU],
    [0.31, -TAU],
    [-0.31, TAU],
    [4 * Math.PI + 0.31, TAU],
  ] as const) {
    for (const innerRadius of [0, 0.5, 0.85]) {
      const doc = blank('Arc roundtrip')
      doc.schemaVersion = 7
      const ellipse = node('ellipse', 0, 0, 64, 64)
      ellipse.fills = [paint('#ff0000')]
      ellipse.arc = { startAngle: start, sweepAngle: sweep, innerRadius }
      doc.nodes = { [ellipse.id]: ellipse }
      doc.pages[0].children = [ellipse.id]
      validateDocument(doc)
      const bytes = new Uint8Array(export_fig_json(JSON.stringify(doc)))
      const reopened = importFig(bytes).document
      validateDocument(reopened)
      const reopenedArc = Object.values(reopened.nodes).find(n => n.kind === 'ellipse')!.arc!
      expect(reopenedArc.startAngle).toBe(Math.fround(start))
      expect(reopenedArc.sweepAngle).toBe(sweep)
      const pixels = renderRgba(reopened)
      const alpha = (x: number, y: number) => pixels[(y * 96 + x) * 4 + 3]
      expect(alpha(32, 32)).toBe(innerRadius === 0 ? 255 : 0)
      expect(alpha(60, 32)).toBe(255)
    }
  }
})

test('#3674 FIG arc sweeps adjacent to a full turn stay partial and invalid turns fail closed', () => {
  for (const sweep of [TAU / 2, -TAU / 2, TAU - 0.001, -(TAU - 0.001)]) {
    const start = 0.31
    const arc = figArcData({
      startingAngle: Math.fround(start),
      endingAngle: Math.fround(start + sweep),
      innerRadius: 0.5,
    })
    expect(arc).toBeDefined()
    expect(arc!.sweepAngle).toBeCloseTo(sweep, 5)
    expect(Math.abs(arc!.sweepAngle)).toBeLessThan(TAU)
  }
  for (const sweep of [TAU + 0.001, 2 * TAU, -2 * TAU]) {
    const bytes = rawEllipse({ startingAngle: 0.31, endingAngle: 0.31 + sweep, innerRadius: 0.5 })
    const imported = importFig(bytes).document
    const arc = Object.values(imported.nodes).find(n => n.kind === 'ellipse')!.arc!
    expect(Math.abs(arc.sweepAngle)).toBeGreaterThan(TAU)
    expect(() => validateDocument(imported)).toThrow('椭圆圆弧参数无效')
    const engine = new VectorEngine()
    try {
      expect(() => engine.load_document(JSON.stringify(imported)))
        .toThrow(/Invalid ellipse arc parameters/)
    } finally {
      engine.free()
    }
  }
})
