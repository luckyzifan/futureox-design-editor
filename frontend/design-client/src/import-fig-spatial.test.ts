import { readFileSync } from 'node:fs'
import { beforeAll, expect, test } from 'vitest'
import { compileSchema, decodeBinarySchema } from 'kiwi-schema'
import { deflateSync, inflateSync } from 'fflate'
import { decodeDocumentBinary, encodeDocumentBinary } from './kernel/binfmt'
import { figArchive, importFig } from './import-fig'
import { Editor } from './engine'
import { validateDocument, type DesignNode } from './model'

const nativeFile = new Uint8Array(readFileSync(new URL(
  '../../../testing/fixtures/design/figma-materials-native-2026-10-08.fig', import.meta.url,
)))
let schemaPart: Uint8Array
let encoder: ReturnType<typeof compileSchema>
const guid = (localID: number) => ({ sessionID: 1, localID })
const radians = (degrees: number) => Math.fround(degrees * Math.PI / 180)

beforeAll(() => {
  const canvas = figArchive(nativeFile)['canvas.fig']
  const length = new DataView(canvas.buffer, canvas.byteOffset, canvas.byteLength).getUint32(12, true)
  schemaPart = canvas.slice(16, 16 + length)
  encoder = compileSchema(decodeBinarySchema(inflateSync(schemaPart)))
})

function archive(changes: Record<string, unknown>[]) {
  const data = encoder.encodeMessage({ nodeChanges: changes })
  const message = deflateSync(data)
  const bytes = new Uint8Array(12 + 4 + schemaPart.length + 4 + message.length)
  const view = new DataView(bytes.buffer)
  bytes.set(new TextEncoder().encode('fig-kiwi'))
  view.setUint32(8, 15, true)
  let at = 12
  for (const part of [schemaPart, message]) {
    view.setUint32(at, part.length, true)
    bytes.set(part, at + 4)
    at += 4 + part.length
  }
  return bytes
}

function orbitBytes(pose: Record<string, unknown> = {}, scene: Record<string, unknown> = {}) {
  return archive([
    { guid: guid(1), type: 'CANVAS', name: 'Page' },
    {
      guid: guid(2), type: 'FRAME', name: 'scene3d',
      parentIndex: { guid: guid(1), position: 'a' },
      size: { x: 360, y: 250 }, frameMaskDisabled: true,
      scene3d: { perspective: 720, preserve3d: false, visible: true, ...scene },
    },
    {
      guid: guid(3), type: 'RECTANGLE', name: 'transform3d',
      parentIndex: { guid: guid(2), position: 'a' },
      size: { x: 168, y: 106 },
      transform: { m00: 1, m01: 0, m02: 96, m10: 0, m11: 1, m12: 72 },
      transform3d: {
        type: 'FIXED_ORDER', backfaceHidden: false, visible: true,
        value: { fixedOrderTransform3d: {
          translateZ: 42, rotateX: radians(14), rotateY: radians(29), rotateZ: radians(8),
        } },
        ...pose,
      },
    },
  ])
}

function named(nodes: Record<string, DesignNode>, name: string) {
  const node = Object.values(nodes).find(item => item.name === name)
  if (!node) throw new Error(`missing ${name}`)
  return node
}

test('a native FIG perspective and fixed-order pose stay editable through an FD save', () => {
  const imported = importFig(orbitBytes())
  expect(imported.warnings).toEqual([])
  const frame = named(imported.document.nodes, 'scene3d')
  const shape = named(imported.document.nodes, 'transform3d')
  expect(imported.document.schemaVersion).toBeGreaterThanOrEqual(24)
  expect(frame.spatial?.perspective).toEqual({ distance: 720, visible: true })
  expect(frame.spatial?.preserve3d).toBeUndefined()
  expect(shape.spatial?.pose).toMatchObject({
    rotateX: 14, rotateY: 29, rotateZ: 8, depth: 42,
    origin: [0.5, 0.5], backfaceVisible: true, visible: true,
  })
  expect(() => validateDocument(imported.document)).not.toThrow()
  const editor = new Editor(imported.document)
  try {
    editor.change('修改导入的 3D 深度', document => {
      const pose = document.nodes[shape.id].spatial?.pose
      if (pose) pose.depth = 48
    })
    const reopened = validateDocument(decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)))
    expect(reopened.nodes[frame.id].spatial?.perspective).toEqual({ distance: 720, visible: true })
    expect(reopened.nodes[shape.id].spatial?.pose?.depth).toBe(48)
    expect(reopened.nodes[shape.id].spatial?.pose?.rotateY).toBe(29)
    editor.undo()
    expect(editor.authoredDocument.nodes[shape.id].spatial?.pose?.depth).toBe(42)
  } finally {
    editor.dispose()
  }
})

test('hidden pose, back face and shared space round-trip as authored fields', () => {
  const imported = importFig(orbitBytes(
    { backfaceHidden: true, visible: false },
    { preserve3d: true, visible: false },
  ))
  expect(imported.warnings).toEqual([])
  const frame = named(imported.document.nodes, 'scene3d')
  const shape = named(imported.document.nodes, 'transform3d')
  expect(imported.document.schemaVersion).toBeGreaterThanOrEqual(25)
  expect(frame.spatial?.preserve3d).toBe(true)
  expect(frame.spatial?.perspective).toEqual({ distance: 720, visible: false })
  expect(shape.spatial?.pose).toMatchObject({ backfaceVisible: false, visible: false, depth: 42 })
  expect(() => validateDocument(imported.document)).not.toThrow()
})

test('a freeform matrix names the native field instead of flattening silently', () => {
  const imported = importFig(archive([
    { guid: guid(1), type: 'CANVAS', name: 'Page' },
    {
      guid: guid(2), type: 'RECTANGLE', name: 'free',
      parentIndex: { guid: guid(1), position: 'a' },
      size: { x: 40, y: 20 },
      transform3d: {
        type: 'FREEFORM',
        value: { transformFunctions: [{ type: 'MATRIX_3D', value: {} }] },
      },
    },
  ]))
  const shape = named(imported.document.nodes, 'free')
  expect(shape.spatial).toBeUndefined()
  expect(imported.warnings.some(warning => warning.includes('transform3d.matrix3d'))).toBe(true)
  expect(imported.warnings.some(warning => warning.includes('transform3d.type=FREEFORM'))).toBe(true)
  const note = (imported.document.designSystem?.sketchContainers?.nodeMetadata as
    Record<string, { bindings?: { figUntranslated?: string } }> | undefined)?.[shape.id]?.bindings?.figUntranslated
  expect(note).toContain('transform3d.matrix3d')
})
