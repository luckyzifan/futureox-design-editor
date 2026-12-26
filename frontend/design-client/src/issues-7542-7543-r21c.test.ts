import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import { compileSchema, decodeBinarySchema } from 'kiwi-schema'
import { deflateSync, inflateSync, strToU8, zipSync } from 'fflate'
import { figArchive, importFig } from './import-fig'
import { createImportedCopy } from './import-identity'
import { Editor } from './engine'
import { decodeDocumentBinary, encodeDocumentBinary } from './kernel/binfmt'
import { initializePicking, prepareDocumentForEditing } from './kernel/picking'
import { blank, node, paint, validateDocument, type DesignDocument, type DesignNode } from './model'
import {
  VectorEngine,
  export_fig_report_json,
  validate_document_json,
} from './generated/design-kernel/design_kernel'

const nativeFixture = new Uint8Array(readFileSync(new URL(
  '../../../testing/fixtures/design/figma-materials-native-2026-10-08.fig',
  import.meta.url,
)))
const nativeCanvas = figArchive(nativeFixture)['canvas.fig']
const schemaLength = new DataView(
  nativeCanvas.buffer,
  nativeCanvas.byteOffset,
  nativeCanvas.byteLength,
).getUint32(12, true)
const schemaPart = nativeCanvas.slice(16, 16 + schemaLength)
const encoder = compileSchema(decodeBinarySchema(inflateSync(schemaPart)))

const guid = (localID: number, sessionID = 1) => ({ sessionID, localID })
const solid = (r: number, g: number, b: number, a = 1) => ({
  type: 'SOLID',
  visible: true,
  opacity: 1,
  color: { r, g, b, a },
})

function buildFigBytes(
  changes: Record<string, unknown>[],
  blobs: Uint8Array[] = [],
  meta?: Record<string, unknown>,
): Uint8Array {
  const message = encoder.encodeMessage({
    blobs: blobs.map(bytes => ({ bytes })),
    nodeChanges: [
      { guid: guid(1), type: 'DOCUMENT', name: 'R21C Interop Doc', documentColorProfile: 'SRGB' },
      { guid: guid(2), type: 'CANVAS', name: 'Page 1', parentIndex: { guid: guid(1), position: 'a' } },
      ...changes,
    ],
  })
  const parts = [schemaPart, deflateSync(message)]
  const canvas = new Uint8Array(12 + parts.reduce((sum, part) => sum + 4 + part.length, 0))
  const view = new DataView(canvas.buffer)
  canvas.set(new TextEncoder().encode('fig-kiwi'))
  view.setUint32(8, 15, true)
  let offset = 12
  for (const part of parts) {
    view.setUint32(offset, part.length, true)
    canvas.set(part, offset + 4)
    offset += part.length + 4
  }
  if (!meta) return canvas
  return zipSync({
    'canvas.fig': canvas,
    'meta.json': strToU8(JSON.stringify(meta)),
  })
}

function encodeCommandsPolygons(polygons: Array<Array<[number, number]>>): Uint8Array {
  const bytes: number[] = []
  const pushF32 = (n: number) => {
    const b = new Uint8Array(4)
    new DataView(b.buffer).setFloat32(0, n, true)
    bytes.push(...b)
  }
  for (const points of polygons) {
    bytes.push(1)
    pushF32(points[0][0])
    pushF32(points[0][1])
    for (let i = 1; i < points.length; i++) {
      bytes.push(2)
      pushF32(points[i][0])
      pushF32(points[i][1])
    }
    bytes.push(0)
  }
  return Uint8Array.from(bytes)
}

function rectPoly(x0: number, y0: number, x1: number, y1: number): Array<[number, number]> {
  return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
}

/**
 * Build a minimal vectorNetworkBlob with `regions.length` rectangular loops,
 * each encoding `(styleId << 1) | (winding === 'nonzero' ? 1 : 0)`.
 */
function buildNetworkBlob(regions: Array<{ styleId: number; winding: 'nonzero' | 'evenodd' }>): Uint8Array {
  const bytes: number[] = []
  const pushU32 = (u: number) => {
    const b = new Uint8Array(4)
    new DataView(b.buffer).setUint32(0, u >>> 0, true)
    bytes.push(...b)
  }
  const pushF32 = (f: number) => {
    const b = new Uint8Array(4)
    new DataView(b.buffer).setFloat32(0, f, true)
    bytes.push(...b)
  }
  const n = regions.length
  pushU32(n * 4)
  pushU32(n * 4)
  pushU32(n)
  for (let i = 0; i < n; i++) {
    const x0 = i * 40
    for (const [x, y] of rectPoly(x0, 0, x0 + 36, 36)) {
      pushU32(0)
      pushF32(x)
      pushF32(y)
    }
  }
  for (let i = 0; i < n; i++) {
    const base = i * 4
    for (let e = 0; e < 4; e++) {
      pushU32(0)
      pushU32(base + e)
      pushF32(0)
      pushF32(0)
      pushU32(base + ((e + 1) % 4))
      pushF32(0)
      pushF32(0)
    }
  }
  for (let i = 0; i < n; i++) {
    const word = ((regions[i].styleId << 1) | (regions[i].winding === 'nonzero' ? 1 : 0)) >>> 0
    const edgeBase = i * 4
    pushU32(word)
    pushU32(1)
    pushU32(4)
    pushU32(edgeBase)
    pushU32(edgeBase + 1)
    pushU32(edgeBase + 2)
    pushU32(edgeBase + 3)
  }
  return Uint8Array.from(bytes)
}

function renderRgba(doc: DesignDocument, width: number, height: number): Uint8Array {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    return engine.render_rgba(JSON.stringify({
      pageId: doc.pages[0].id,
      width,
      height,
      view: { x: 0, y: 0, zoom: 1 },
      transparent: true,
      grid: false,
      rasterProfile: 'analytic',
    }))
  } finally {
    engine.free()
  }
}

function pixelAt(rgba: Uint8Array, width: number, x: number, y: number): [number, number, number, number] {
  const offset = (y * width + x) * 4
  return [rgba[offset], rgba[offset + 1], rgba[offset + 2], rgba[offset + 3]]
}

function collectBooleanLeafNames(doc: DesignDocument, rootId: string): string[] {
  const out: string[] = []
  const visit = (id: string) => {
    const n = doc.nodes[id]
    if (!n) return
    if (n.booleanOperation && n.children.length) {
      for (const cid of n.children) visit(cid)
      return
    }
    out.push(n.name)
  }
  visit(rootId)
  return out
}

function assertAllBooleanNodesWithinBudget(doc: DesignDocument) {
  for (const n of Object.values(doc.nodes)) {
    if (n.booleanOperation) {
      expect(n.kind).toBe('vector')
      expect(n.children.length).toBeGreaterThanOrEqual(1)
      expect(n.children.length).toBeLessThanOrEqual(64)
    }
  }
}

function nodeUntranslatedReceipt(doc: DesignDocument, nodeId: string): string | undefined {
  const metadata = doc.designSystem?.sketchContainers?.nodeMetadata as
    Record<string, { bindings?: Record<string, string> }> | undefined
  return metadata?.[nodeId]?.bindings?.figUntranslated
}

describe('Issue #7542: mixed-winding FIG vector with differing baked vs network style IDs', () => {
  // Region 0 (NONZERO): concentric same-winding rectangles [0..36] & [10..26] -> center (18,18) is FILLED.
  // Region 1 (ODD): concentric same-winding rectangles [44..80] & [54..70] -> ring (48,18) is FILLED, center (62,18) is HOLE.
  const region0Geom = encodeCommandsPolygons([
    rectPoly(0, 0, 36, 36),
    rectPoly(10, 10, 26, 26),
  ])
  const region1Geom = encodeCommandsPolygons([
    rectPoly(44, 0, 80, 36),
    rectPoly(54, 10, 70, 26),
  ])

  test.each([
    {
      label: 'absent styleOverrideTable (un-overridden network styleID [1,1] vs baked [0,0])',
      styleOverrideTable: undefined,
    },
    {
      label: 'non-fill styleOverrideTable entry (handleMirroring only)',
      styleOverrideTable: [{ styleID: 1, handleMirroring: 'NONE' }],
    },
    {
      label: 'identical-paint styleOverrideTable entry',
      styleOverrideTable: [{ styleID: 1, fillPaints: [solid(1, 0, 0)] }],
    },
  ])('recovers equivalent [0,0] vs [1,1] mixed [NONZERO, ODD] regions cleanly, preserves sibling layers, and matches pixels after reopen: $label', async ({ styleOverrideTable }) => {
    await initializePicking()
    const networkBlob = buildNetworkBlob([
      { styleId: 1, winding: 'nonzero' },
      { styleId: 1, winding: 'evenodd' },
    ])
    const bytes = buildFigBytes([
      {
        guid: guid(3),
        type: 'VECTOR',
        name: 'MixedLogo',
        parentIndex: { guid: guid(2), position: 'a' },
        size: { x: 80, y: 36 },
        fillPaints: [solid(1, 0, 0)],
        fillGeometry: [
          { windingRule: 'NONZERO', commandsBlob: 1 },
          { windingRule: 'ODD', commandsBlob: 2 },
        ],
        vectorData: {
          vectorNetworkBlob: 0,
          normalizedSize: { x: 80, y: 36 },
          ...(styleOverrideTable ? { styleOverrideTable } : {}),
        },
      },
      {
        guid: guid(4),
        type: 'RECTANGLE',
        name: 'SiblingCard',
        parentIndex: { guid: guid(2), position: 'b' },
        transform: { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 40 },
        size: { x: 80, y: 12 },
        fillPaints: [solid(0, 1, 0)],
      },
    ], [networkBlob, region0Geom, region1Geom])

    const imported = importFig(bytes, 'mixed-7542')
    expect(imported.warnings.some(w => w.includes('混合填充'))).toBe(false)
    const prepared = prepareDocumentForEditing(createImportedCopy(imported.document))

    const group = Object.values(prepared.nodes).find(n => n.name === 'MixedLogo')!
    const sibling = Object.values(prepared.nodes).find(n => n.name === 'SiblingCard')!
    expect(group.kind).toBe('group')
    expect(group.children).toHaveLength(2)
    expect(nodeUntranslatedReceipt(prepared, group.id)).toBeUndefined()

    const [firstRegion, secondRegion] = group.children.map(id => prepared.nodes[id])
    expect(firstRegion.name).toBe('Fill region 1')
    expect(firstRegion.vectorGeometry?.fillRule).toBe('nonzero')
    expect(secondRegion.name).toBe('Fill region 2')
    expect(secondRegion.vectorGeometry?.fillRule).toBe('evenodd')
    expect(firstRegion.fills[0]?.color).toBe('#ff0000')
    expect(secondRegion.fills[0]?.color).toBe('#ff0000')
    expect(sibling.fills[0]?.color).toBe('#00ff00')

    // Visual check before reopen: NONZERO center is filled, ODD outer is filled, ODD center is a hole, sibling is green.
    const beforeRgba = renderRgba(prepared, 84, 56)
    expect(pixelAt(beforeRgba, 84, 18, 18)).toEqual([255, 0, 0, 255])
    expect(pixelAt(beforeRgba, 84, 48, 18)).toEqual([255, 0, 0, 255])
    expect(pixelAt(beforeRgba, 84, 62, 18)).toEqual([0, 0, 0, 0])
    expect(pixelAt(beforeRgba, 84, 20, 46)).toEqual([0, 255, 0, 255])

    // Confirm sibling layer is editable and survives .fd save/reopen and .fig export/reopen.
    const editor = new Editor(prepared)
    try {
      editor.change('Rename sibling', draft => { draft.nodes[sibling.id].name = 'SiblingEdited' })
      expect(editor.authoredDocument.nodes[sibling.id].name).toBe('SiblingEdited')
      editor.undo()
      expect(editor.authoredDocument.nodes[sibling.id].name).toBe('SiblingCard')

      const fdReopened = prepareDocumentForEditing(
        decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)),
      )
      expect(renderRgba(fdReopened, 84, 56)).toEqual(beforeRgba)

      const [exportedFig] = export_fig_report_json(
        JSON.stringify(editor.authoredDocument),
        undefined,
        undefined,
      ) as [Uint8Array, string[], string[]]
      const figReopened = prepareDocumentForEditing(createImportedCopy(importFig(exportedFig).document))
      const reopenedGroup = Object.values(figReopened.nodes).find(n => n.name === 'MixedLogo')!
      expect(reopenedGroup.children).toHaveLength(2)
      const [reFirst, reSecond] = reopenedGroup.children.map(id => figReopened.nodes[id])
      expect(reFirst.name).toBe('Fill region 1')
      expect(reFirst.vectorGeometry?.fillRule).toBe('nonzero')
      expect(reSecond.name).toBe('Fill region 2')
      expect(reSecond.vectorGeometry?.fillRule).toBe('evenodd')
      expect(renderRgba(figReopened, 84, 56)).toEqual(beforeRgba)
    } finally {
      editor.dispose()
    }
  })

  test('preserves actual draw order when overlapping NONZERO and ODD regions resolve to distinct colors', async () => {
    await initializePicking()
    // Region 0 (NONZERO, red): [0..40, 0..30], Region 1 (ODD, blue): [20..60, 0..30] overlapping on [20..40].
    const leftGeom = encodeCommandsPolygons([rectPoly(0, 0, 40, 30)])
    const rightGeom = encodeCommandsPolygons([rectPoly(20, 0, 60, 30)])
    const networkBlob = buildNetworkBlob([
      { styleId: 1, winding: 'nonzero' },
      { styleId: 2, winding: 'evenodd' },
    ])
    const bytes = buildFigBytes([
      {
        guid: guid(3),
        type: 'VECTOR',
        name: 'OverlapOrder',
        parentIndex: { guid: guid(2), position: 'a' },
        size: { x: 60, y: 30 },
        fillPaints: [solid(1, 0, 0)],
        fillGeometry: [
          { windingRule: 'NONZERO', commandsBlob: 1, styleID: 0 },
          { windingRule: 'ODD', commandsBlob: 2, styleID: 2 },
        ],
        vectorData: {
          vectorNetworkBlob: 0,
          normalizedSize: { x: 60, y: 30 },
          styleOverrideTable: [
            { styleID: 1, fillPaints: [solid(1, 0, 0)] },
            { styleID: 2, fillPaints: [solid(0, 0, 1)] },
          ],
        },
      },
    ], [networkBlob, leftGeom, rightGeom])

    const imported = importFig(bytes)
    expect(imported.warnings.some(w => w.includes('混合填充'))).toBe(false)
    const prepared = prepareDocumentForEditing(createImportedCopy(imported.document))
    const rgba = renderRgba(prepared, 64, 34)
    expect(pixelAt(rgba, 64, 10, 15)).toEqual([255, 0, 0, 255])
    expect(pixelAt(rgba, 64, 30, 15)).toEqual([0, 0, 255, 255]) // Region 2 painted over Region 1
    expect(pixelAt(rgba, 64, 50, 15)).toEqual([0, 0, 255, 255])
  })

  test('ambiguous baked [0,0] vs network [1,1] with conflicting fillPaints uses explicit degraded display path without blocking the document', async () => {
    await initializePicking()
    const networkBlob = buildNetworkBlob([
      { styleId: 1, winding: 'nonzero' },
      { styleId: 1, winding: 'evenodd' },
    ])
    const bytes = buildFigBytes([
      {
        guid: guid(3),
        type: 'VECTOR',
        name: 'AmbiguousMixed',
        parentIndex: { guid: guid(2), position: 'a' },
        size: { x: 80, y: 36 },
        fillPaints: [solid(1, 0, 0)],
        fillGeometry: [
          { windingRule: 'NONZERO', commandsBlob: 1, styleID: 0 },
          { windingRule: 'ODD', commandsBlob: 2, styleID: 0 },
        ],
        vectorData: {
          vectorNetworkBlob: 0,
          normalizedSize: { x: 80, y: 36 },
          styleOverrideTable: [
            { styleID: 1, fillPaints: [solid(0, 0, 1)] },
          ],
        },
      },
      {
        guid: guid(4),
        type: 'RECTANGLE',
        name: 'OtherLayer',
        parentIndex: { guid: guid(2), position: 'b' },
        transform: { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 40 },
        size: { x: 40, y: 12 },
        fillPaints: [solid(0, 1, 0)],
      },
    ], [networkBlob, region0Geom, region1Geom])

    const imported = importFig(bytes)
    expect(imported.warnings.some(w => w.includes('歧义') && w.includes('降级'))).toBe(true)
    const prepared = prepareDocumentForEditing(createImportedCopy(imported.document))
    const group = Object.values(prepared.nodes).find(n => n.name === 'AmbiguousMixed')!
    const other = Object.values(prepared.nodes).find(n => n.name === 'OtherLayer')!
    expect(group.kind).toBe('group')
    expect(group.children).toHaveLength(2)
    expect(other.fills[0]?.color).toBe('#00ff00')
    expect(nodeUntranslatedReceipt(prepared, group.id)).toContain('歧义')

    const rgba = renderRgba(prepared, 84, 56)
    expect(pixelAt(rgba, 84, 18, 18)).toEqual([255, 0, 0, 255])
    expect(pixelAt(rgba, 84, 48, 18)).toEqual([255, 0, 0, 255])
    expect(pixelAt(rgba, 84, 62, 18)).toEqual([0, 0, 0, 0])

    const [exportedFig] = export_fig_report_json(JSON.stringify(prepared), undefined, undefined) as [Uint8Array]
    const reopened = prepareDocumentForEditing(createImportedCopy(importFig(exportedFig).document))
    expect(renderRgba(reopened, 84, 56)).toEqual(rgba)
  })

  test('genuine conflicts (winding mismatch, explicit non-zero style swap, and region count mismatch) remain strictly rejected', () => {
    const swappedWinding = buildNetworkBlob([
      { styleId: 0, winding: 'evenodd' },
      { styleId: 0, winding: 'nonzero' },
    ])
    expect(() => importFig(buildFigBytes([{
      guid: guid(3),
      type: 'VECTOR',
      name: 'WindingConflict',
      parentIndex: { guid: guid(2), position: 'a' },
      size: { x: 80, y: 36 },
      fillPaints: [solid(1, 0, 0)],
      fillGeometry: [
        { windingRule: 'NONZERO', commandsBlob: 1, styleID: 0 },
        { windingRule: 'ODD', commandsBlob: 2, styleID: 0 },
      ],
      vectorData: { vectorNetworkBlob: 0, normalizedSize: { x: 80, y: 36 } },
    }], [swappedWinding, region0Geom, region1Geom]))).toThrow('FIG 混合填充与源区域不符')

    const swappedStyles = buildNetworkBlob([
      { styleId: 2, winding: 'nonzero' },
      { styleId: 1, winding: 'evenodd' },
    ])
    expect(() => importFig(buildFigBytes([{
      guid: guid(3),
      type: 'VECTOR',
      name: 'StyleConflict',
      parentIndex: { guid: guid(2), position: 'a' },
      size: { x: 80, y: 36 },
      fillPaints: [solid(1, 0, 0)],
      fillGeometry: [
        { windingRule: 'NONZERO', commandsBlob: 1, styleID: 1 },
        { windingRule: 'ODD', commandsBlob: 2, styleID: 2 },
      ],
      vectorData: {
        vectorNetworkBlob: 0,
        normalizedSize: { x: 80, y: 36 },
        styleOverrideTable: [
          { styleID: 1, fillPaints: [solid(1, 0, 0)] },
          { styleID: 2, fillPaints: [solid(0, 0, 1)] },
        ],
      },
    }], [swappedStyles, region0Geom, region1Geom]))).toThrow('FIG 混合填充与源区域不符')

    const oneRegion = buildNetworkBlob([{ styleId: 0, winding: 'nonzero' }])
    expect(() => importFig(buildFigBytes([{
      guid: guid(3),
      type: 'VECTOR',
      name: 'CountConflict',
      parentIndex: { guid: guid(2), position: 'a' },
      size: { x: 80, y: 36 },
      fillPaints: [solid(1, 0, 0)],
      fillGeometry: [
        { windingRule: 'NONZERO', commandsBlob: 1, styleID: 0 },
        { windingRule: 'ODD', commandsBlob: 2, styleID: 0 },
      ],
      vectorData: { vectorNetworkBlob: 0, normalizedSize: { x: 80, y: 36 } },
    }], [oneRegion, region0Geom, region1Geom]))).toThrow('FIG 混合填充未覆盖所有原始区域')
  })
})

describe('Issue #7543: 64, 65, and 77 direct boolean operands through prepare, render, edit, export, and reopen', () => {
  type FigBoolOp = 'UNION' | 'SUBTRACT' | 'INTERSECT' | 'XOR'

  function buildBooleanCase(op: FigBoolOp, count: number, withBakedFillGeometry = false) {
    const width = 200
    const height = 160
    const changes: Record<string, unknown>[] = []
    const blobs: Uint8Array[] = []
    const rootChange: Record<string, unknown> = {
      guid: guid(3),
      type: 'BOOLEAN_OPERATION',
      name: `Bool-${op}-${count}`,
      parentIndex: { guid: guid(2), position: 'a' },
      booleanOperation: op,
      size: { x: width, y: height },
      fillPaints: [solid(0.1, 0.4, 0.85)],
    }
    if (withBakedFillGeometry) {
      blobs.push(encodeCommandsPolygons([rectPoly(0, 0, width, height)]))
      rootChange.fillGeometry = [{ windingRule: 'ODD', commandsBlob: 0, styleID: 0 }]
    }
    changes.push(rootChange)

    for (let i = 0; i < count; i++) {
      let x = 0
      let y = 0
      let w = 10
      let h = 10
      if (op === 'UNION') {
        const col = i % 10
        const row = Math.floor(i / 10)
        x = col * 18 + 2
        y = row * 18 + 2
        w = 12
        h = 12
      } else if (op === 'SUBTRACT') {
        if (i === 0) {
          x = 0
          y = 0
          w = width
          h = height
        } else {
          const cutterIdx = i - 1
          const col = cutterIdx % 10
          const row = Math.floor(cutterIdx / 10)
          x = col * 18 + 6
          y = row * 18 + 6
          w = 10
          h = 10
        }
      } else if (op === 'INTERSECT') {
        // Every operand covers [20..120, 20..100], while the last operand trims x1 to 60.
        x = 20
        y = 20
        w = i === count - 1 ? 40 : 100
        h = 80
      } else {
        // XOR:
        // - Operands 0..63 cover [0..80, 0..40] (64 overlapping layers -> even -> transparent)
        // - Operands 0..64 cover [0..60, 40..80] (if count >= 65: 65 layers -> odd -> filled; if count == 64: 64 -> transparent)
        // - All `count` operands cover [0..40, 80..120] (parity == count % 2)
        // - Only operand `count - 1` covers [100..140, 0..40] (1 layer -> odd -> filled)
        if (i < 64) {
          x = 0
          y = 0
          w = i === 0 ? 180 : 80
          h = 120
          // Actually give every operand clean separate band coverage via stacked rectangles:
          // Keep operand 0..63 on x=[0..80], y=[0..120] (64 covers [0..80, 0..120]),
          // operand 64..count-1 on x=[0..60], y=[40..120] (except last operand also shifted to test editability).
          w = 80
        } else if (i === 64) {
          x = 0
          y = 40
          w = 60
          h = 80
        } else {
          x = 0
          y = 80
          w = 40
          h = 40
        }
      }
      changes.push({
        guid: guid(100 + i),
        type: 'RECTANGLE',
        name: `Op ${i}`,
        parentIndex: { guid: guid(3), position: `p${String(i).padStart(4, '0')}` },
        transform: { m00: 1, m01: 0, m02: x, m10: 0, m11: 1, m12: y },
        size: { x: w, y: h },
        fillPaints: [solid(0.1, 0.4, 0.85)],
      })
    }
    return { bytes: buildFigBytes(changes, blobs), width, height }
  }

  const EXPECTED_FILL = [26, 102, 217, 255]
  const EMPTY_PIXEL = [0, 0, 0, 0]

  test.each([
    { op: 'UNION' as const, count: 64 },
    { op: 'UNION' as const, count: 65 },
    { op: 'UNION' as const, count: 77 },
    { op: 'SUBTRACT' as const, count: 64 },
    { op: 'SUBTRACT' as const, count: 65 },
    { op: 'SUBTRACT' as const, count: 77 },
    { op: 'INTERSECT' as const, count: 64 },
    { op: 'INTERSECT' as const, count: 65 },
    { op: 'INTERSECT' as const, count: 77 },
    { op: 'XOR' as const, count: 64 },
    { op: 'XOR' as const, count: 65 },
    { op: 'XOR' as const, count: 77 },
  ])('$op with $count direct operands preserves operand set/order, renders, edits live, exports via export_fig_report_json, and reopens cleanly', async ({ op, count }) => {
    await initializePicking()
    const { bytes, width, height } = buildBooleanCase(op, count, false)
    const imported = importFig(bytes, `bool-${op}-${count}`)
    expect(imported.warnings.some(w => w.includes('布尔组超过 64'))).toBe(false)

    const prepared = prepareDocumentForEditing(createImportedCopy(imported.document))
    assertAllBooleanNodesWithinBudget(prepared)

    const root = Object.values(prepared.nodes).find(n => n.name === `Bool-${op}-${count}`)!
    expect(root.kind).toBe('vector')
    expect(root.booleanOperation).toBe(op === 'XOR' ? 'exclude' : op.toLowerCase())
    if (count === 64) {
      expect(root.children).toHaveLength(64)
    } else if (op === 'SUBTRACT') {
      expect(root.children).toHaveLength(1 + (count - 64))
      const inner = prepared.nodes[root.children[0]]
      expect(inner.booleanOperation).toBe('subtract')
      expect(inner.children).toHaveLength(64)
    } else {
      expect(root.children).toHaveLength(2)
    }

    const expectedNames = Array.from({ length: count }, (_, i) => `Op ${i}`)
    expect(collectBooleanLeafNames(prepared, root.id)).toEqual(expectedNames)

    const beforeRgba = renderRgba(prepared, width, height)
    if (op === 'UNION') {
      const tileCenter = (idx: number): [number, number] => [
        (idx % 10) * 18 + 8,
        Math.floor(idx / 10) * 18 + 8,
      ]
      for (const idx of [0, 63, count - 1]) {
        const [px, py] = tileCenter(idx)
        expect(pixelAt(beforeRgba, width, px, py)).toEqual(EXPECTED_FILL)
      }
      expect(pixelAt(beforeRgba, width, 195, 155)).toEqual(EMPTY_PIXEL)
    } else if (op === 'SUBTRACT') {
      // Uncut base corner is filled; first, 63rd, and last cutter holes are punched out.
      expect(pixelAt(beforeRgba, width, 2, 2)).toEqual(EXPECTED_FILL)
      const holeCenter = (idx: number): [number, number] => [
        ((idx - 1) % 10) * 18 + 11,
        Math.floor((idx - 1) / 10) * 18 + 11,
      ]
      for (const idx of [1, 63, count - 1]) {
        const [px, py] = holeCenter(idx)
        expect(pixelAt(beforeRgba, width, px, py)).toEqual(EMPTY_PIXEL)
      }
    } else if (op === 'INTERSECT') {
      expect(pixelAt(beforeRgba, width, 40, 50)).toEqual(EXPECTED_FILL)
      expect(pixelAt(beforeRgba, width, 80, 50)).toEqual(EMPTY_PIXEL)
    } else {
      // XOR parity bands:
      // (70, 20): covered by ops 0..63 (64 -> even -> empty)
      // (50, 60): covered by ops 0..63 + op 64 (64 if count==64 -> empty; 65 if count>=65 -> filled)
      // (20, 100): covered by all `count` ops (64 -> empty; 65 -> filled; 77 -> filled)
      expect(pixelAt(beforeRgba, width, 70, 20)).toEqual(EMPTY_PIXEL)
      expect(pixelAt(beforeRgba, width, 50, 60)).toEqual(count >= 65 ? EXPECTED_FILL : EMPTY_PIXEL)
      expect(pixelAt(beforeRgba, width, 20, 100)).toEqual(count % 2 === 1 ? EXPECTED_FILL : EMPTY_PIXEL)
    }

    // Live editability: toggle the last operand hidden and verify live canvas render updates, then undo.
    const editor = new Editor(prepared)
    try {
      const lastOp = Object.values(editor.authoredDocument.nodes).find(n => n.name === `Op ${count - 1}`)!
      editor.change('Hide last operand', draft => { draft.nodes[lastOp.id].visible = false })
      const editedPrepared = prepareDocumentForEditing(editor.authoredDocument)
      const editedRgba = renderRgba(editedPrepared, width, height)
      if (op === 'UNION') {
        const px = ((count - 1) % 10) * 18 + 8
        const py = Math.floor((count - 1) / 10) * 18 + 8
        expect(pixelAt(editedRgba, width, px, py)).toEqual(EMPTY_PIXEL)
      } else if (op === 'SUBTRACT') {
        const px = ((count - 2) % 10) * 18 + 11
        const py = Math.floor((count - 2) / 10) * 18 + 11
        expect(pixelAt(editedRgba, width, px, py)).toEqual(EXPECTED_FILL)
      } else if (op === 'INTERSECT') {
        expect(pixelAt(editedRgba, width, 80, 50)).toEqual(EXPECTED_FILL)
      } else {
        expect(pixelAt(editedRgba, width, 20, 100)).toEqual((count - 1) % 2 === 1 ? EXPECTED_FILL : EMPTY_PIXEL)
      }
      editor.undo()

      // Export via production Rust WASM `export_fig_report_json` & reopen.
      const [exportedFig] = export_fig_report_json(
        JSON.stringify(editor.authoredDocument),
        undefined,
        undefined,
      ) as [Uint8Array, string[], string[]]
      const reopened = prepareDocumentForEditing(createImportedCopy(importFig(exportedFig).document))
      assertAllBooleanNodesWithinBudget(reopened)
      const reopenedRoot = Object.values(reopened.nodes).find(n => n.name === `Bool-${op}-${count}`)!
      expect(reopenedRoot.booleanOperation).toBe(root.booleanOperation)
      expect(collectBooleanLeafNames(reopened, reopenedRoot.id)).toEqual(expectedNames)
      expect(renderRgba(reopened, width, height)).toEqual(beforeRgba)
    } finally {
      editor.dispose()
    }
  })

  test('77-operand boolean WITH baked fillGeometry still stays live-editable and preserves exact operand order across export and reopen', async () => {
    await initializePicking()
    const { bytes, width, height } = buildBooleanCase('SUBTRACT', 77, true)
    const prepared = prepareDocumentForEditing(createImportedCopy(importFig(bytes).document))
    assertAllBooleanNodesWithinBudget(prepared)
    const root = Object.values(prepared.nodes).find(n => n.name === 'Bool-SUBTRACT-77')!
    expect(root.booleanOperation).toBe('subtract')
    expect(collectBooleanLeafNames(prepared, root.id)).toEqual(
      Array.from({ length: 77 }, (_, i) => `Op ${i}`),
    )
    const rgba = renderRgba(prepared, width, height)
    expect(pixelAt(rgba, width, 2, 2)).toEqual(EXPECTED_FILL)
    // Op 76 is cutterIdx 75 -> col = 5, row = 7.
    expect(pixelAt(rgba, width, 5 * 18 + 11, 7 * 18 + 11)).toEqual(EMPTY_PIXEL)
    const [exported] = export_fig_report_json(JSON.stringify(prepared), undefined, undefined) as [Uint8Array]
    const reopened = prepareDocumentForEditing(createImportedCopy(importFig(exported).document))
    const reRoot = Object.values(reopened.nodes).find(n => n.name === 'Bool-SUBTRACT-77')!
    expect(collectBooleanLeafNames(reopened, reRoot.id)).toEqual(
      Array.from({ length: 77 }, (_, i) => `Op ${i}`),
    )
  })

  test('left-associative 65-operand SUBTRACT preserves exact semantics even when operand 0 is hidden', async () => {
    await initializePicking()
    const changes: Record<string, unknown>[] = [{
      guid: guid(3),
      type: 'BOOLEAN_OPERATION',
      name: 'HiddenBaseSub65',
      parentIndex: { guid: guid(2), position: 'a' },
      booleanOperation: 'SUBTRACT',
      size: { x: 100, y: 100 },
      fillPaints: [solid(1, 0, 0)],
    }]
    // Op 0 is hidden; Op 1 is the visible base [0..100]; Op 2..Op 64 are cutters (Op 64 punches [40..60, 40..60]).
    changes.push({
      guid: guid(100), type: 'RECTANGLE', name: 'Op 0', visible: false,
      parentIndex: { guid: guid(3), position: 'p0000' },
      transform: { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 },
      size: { x: 10, y: 10 }, fillPaints: [solid(1, 0, 0)],
    })
    changes.push({
      guid: guid(101), type: 'RECTANGLE', name: 'Op 1', visible: true,
      parentIndex: { guid: guid(3), position: 'p0001' },
      transform: { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 },
      size: { x: 100, y: 100 }, fillPaints: [solid(1, 0, 0)],
    })
    for (let i = 2; i < 65; i++) {
      const isLast = i === 64
      changes.push({
        guid: guid(100 + i), type: 'RECTANGLE', name: `Op ${i}`, visible: true,
        parentIndex: { guid: guid(3), position: `p${String(i).padStart(4, '0')}` },
        transform: { m00: 1, m01: 0, m02: isLast ? 40 : 0, m10: 0, m11: 1, m12: isLast ? 40 : 0 },
        size: { x: isLast ? 20 : 4, y: isLast ? 20 : 4 }, fillPaints: [solid(1, 0, 0)],
      })
    }
    const prepared = prepareDocumentForEditing(createImportedCopy(importFig(buildFigBytes(changes)).document))
    const rgba = renderRgba(prepared, 100, 100)
    expect(pixelAt(rgba, 100, 80, 80)).toEqual([255, 0, 0, 255])
    expect(pixelAt(rgba, 100, 50, 50)).toEqual([0, 0, 0, 0])
  })

  test('host 1–64 boolean work budget remains strictly enforced by kernel validation and export admission', async () => {
    await initializePicking()
    const { bytes } = buildBooleanCase('UNION', 64, false)
    const doc = prepareDocumentForEditing(createImportedCopy(importFig(bytes).document))
    const root = Object.values(doc.nodes).find(n => n.name === 'Bool-UNION-64')!
    const extra: DesignNode = { ...doc.nodes[root.children[0]], id: crypto.randomUUID(), name: 'Op 64' }
    const invalidDoc: DesignDocument = {
      ...doc,
      nodes: {
        ...doc.nodes,
        [extra.id]: extra,
        [root.id]: { ...root, children: [...root.children, extra.id] },
      },
    }
    expect(() => validate_document_json(JSON.stringify(invalidDoc))).toThrow(/1–64 operands/)
    expect(() => export_fig_report_json(JSON.stringify(invalidDoc), undefined, undefined)).toThrow(/1–64 operands/)
  })

  test.each([
    { withBaked: true, label: 'with baked fillGeometry -> baked outline degradation' },
    { withBaked: false, label: 'without fillGeometry -> plain group degradation preserving all 65 operands in order' },
  ])('over-depth 65-operand boolean ($label) never bypasses host depth budget and reports explicit degradation', async ({ withBaked }) => {
    await initializePicking()
    const changes: Record<string, unknown>[] = []
    // Nest 62 frames under page -> frame 62 is at depth 62, boolean at depth 63, its 65 children at depth 64.
    // Adding even 1 boolean helper would push children to depth 65 (> host max 64).
    let parentLocalId = 2
    for (let level = 1; level <= 62; level++) {
      const nextId = 10 + level
      changes.push({
        guid: guid(nextId),
        type: 'FRAME',
        name: `Frame ${level}`,
        parentIndex: { guid: guid(parentLocalId), position: 'a' },
        size: { x: 80, y: 80 },
        fillPaints: [],
      })
      parentLocalId = nextId
    }
    const blobs: Uint8Array[] = []
    const boolChange: Record<string, unknown> = {
      guid: guid(200),
      type: 'BOOLEAN_OPERATION',
      name: 'DeepBool65',
      parentIndex: { guid: guid(parentLocalId), position: 'a' },
      booleanOperation: 'UNION',
      size: { x: 80, y: 80 },
      fillPaints: [solid(1, 0, 0)],
    }
    if (withBaked) {
      blobs.push(encodeCommandsPolygons([rectPoly(0, 0, 80, 80)]))
      boolChange.fillGeometry = [{ windingRule: 'NONZERO', commandsBlob: 0, styleID: 0 }]
    }
    changes.push(boolChange)
    for (let i = 0; i < 65; i++) {
      changes.push({
        guid: guid(300 + i),
        type: 'RECTANGLE',
        name: `Op ${i}`,
        parentIndex: { guid: guid(200), position: `p${String(i).padStart(4, '0')}` },
        size: { x: 10, y: 10 },
        fillPaints: [solid(1, 0, 0)],
      })
    }

    const imported = importFig(buildFigBytes(changes, blobs))
    expect(imported.warnings.some(w => w.includes('超过 64 个操作数'))).toBe(true)
    const prepared = prepareDocumentForEditing(createImportedCopy(imported.document))
    assertAllBooleanNodesWithinBudget(prepared)
    const deep = Object.values(prepared.nodes).find(n => n.name === 'DeepBool65')!
    expect(deep.kind).toBe('group')
    expect(deep.booleanOperation).toBeUndefined()
    const receipt = nodeUntranslatedReceipt(prepared, deep.id)
    expect(receipt).toContain('depth-budget')
    const expectedOrder = Array.from({ length: 65 }, (_, i) => `Op ${i}`)
    if (withBaked) {
      expect(deep.children).toHaveLength(66)
      expect(deep.children.slice(0, 65).map(id => prepared.nodes[id].name)).toEqual(expectedOrder)
      expect(prepared.nodes[deep.children[65]].name).toBe('Baked boolean outline')
    } else {
      expect(deep.children.map(id => prepared.nodes[id].name)).toEqual(expectedOrder)
    }
    const [exported] = export_fig_report_json(JSON.stringify(prepared), undefined, undefined) as [Uint8Array]
    const reopened = validateDocument(importFig(exported).document)
    expect(Object.values(reopened.nodes).find(n => n.name === 'DeepBool65')?.kind).toBe('group')
  })

  test('compoundNonzero with 65 operands reports explicit degradation while staying within host 1–64 budget', async () => {
    await initializePicking()
    // Export a minimal Futureox document to obtain the Futureox Kiwi schema containing `futureoxCompoundNonzero`.
    const seedDoc = blank('Seed')
    seedDoc.schemaVersion = 16
    const seedA = node('rectangle', 0, 0, 20, 20)
    const seedB = node('rectangle', 4, 4, 10, 10)
    const seedCompound = node('vector', 0, 0, 20, 20)
    seedCompound.booleanOperation = 'compoundNonzero'
    seedCompound.fills = [paint('#ff0000')]
    seedCompound.children = [seedA.id, seedB.id]
    seedDoc.nodes[seedA.id] = seedA
    seedDoc.nodes[seedB.id] = seedB
    seedDoc.nodes[seedCompound.id] = seedCompound
    seedDoc.pages[0].children.push(seedCompound.id)
    const [seedFig] = export_fig_report_json(JSON.stringify(seedDoc), undefined, undefined) as [Uint8Array]
    const seedCanvas = figArchive(seedFig)['canvas.fig']
    const seedSchemaLen = new DataView(seedCanvas.buffer, seedCanvas.byteOffset, seedCanvas.byteLength).getUint32(12, true)
    const futureoxSchemaPart = seedCanvas.slice(16, 16 + seedSchemaLen)
    const futureoxEncoder = compileSchema(decodeBinarySchema(inflateSync(futureoxSchemaPart)))

    const changes: Record<string, unknown>[] = [
      { guid: guid(1), type: 'DOCUMENT', name: 'CompoundNZ', documentColorProfile: 'SRGB' },
      { guid: guid(2), type: 'CANVAS', name: 'Page 1', parentIndex: { guid: guid(1), position: 'a' } },
      {
        guid: guid(3),
        type: 'BOOLEAN_OPERATION',
        name: 'CompoundNZ65',
        parentIndex: { guid: guid(2), position: 'a' },
        booleanOperation: 'UNION',
        futureoxCompoundNonzero: true,
        size: { x: 80, y: 80 },
        fillPaints: [solid(1, 0, 0)],
      },
    ]
    for (let i = 0; i < 65; i++) {
      changes.push({
        guid: guid(100 + i),
        type: 'RECTANGLE',
        name: `Op ${i}`,
        parentIndex: { guid: guid(3), position: `p${String(i).padStart(4, '0')}` },
        size: { x: 10, y: 10 },
        fillPaints: [solid(1, 0, 0)],
      })
    }
    const msg = futureoxEncoder.encodeMessage({ blobs: [], nodeChanges: changes })
    const parts = [futureoxSchemaPart, deflateSync(msg)]
    const rawCanvas = new Uint8Array(12 + parts.reduce((sum, p) => sum + 4 + p.length, 0))
    const view = new DataView(rawCanvas.buffer)
    rawCanvas.set(new TextEncoder().encode('fig-kiwi'))
    view.setUint32(8, 15, true)
    let off = 12
    for (const part of parts) {
      view.setUint32(off, part.length, true)
      rawCanvas.set(part, off + 4)
      off += part.length + 4
    }
    const bytes = zipSync({
      'canvas.fig': rawCanvas,
      'meta.json': strToU8(JSON.stringify({ generator: 'futureox-design', file_name: 'CompoundNZ' })),
    })
    const imported = importFig(bytes)
    expect(imported.warnings.some(w => w.includes('非零复合布尔') && w.includes('降级'))).toBe(true)
    const prepared = prepareDocumentForEditing(createImportedCopy(imported.document))
    assertAllBooleanNodesWithinBudget(prepared)
    const root = Object.values(prepared.nodes).find(n => n.name === 'CompoundNZ65')!
    expect(root.booleanOperation).toBe('compoundNonzero')
    expect(nodeUntranslatedReceipt(prepared, root.id)).toContain('compoundNonzero')
    expect(collectBooleanLeafNames(prepared, root.id)).toEqual(
      Array.from({ length: 65 }, (_, i) => `Op ${i}`),
    )
    const [exported, , notes] = export_fig_report_json(JSON.stringify(prepared), undefined, undefined) as [Uint8Array, string[], string[]]
    expect(exported.byteLength).toBeGreaterThan(0)
    expect(notes).toContain('compound-nonzero-exported-as-union-in-fig')
  })
})
