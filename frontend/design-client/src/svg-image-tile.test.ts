import { expect, test } from 'vitest'
import { apply, inverse, rotate } from './geometry'
import { blank, node, type Matrix, type Paint, type PatternTile } from './model'
import { VectorEngine } from './generated/design-kernel/design_kernel'
import { svgImageTile, svgTileExpressible } from './svg-image-tile'

function imagePaint(tile: Partial<PatternTile>, transform?: Matrix): Paint {
  return {
    id: 'paint', kind: 'image', color: '#000000', opacity: 1, visible: true, angle: 0,
    stops: [], image: 'data:image/png;base64,AA==', fit: 'cover', blend: 'normal',
    tile: {
      mode: 'grid', size: [0, 0], offset: [0, 0], alignment: ['start', 'start'],
      scale: 1, rotation: 0, spacing: [0, 0], ...tile,
    },
    ...(transform ? { transform } : {}),
  }
}

/** Mirror of design-geometry/src/pattern_fill.rs (`tile_sample_in_fill`),
 * returned as the texture UV in [0,1]^2 or null inside the spacing gap. */
function kernelUv(tile: PatternTile, point: { x: number; y: number }, fill: [number, number]): { x: number; y: number } | null {
  const spacing: [number, number] = [Math.max(0, tile.spacing?.[0] ?? 0), Math.max(0, tile.spacing?.[1] ?? 0)]
  const scale = tile.scale ?? 1
  const content: [number, number] = [tile.size[0] * scale, tile.size[1] * scale]
  const period: [number, number] = [content[0] + spacing[0], content[1] + spacing[1]]
  const radians = (-(tile.rotation ?? 0) * Math.PI) / 180
  const cos = Math.cos(radians), sin = Math.sin(radians)
  const turn = (p: { x: number; y: number }) => ({ x: cos * p.x - sin * p.y, y: sin * p.x + cos * p.y })
  let placed: { x: number; y: number }
  if ((tile.alignment?.[0] ?? 'start') === 'start' && (tile.alignment?.[1] ?? 'start') === 'start') {
    placed = turn(point)
  } else {
    const pin = (align: string, outer: number, inner: number) =>
      align === 'center' ? [outer * 0.5, inner * 0.5] : align === 'end' ? [outer, inner] : [0, 0]
    const [fillX, imageX] = pin(tile.alignment?.[0] ?? 'start', fill[0], content[0])
    const [fillY, imageY] = pin(tile.alignment?.[1] ?? 'start', fill[1], content[1])
    const turned = turn({ x: point.x - fillX, y: point.y - fillY })
    placed = { x: turned.x + imageX, y: turned.y + imageY }
  }
  let gx = (placed.x - tile.offset[0]) / period[0]
  let gy = (placed.y - tile.offset[1]) / period[1]
  if (tile.mode === 'stagger_horizontal') {
    const m = ((gy % 2) + 2) % 2
    gx += (1 + (m >= 1 ? 1 : 0)) * 0.5
  } else if (tile.mode === 'stagger_vertical') {
    const m = ((gx % 2) + 2) % 2
    gy += (1 + (m >= 1 ? 1 : 0)) * 0.5
  }
  const fx = gx - Math.floor(gx), fy = gy - Math.floor(gy)
  if (fx * period[0] >= content[0] || fy * period[1] >= content[1]) return null
  return { x: (fx * period[0]) / content[0], y: (fy * period[1]) / content[1] }
}

function svgUv(tile: PatternTile, point: { x: number; y: number }, fill: [number, number], transform?: Matrix) {
  const paint = imagePaint(tile, transform)
  const cell = svgImageTile(paint, { width: fill[0], height: fill[1] })!
  const local = apply(inverse(cell.transform), point)
  const wrap = (value: number, size: number) => ((value % size) + size) % size
  const at = { x: wrap(local.x, cell.width), y: wrap(local.y, cell.height) }
  const image = cell.images.find(item =>
    at.x >= item.x && at.x < item.x + item.width && at.y >= item.y && at.y < item.y + item.height)
  return image ? { x: (at.x - image.x) / image.width, y: (at.y - image.y) / image.height } : null
}

const cases: PatternTile[] = [
  { mode: 'grid', size: [40, 30], offset: [0, 0], alignment: ['start', 'start'], scale: 1, rotation: 0, spacing: [0, 0] },
  { mode: 'grid', size: [40, 30], offset: [7, -3], alignment: ['start', 'start'], scale: 1, rotation: 0, spacing: [4, 2] },
  { mode: 'grid', size: [40, 30], offset: [7, -3], alignment: ['center', 'end'], scale: 1, rotation: 0, spacing: [4, 2] },
  { mode: 'grid', size: [40, 30], offset: [0, 0], alignment: ['end', 'center'], scale: 1, rotation: 33, spacing: [0, 0] },
  { mode: 'grid', size: [24, 18], offset: [5, 9], alignment: ['start', 'center'], scale: 1, rotation: -17, spacing: [6, 3] },
  { mode: 'grid', size: [24, 18], offset: [5, 9], alignment: ['center', 'end'], scale: 1.5, rotation: 18, spacing: [6, 3] },
  { mode: 'stagger_horizontal', size: [20, 12], offset: [3, -2], alignment: ['start', 'center'], scale: 2, rotation: -12, spacing: [4, 2] },
  { mode: 'stagger_horizontal', size: [40, 30], offset: [0, 0], alignment: ['start', 'start'], scale: 1, rotation: 0, spacing: [0, 0] },
  { mode: 'stagger_horizontal', size: [40, 30], offset: [11, 2], alignment: ['center', 'start'], scale: 1, rotation: 12, spacing: [4, 0] },
  { mode: 'stagger_vertical', size: [36, 26], offset: [-4, 6], alignment: ['start', 'start'], scale: 1, rotation: 0, spacing: [2, 5] },
  { mode: 'stagger_vertical', size: [36, 26], offset: [-4, 6], alignment: ['end', 'center'], scale: 1, rotation: -41, spacing: [2, 5] },
]

test('SVG pattern geometry reproduces the kernel tile UV for every mode', () => {
  const fill: [number, number] = [120, 90]
  for (const tile of cases) {
    for (const transform of [undefined, rotate(25), [1.5, 0.2, -0.1, 0.8, .1, -.08] as Matrix]) {
      for (let i = 0; i < 60; i++) {
        // Offset fractional sample positions from exact tile edges: the
        // Rust fract and SVG remainder express equivalent half-open cells
        // but floating-point rounding at an edge can differ by one ulp.
        const point = { x: (i * 13.7) % 200 - 39.73, y: (i * 7.3) % 160 - 29.63 }
        // Paint transforms are normalized UV coordinates, not pixel offsets.
        const uv = transform ? apply(inverse(transform), { x: point.x / fill[0], y: point.y / fill[1] }) : null
        const kernelPoint = uv ? { x: uv.x * fill[0], y: uv.y * fill[1] } : point
        const want = kernelUv(tile, kernelPoint, fill)
        const got = svgUv(tile, point, fill, transform)
        if (!want) {
          expect(got, JSON.stringify({tile, transform, point, kernelPoint, want})).toBeNull()
        } else {
          expect(got, JSON.stringify({tile, transform, point, kernelPoint, want})).not.toBeNull()
          expect(got!.x).toBeCloseTo(want.x, 9)
          expect(got!.y).toBeCloseTo(want.y, 9)
        }
      }
    }
  }
})

test('a tiled pattern composes the paint transform into the pattern matrix', () => {
  const tile: PatternTile = {
    mode: 'grid', size: [20, 10], offset: [0, 0], alignment: ['start', 'start'],
    scale: 1, rotation: 0, spacing: [0, 0],
  }
  const plain = svgImageTile(imagePaint(tile), { width: 100, height: 50 })!
  expect(plain).toMatchObject({ width: 20, height: 10, transform: [1, 0, 0, 1, 0, 0] })
  expect(plain.images).toEqual([{ x: 0, y: 0, width: 20, height: 10 }])
  const transform: Matrix = [1, 0, 0, 1, .3, .4]
  const placed = svgImageTile(imagePaint(tile, transform), { width: 100, height: 50 })!
  expect(placed.transform).toEqual([1, 0, 0, 1, 30, 20])
})

test('only authored periods are expressible in strict vector SVG', () => {
  expect(svgTileExpressible({ mode: 'grid', size: [0, 0], offset: [0, 0] } as PatternTile)).toBe(false)
  expect(svgTileExpressible({ mode: 'grid', size: [10, 0], offset: [0, 0] } as PatternTile)).toBe(false)
  expect(svgTileExpressible({ mode: 'none', size: [10, 10], offset: [0, 0] } as PatternTile)).toBe(false)
  expect(svgTileExpressible({ mode: 'grid', size: [10, 10], offset: [0, 0] } as PatternTile)).toBe(true)
  expect(svgImageTile({ ...imagePaint({ size: [0, 0] }) }, { width: 1, height: 1 })).toBeNull()
})

test('actual WASM paint coverage agrees with exact SVG lattice and independent spacing', () => {
  const fill: [number, number] = [120, 96]
  const engine = new VectorEngine()
  try {
    for (const mode of ['grid', 'stagger_horizontal', 'stagger_vertical'] as const) {
      const tile: PatternTile = { mode, size: [20, 12], spacing: [8, 6], offset: [0, 0], alignment: ['start', 'start'], scale: 1, rotation: 0 }
      const doc = blank(), rect = node('rectangle', 0, 0, ...fill)
      doc.schemaVersion = 14
      const paint = imagePaint(tile)
      paint.image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=='
      rect.fills = [paint]
      doc.nodes[rect.id] = rect
      doc.pages[0].children = [rect.id]
      engine.load_document(JSON.stringify(doc))
      const pixels = engine.render_rgba(JSON.stringify({ pageId: doc.pages[0].id, width: fill[0], height: fill[1], view: { x: 0, y: 0, zoom: 1 }, transparent: true, grid: false, rasterProfile: 'analytic' }))
      let covered = 0, empty = 0
      for (let y = 2; y < fill[1] - 2; y += 3) {
        for (let x = 2; x < fill[0] - 2; x += 3) {
          const isCovered = svgUv(tile, { x: x + .5, y: y + .5 }, fill) !== null
          const pixel = [...pixels.slice((y * fill[0] + x) * 4, (y * fill[0] + x) * 4 + 4)]
          if (isCovered) { expect(pixel).toEqual([255, 0, 0, 255]); covered++ }
          else { expect(pixel[3]).toBe(0); empty++ }
        }
      }
      expect(covered).toBeGreaterThan(100)
      expect(empty).toBeGreaterThan(100)
    }
  } finally { engine.free() }
})
