import { expect, test } from 'vitest'
import { blank, node, validateDocument, type DesignNode } from './model'
import { clampConnectorPoint } from './geometry'
import { remapCopiedConnector } from './clipboard-core'
import { copyProperties, pasteSelectiveProperties, PROPERTY_PREFIX, readProperties } from './property-clipboard'

function packetWithSelective(selective: unknown) {
  const source = blank('selective source')
  const original = node('frame', 0, 0, 100, 100)
  source.nodes[original.id] = original
  source.pages[0].children = [original.id]
  const parsed = JSON.parse(copyProperties(source, original.id).slice(PROPERTY_PREFIX.length))
  parsed.selective = selective
  return PROPERTY_PREFIX + JSON.stringify(parsed)
}

function targetDoc() {
  const doc = blank('selective target')
  const target = node('frame', 20, 30, 120, 80)
  doc.nodes[target.id] = target
  doc.pages[0].children = [target.id]
  return { doc, target }
}

test('#6212 sanitizeSelectiveMeta rejects malformed interaction lists before selective paste', () => {
  const raw = packetWithSelective({ interactions: [null] })
  const packet = readProperties(raw)
  expect(packet.selective?.interactions).toBeUndefined()
  const { doc, target } = targetDoc()
  const before = structuredClone(doc)
  expect(() => pasteSelectiveProperties(doc, [target.id], packet, 'interactions')).toThrow(/原型交互/)
  expect(doc).toEqual(before)
  expect(() => validateDocument(doc)).not.toThrow()

  const manual = readProperties(packetWithSelective({ position: { x: 1, y: 2 } }))
  manual.selective = { interactions: [null] as any }
  expect(() => pasteSelectiveProperties(doc, [target.id], manual, 'interactions')).toThrow(/原型交互无效/)
  expect(doc).toEqual(before)
})

test('#6212 sanitizeSelectiveMeta rejects invalid layout/sizing/constraints metadata', () => {
  const invalid = [
    { layout: { layout: { mode: 'BOGUS', padding: 'nope' } } },
    { layout: { sizing: { width: 'fixed', height: 'fixed', minWidth: 1e308 } } },
    { layout: { constraints: { horizontal: 'bogus', vertical: 'start' } } },
  ]
  for (const selective of invalid) {
    const packet = readProperties(packetWithSelective(selective))
    expect(packet.selective?.layout).toBeUndefined()
    const { doc, target } = targetDoc()
    const before = structuredClone(doc)
    expect(() => pasteSelectiveProperties(doc, [target.id], packet, 'layout')).toThrow(/布局配置/)
    expect(doc).toEqual(before)
    expect(() => validateDocument(doc)).not.toThrow()
  }

  const packet = readProperties(packetWithSelective({ position: { x: 1, y: 2 } }))
  packet.selective = { layout: { layout: { mode: 'BOGUS', padding: 'nope' } as any } }
  const { doc, target } = targetDoc()
  const before = structuredClone(doc)
  expect(() => pasteSelectiveProperties(doc, [target.id], packet, 'layout')).toThrow(/布局配置无效/)
  expect(doc).toEqual(before)
})

test('#6212 sanitizeSelectiveMeta bounds selective size and position to the admitted range', () => {
  const huge = readProperties(packetWithSelective({ size: { width: 1e308, height: 1e308 }, position: { x: 1e7 + 1, y: 0 } }))
  expect(huge.selective).toBeUndefined()
  const { doc, target } = targetDoc()
  const before = structuredClone(doc)
  expect(() => pasteSelectiveProperties(doc, [target.id], huge, 'size')).toThrow(/尺寸信息/)
  expect(() => pasteSelectiveProperties(doc, [target.id], huge, 'position')).toThrow(/位置信息/)
  expect(doc).toEqual(before)

  const manual = readProperties(packetWithSelective({ position: { x: 1, y: 2 } }))
  manual.selective = { size: { width: 1e308, height: 10 } }
  expect(() => pasteSelectiveProperties(doc, [target.id], manual, 'size')).toThrow(/尺寸信息无效/)
  expect(doc).toEqual(before)

  const boundary = readProperties(packetWithSelective({ size: { width: 1e7, height: 1e7 }, position: { x: -1e7, y: 1e7 } }))
  expect(boundary.selective?.size).toEqual({ width: 1e7, height: 1e7 })
  expect(boundary.selective?.position).toEqual({ x: -1e7, y: 1e7 })
  pasteSelectiveProperties(doc, [target.id], boundary, 'size')
  expect(doc.nodes[target.id]).toMatchObject({ width: 1e7, height: 1e7 })
  expect(() => validateDocument(doc)).not.toThrow()
})

test('#6212 connector endpoint writeback clamps extreme finite coordinates and ignores non-finite ones', () => {
  expect(clampConnectorPoint({ x: 1e7 + 100, y: -1e7 - 100 })).toEqual({ x: 1e7, y: -1e7 })
  expect(clampConnectorPoint({ x: -25, y: 40 })).toEqual({ x: -25, y: 40 })
  expect(clampConnectorPoint({ x: Number.POSITIVE_INFINITY, y: 0 })).toBeNull()
  expect(clampConnectorPoint({ x: 0, y: Number.NaN })).toBeNull()

  const source = blank('connector remap')
  const target = node('rectangle', 1e7, 0, 100, 100)
  source.nodes[target.id] = target
  source.pages[0].children = [target.id]
  const copied = node('vector', 0, 0, 20, 10)
  copied.connector = {
    from: { point: { x: 1e7, y: 10 } },
    to: { point: { x: 0, y: 0 }, nodeId: target.id, anchor: { x: 1, y: 0.5 } },
    style: 'straight',
  }
  remapCopiedConnector(copied, source, new Set(), undefined, { x: 500, y: 0 })
  expect(copied.connector!.from.point).toEqual({ x: 1e7, y: 10 })
  expect(copied.connector!.to.point).toEqual({ x: 1e7, y: 50 })
})
