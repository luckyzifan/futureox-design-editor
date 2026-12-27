import { readFileSync } from 'node:fs'
import { afterEach, expect, test } from 'vitest'
import { compileSchema, decodeBinarySchema } from 'kiwi-schema'
import { deflateSync, inflateSync } from 'fflate'
import { figArchive, importFig } from './import-fig'
import { validateDocument } from './model'
import { formatNonfiniteFigCoordinateError } from './import-fig-geometry-error'
import { setRuntimeErrorLocale } from './runtime-error-i18n'

const native = new Uint8Array(
  readFileSync(new URL('../../../testing/fixtures/design/figma-materials-native-2026-10-08.fig', import.meta.url)),
)
const canvas = figArchive(native)['canvas.fig']
const length = new DataView(canvas.buffer, canvas.byteOffset, canvas.byteLength).getUint32(12, true)
const schemaPart = canvas.slice(16, 16 + length)
const schema = decodeBinarySchema(inflateSync(schemaPart))
const encoder = compileSchema(schema)
const guid = (localID: number) => ({ sessionID: 1, localID })

function buildFigBytes(layer: Record<string, unknown>, blobs: Uint8Array[], version = 15): Uint8Array {
  const message = encoder.encodeMessage({
    blobs: blobs.map(bytes => ({ bytes })),
    nodeChanges: [
      { guid: guid(1), type: 'DOCUMENT', name: 'Document', documentColorProfile: 'SRGB' },
      { guid: guid(2), type: 'CANVAS', name: 'Page', parentIndex: { guid: guid(1), position: 'a' } },
      {
        guid: guid(3),
        type: 'VECTOR',
        name: 'PrivateUserLayerName',
        parentIndex: { guid: guid(2), position: 'a' },
        size: { x: 20, y: 20 },
        fillPaints: [{ type: 'SOLID', color: { r: 0.2, g: 0.4, b: 0.8, a: 1 }, visible: true, opacity: 1 }],
        ...layer,
      },
    ],
  })
  const parts = [schemaPart, deflateSync(message)]
  const bytes = new Uint8Array(12 + parts.reduce((n, part) => n + 4 + part.length, 0))
  const view = new DataView(bytes.buffer)
  bytes.set(new TextEncoder().encode('fig-kiwi'))
  view.setUint32(8, version, true)
  let offset = 12
  for (const part of parts) {
    view.setUint32(offset, part.length, true)
    bytes.set(part, offset + 4)
    offset += part.length + 4
  }
  return bytes
}

function validSquareNetworkBlob(): Uint8Array {
  const buf = new ArrayBuffer(12 + 4 * 12 + 4 * 28 + 28)
  const view = new DataView(buf)
  let o = 0
  for (const w of [4, 4, 1]) { view.setUint32(o, w, true); o += 4 }
  for (const [x, y] of [[0, 0], [20, 0], [20, 20], [0, 20]]) {
    view.setUint32(o, 0, true); o += 4
    view.setFloat32(o, x, true); o += 4
    view.setFloat32(o, y, true); o += 4
  }
  for (const [a, b] of [[0, 1], [1, 2], [2, 3], [3, 0]]) {
    view.setUint32(o, 0, true); o += 4
    view.setUint32(o, a, true); o += 4
    o += 8
    view.setUint32(o, b, true); o += 4
    o += 8
  }
  for (const w of [1, 1, 4, 0, 1, 2, 3]) { view.setUint32(o, w, true); o += 4 }
  return new Uint8Array(buf)
}

function nonfiniteCommandsBlob(badValue: number): Uint8Array {
  const buf = new ArrayBuffer(1 + 8 + 1 + 24)
  const view = new DataView(buf)
  let o = 0
  view.setUint8(o++, 1) // Move
  view.setFloat32(o, 0, true); o += 4
  view.setFloat32(o, 0, true); o += 4
  view.setUint8(o++, 4) // Cubic
  view.setFloat32(o, badValue, true); o += 4
  view.setFloat32(o, 5, true); o += 4
  view.setFloat32(o, 10, true); o += 4
  view.setFloat32(o, 5, true); o += 4
  view.setFloat32(o, 20, true); o += 4
  view.setFloat32(o, 0, true)
  return new Uint8Array(buf)
}

afterEach(() => {
  setRuntimeErrorLocale('zh-CN')
})

test('#7937 representable FIG vector falls back to finite vectorNetworkBlob when fillGeometry has NaN', () => {
  const bytes = buildFigBytes(
    {
      vectorData: { vectorNetworkBlob: 0, normalizedSize: { x: 20, y: 20 } },
      fillGeometry: [{ windingRule: 'NONZERO', commandsBlob: 1, styleID: 0 }],
    },
    [validSquareNetworkBlob(), nonfiniteCommandsBlob(Number.NaN)],
    15,
  )
  const result = importFig(bytes)
  validateDocument(result.document)
  const vector = Object.values(result.document.nodes).find(n => n.name === 'PrivateUserLayerName')
  expect(vector?.network?.vertices).toHaveLength(4)
  expect(result.warnings.some(w => w.includes('非有限坐标'))).toBe(true)
})

test('#7937 non-representable FIG vector with NaN fillGeometry fails closed with localized content-free diagnostics', () => {
  const bytes = buildFigBytes(
    {
      fillGeometry: [{ windingRule: 'NONZERO', commandsBlob: 0, styleID: 0 }],
    },
    [nonfiniteCommandsBlob(Number.NaN)],
    86,
  )
  setRuntimeErrorLocale('zh-CN')
  let zhMessage = ''
  try {
    importFig(bytes)
  } catch (error) {
    zhMessage = error instanceof Error ? error.message : String(error)
  }
  expect(zhMessage).toContain('Nonfinite FIG coordinate')
  expect(zhMessage).toContain('对象类型 VECTOR')
  expect(zhMessage).toContain('字段 fillGeometry.commandsBlob')
  expect(zhMessage).toContain('Figma')
  expect(zhMessage).not.toContain('PrivateUserLayerName')

  setRuntimeErrorLocale('en')
  let enMessage = ''
  try {
    importFig(bytes)
  } catch (error) {
    enMessage = error instanceof Error ? error.message : String(error)
  }
  expect(enMessage).toContain('Nonfinite FIG coordinate')
  expect(enMessage).toContain('object type VECTOR')
  expect(enMessage).toContain('field fillGeometry.commandsBlob')
  expect(enMessage).toContain('Figma')
  expect(enMessage).not.toContain('PrivateUserLayerName')
})

test('#7937 diagnostic formatter sanitizes unknown object types and translates detailed kernel slots', () => {
  setRuntimeErrorLocale('zh-CN')
  const zh = formatNonfiniteFigCoordinateError(
    'evil-secret-layer-name',
    'vectorData.vectorNetworkBlob',
    new Error('Nonfinite FIG coordinate (Infinity) in vectorNetworkBlob edge tangent'),
  )
  expect(zh.message).toContain('对象类型 UNKNOWN')
  expect(zh.message).toContain('字段 vectorData.vectorNetworkBlob')
  expect(zh.message).toContain('边切线控制点为 Infinity')
  expect(zh.message).not.toContain('evil-secret-layer-name')

  setRuntimeErrorLocale('en')
  const en = formatNonfiniteFigCoordinateError(
    'VECTOR',
    'fillGeometry.commandsBlob',
    new Error('Nonfinite FIG coordinate (NaN) in commandsBlob cubic command'),
  )
  expect(en.message).toContain('object type VECTOR')
  expect(en.message).toContain('field fillGeometry.commandsBlob')
  expect(en.message).toContain('NaN in cubic command')
})
