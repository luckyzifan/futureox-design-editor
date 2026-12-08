import { expect, test } from 'vitest'
import { DocAtlasLayout } from './doc-atlas'
import { replicateTileBorderRGBA, TILE_ATLAS_BORDER, TileAtlasPacker } from './tile-atlas'

test('TileAtlasPacker allocates 1px bordered non-overlapping slots and coalesces freed spans', () => {
  const packer = new TileAtlasPacker(256, 256)
  const a = packer.allocate(1, 64, 64)!
  const b = packer.allocate(2, 64, 64)!
  expect(a.x).toBe(0)
  expect(a.y).toBe(0)
  expect(b.x).toBe(64 + TILE_ATLAS_BORDER * 2)
  expect(a.uvBox).toEqual([1 / 256, 1 / 256, 64 / 256, 64 / 256])
  expect(b.uvBox).toEqual([67 / 256, 1 / 256, 64 / 256, 64 / 256])

  expect(packer.free(1)).toBe(true)
  expect(packer.free(2)).toBe(true)
  // Coalesced freed span fits a wider 128x64 tile in the reclaimed space.
  const wide = packer.allocate(3, 128, 64)!
  expect(wide.x).toBe(0)
  expect(wide.y).toBe(0)
  expect(packer.size).toBe(1)
})

test('replicateTileBorderRGBA copies exact interior pixels and replicates perimeter edges and corners', () => {
  // 2x2 RGBA tile with 4 distinct corner colors.
  const src = new Uint8Array([
    10, 20, 30, 255,   40, 50, 60, 255,
    70, 80, 90, 255,   100, 110, 120, 255,
  ])
  const padded = replicateTileBorderRGBA(src, 2, 2)
  expect(padded.byteLength).toBe(4 * 4 * 4)
  const px = (x: number, y: number) => Array.from(padded.subarray((y * 4 + x) * 4, (y * 4 + x) * 4 + 4))
  // Corners replicate nearest corner texel
  expect(px(0, 0)).toEqual([10, 20, 30, 255])
  expect(px(3, 0)).toEqual([40, 50, 60, 255])
  expect(px(0, 3)).toEqual([70, 80, 90, 255])
  expect(px(3, 3)).toEqual([100, 110, 120, 255])
  // Interior stays bit-identical
  expect(px(1, 1)).toEqual([10, 20, 30, 255])
  expect(px(2, 1)).toEqual([40, 50, 60, 255])
  expect(px(1, 2)).toEqual([70, 80, 90, 255])
  expect(px(2, 2)).toEqual([100, 110, 120, 255])
  // Edges replicate adjacent interior pixel
  expect(px(1, 0)).toEqual([10, 20, 30, 255])
  expect(px(2, 3)).toEqual([100, 110, 120, 255])
})

test('DocAtlasLayout maps world tiles and computes exact camera-projected overview rects', () => {
  const layout = new DocAtlasLayout(1024)
  expect(layout.computeOverviewDraw({ x: 0, y: 0, zoom: 1 }, 800, 600)).toBeNull()

  const first = layout.ensureCovers({ x: 0, y: 0, width: 256, height: 256 })
  expect(first.resized).toBe(true)
  const dst = layout.tileAtlasBox({ x: 0, y: 0, width: 256, height: 256 })
  expect(dst).not.toBeNull()
  expect(layout.tileCount).toBe(1)

  // Nearby tile fits inside seeded padded envelope without resizing.
  const second = layout.ensureCovers({ x: 256, y: 0, width: 256, height: 256 })
  expect(second.resized).toBe(false)

  // Overview rect matches `screen = world * zoom + view.xy`.
  const draw = layout.computeOverviewDraw({ x: 100, y: 50, zoom: 0.5 }, 800, 600)!
  expect(draw).not.toBeNull()
  const b = layout.worldBounds!
  expect(draw.box[0]).toBeCloseTo(b.x * 0.5 + 100, 6)
  expect(draw.box[1]).toBeCloseTo(b.y * 0.5 + 50, 6)
  expect(draw.box[2]).toBeCloseTo(b.width * 0.5, 6)
  expect(draw.box[3]).toBeCloseTo(b.height * 0.5, 6)

  // Offscreen camera returns null.
  expect(layout.computeOverviewDraw({ x: -100000, y: -100000, zoom: 1 }, 800, 600)).toBeNull()
  layout.clear()
  expect(layout.computeOverviewDraw({ x: 0, y: 0, zoom: 1 }, 800, 600)).toBeNull()
})
