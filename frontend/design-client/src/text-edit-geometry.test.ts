import { expect, test } from 'vitest'
import { indexTextGeometry, selectionRects } from './text-edit-geometry'

test('wrapped lines honour both affinities, visual clusters, RTL and gaps', () => {
  const lines = [{ start: 0, end: 2, y: 0, width: 20, height: 12 }, { start: 2, end: 5, y: 12, width: 30, height: 12 }]
  const glyph = (cluster: number, end: number, x: number, y: number, rtl = false) =>
    ({cluster, clusterEnd: end, x, y, rtl, advance: 10, size: 12})
  const glyphs = [glyph(0, 2, 0, 0), glyph(0, 2, 10, 0), glyph(4, 5, 0, 12, true), glyph(2, 4, 10, 12, true)]
  const index = indexTextGeometry({lines, glyphs, spans: [], bounds: null, width: 30, height: 24}, false)
  expect(index.line(2, 'upstream')).toBe(lines[0])
  expect(index.line(2)).toBe(lines[1])
  expect(index.lookup(lines[0], 1).covering).toMatchObject({left: 0, right: 20})
  expect(index.lookup(lines[0], 2).previous?.right).toBe(20)
  expect(index.lookup(lines[1], 3).covering).toMatchObject({rtl: true, left: 10, right: 20})
  expect(index.lookup(lines[1], 5).previous?.cluster).toBe(4)
})

test('full selection visits each glyph once and joins only touching same-line boxes', () => {
  const glyphs = Array.from({length: 5000}, (_, i) => ({
    x: (i % 100) * 8, y: Math.floor(i / 100) * 16, advance: 8, size: 14, cluster: i, clusterEnd: i + 1,
  }))
  let calls = 0
  const boxes = selectionRects(glyphs, [0, glyphs.length], i => {
    calls++
    return {flat: {y: glyphs[i].y}, height: 16}
  })
  expect(calls).toBe(5000)
  expect(boxes).toHaveLength(50)
  expect(boxes.every(box => box.width === 800)).toBe(true)
})
